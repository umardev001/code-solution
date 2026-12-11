/** Phase 2 endpoints: bill preview / create / revise / void, payments, business day, basic reports. */
import {
  can,
  discountLimitBp,
  discountPercentBp,
  PAYMENT_METHODS,
  ulid,
  type BillCreateBody,
  type CancellationsReport,
  type Discount,
  type HourlyReport,
  type ItemsReport,
  type StaffReport,
  type PaymentBody,
  type SummaryReport,
} from '@qrmenu/shared';
import type { FastifyReply } from 'fastify';
import { tryBackup } from '../backup.js';
import type { Ctx } from '../context.js';
import { emitBill, emitSession, emitTable } from '../emit.js';
import { ApiError, notFound } from '../errors.js';
import { queueBill, queueDayReport, queueDrawer } from '../print/jobs.js';
import {
  activeBillForSession,
  draftBill,
  getBill,
  getBillRow,
  getDayRow,
  paymentRows,
  ratesFrom,
  saveBill,
  salesTotals,
  dayTotals,
  toBill,
  toBusinessDay,
  type BillRates,
  type BillRow,
  type BusinessDayRow,
} from '../repo/bills.js';
import { audit, checkPinOrLock, currentBusinessDay, ensureBusinessDay, getUserRow } from '../repo/misc.js';
import { getJobRow, toPrintJob, utcOffsetMinutes } from '../repo/printers.js';
import { getSettingsRow } from '../repo/settings.js';
import { closeSessionRow, getSessionRow, toSession, type SessionRow } from '../repo/tables.js';
import { requireStaff, type HandlerArgs, type HandlerMap } from './types.js';

function loadSession(ctx: Ctx, id: string): SessionRow {
  const s = getSessionRow(ctx.db, id);
  if (!s) throw notFound('Session');
  return s;
}

function loadBill(ctx: Ctx, id: string): BillRow {
  const b = getBillRow(ctx.db, id);
  if (!b) throw notFound('Bill');
  return b;
}

const discountOf = (b: Pick<BillRow, 'discount_type' | 'discount_value'>): Discount | null =>
  b.discount_type && b.discount_value > 0 ? { type: b.discount_type, value: b.discount_value } : null;

const sameDiscount = (a: Discount | null, b: Discount | null) => (a?.type ?? null) === (b?.type ?? null) && (a?.value ?? 0) === (b?.value ?? 0);

function countOrders(ctx: Ctx, sessionId: string, statuses: string[]): number {
  return (ctx.db.prepare(`SELECT COUNT(*) n FROM orders WHERE session_id = ? AND status IN (${statuses.map(() => '?').join(',')})`).get(sessionId, ...statuses) as { n: number }).n;
}

function discountLimits(ctx: Ctx): { cashier_bp: number; manager_bp: number } {
  return JSON.parse(getSettingsRow(ctx.db).discount_limits_json) as { cashier_bp: number; manager_bp: number };
}

/**
 * Who allowed this discount. Above the user's limit an Owner (or a Manager within the
 * manager limit) must type their PIN (spec Section 4). Wrong PINs count toward the lock.
 */
function authorizeDiscount(ctx: Ctx, a: HandlerArgs, subtotal: number, discount: Discount, approval: BillCreateBody['approval']): { by: string; approvedBy: string | null } {
  const staff = requireStaff(a);
  const requested = discountPercentBp(subtotal, discount);
  const limits = discountLimits(ctx);
  const mine = discountLimitBp(staff.role, limits);
  if (mine === null || requested <= mine) return { by: staff.id, approvedBy: null };
  if (!approval) {
    throw new ApiError('DISCOUNT_LIMIT', `Discount is above your limit (${mine / 100}%). Owner PIN is needed.`, { limit_bp: mine, requested_bp: requested });
  }
  const approver = getUserRow(ctx.db, approval.user_id);
  if (!approver || !approver.active) throw new ApiError('DISCOUNT_LIMIT', 'Approver not found', { limit_bp: mine, requested_bp: requested });
  checkPinOrLock(ctx, approver, approval.pin);
  const theirs = discountLimitBp(approver.role, limits);
  if (theirs !== null && requested > theirs) {
    throw new ApiError('DISCOUNT_LIMIT', `${approver.name} can approve only up to ${theirs / 100}%`, { limit_bp: theirs, requested_bp: requested });
  }
  return { by: approver.id, approvedBy: approver.id };
}

/** Recalculate an unpaid bill after an order of its session was cancelled; void it if nothing is left. */
export function refreshOpenBill(ctx: Ctx, sessionId: string, userId: string): string | null {
  const bill = activeBillForSession(ctx.db, sessionId);
  if (!bill || bill.status !== 'open') return null;
  const rates = JSON.parse(bill.rates_json) as BillRates;
  const draft = draftBill(ctx.db, sessionId, rates, discountOf(bill));
  const now = ctx.clock.now();
  if (draft.orders.length === 0) {
    ctx.db.prepare(`UPDATE bills SET status = 'void', void_reason = ?, voided_by = ?, updated_at = ? WHERE id = ?`).run('All orders cancelled', userId, now, bill.id);
    audit(ctx, userId, 'bill.void', 'bill', bill.id, { bill_no: bill.bill_no, reason: 'All orders cancelled' });
    return bill.id;
  }
  saveBill(ctx, { existing: bill, sessionId, tableId: bill.table_id, businessDayId: bill.business_day_id, draft, discountReason: bill.discount_reason, discountBy: bill.discount_by, userId });
  audit(ctx, userId, 'bill.revise', 'bill', bill.id, { bill_no: bill.bill_no, old_total: bill.total, total: draft.breakdown.total, why: 'order cancelled' });
  return bill.id;
}

/** Throws if the session's bill already has money on it (orders can then no longer change). */
export function assertBillChangeable(ctx: Ctx, sessionId: string | null): void {
  if (!sessionId) return;
  const bill = activeBillForSession(ctx.db, sessionId);
  if (!bill) return;
  if (bill.status === 'paid') throw new ApiError('BILL_PAID', `Bill #${bill.bill_no} is already paid`);
  if (paymentRows(ctx.db, bill.id).length > 0) throw new ApiError('BILL_PAID', `Bill #${bill.bill_no} already has a payment. A Manager can void it first.`);
}

function setSessionBillPrinted(ctx: Ctx, s: SessionRow, on: boolean): void {
  if (s.status === 'closed') return;
  ctx.db.prepare('UPDATE table_sessions SET status = ? WHERE id = ?').run(on ? 'bill_printed' : 'open', s.id);
  ctx.db.prepare('UPDATE tables SET status = ? WHERE id = ? AND current_session_id = ?').run(on ? 'bill_printed' : 'occupied', s.table_id, s.id);
}

function jobOrNull(ctx: Ctx, id: string | null | undefined) {
  if (!id) return null;
  const j = getJobRow(ctx.db, id);
  return j ? toPrintJob(ctx.db, j) : null;
}

function billResponse(ctx: Ctx, billId: string, jobId?: string | null) {
  const bill = getBill(ctx.db, billId)!;
  const s = bill.session_id ? getSessionRow(ctx.db, bill.session_id) : undefined;
  return { bill, session: s ? toSession(s) : null, print_job: jobOrNull(ctx, jobId) };
}

function emitAfterBill(ctx: Ctx, billId: string, s: SessionRow | undefined): void {
  ctx.printer.kick();
  emitBill(ctx, billId);
  if (s) {
    emitSession(ctx, s.id);
    emitTable(ctx, s.table_id);
  }
}

// ---------------- reports ----------------
const pad2 = (n: number) => n.toString().padStart(2, '0');
function localDayStart(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
}
function localDayEnd(iso: string): number {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d + 1).getTime() - 1;
}

interface Range {
  dayIds: string[];
  from: string | null;
  to: string | null;
}

/** Report range. A Cashier may only see the current business day (spec Section 4). */
function resolveRange(ctx: Ctx, a: HandlerArgs): Range {
  const staff = requireStaff(a);
  const q = a.query as { day?: string; from?: string; to?: string };
  const allDays = can(staff.role, 'reports.all_days');
  const current = currentBusinessDay(ctx.db);
  if (q.from || q.to) {
    if (!allDays) throw new ApiError('FORBIDDEN', 'Cashier can see only today\'s report');
    const from = q.from ?? q.to!;
    const to = q.to ?? q.from!;
    if (from > to) throw new ApiError('VALIDATION_ERROR', '"from" is after "to"');
    const rows = ctx.db.prepare('SELECT id FROM business_days WHERE opened_at BETWEEN ? AND ? ORDER BY opened_at').all(localDayStart(from), localDayEnd(to)) as { id: string }[];
    return { dayIds: rows.map((r) => r.id), from, to };
  }
  if (q.day && q.day !== 'current') {
    if (!allDays && q.day !== current?.id) throw new ApiError('FORBIDDEN', 'Cashier can see only today\'s report');
    if (!getDayRow(ctx.db, q.day)) throw notFound('Business day');
    return { dayIds: [q.day], from: null, to: null };
  }
  return { dayIds: current ? [current.id] : [], from: null, to: null };
}

const rangeDto = (r: Range, ctx: Ctx) => ({ day_ids: r.dayIds, from: r.from, to: r.to, utc_offset_minutes: utcOffsetMinutes(ctx.clock.now()) });

/** Paisa as rupees with 2 decimals for CSV / Excel: 123450 -> 1234.50 */
export function csvRupees(paisa: number): string {
  const neg = paisa < 0;
  const a = Math.abs(paisa);
  return `${neg ? '-' : ''}${Math.floor(a / 100)}.${pad2(a % 100)}`;
}

function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function sendCsv(reply: FastifyReply, name: string, rows: (string | number)[][]): string {
  reply.type('text/csv; charset=utf-8');
  reply.header('content-disposition', `attachment; filename="${name}.csv"`);
  // BOM so Excel opens Urdu text correctly
  return '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

function inList(ids: string[]): string {
  return `(${ids.map(() => '?').join(',') || "''"})`;
}

const ROLE_RANK: Record<string, number> = { owner: 0, manager: 1, cashier: 2, waiter: 3, kitchen: 4 };

type CancelRow = CancellationsReport['rows'][number];
/** Every cancelled order / item, rejected order, void bill and discount of these business days, oldest first. */
function cancelRows(ctx: Ctx, ids: string[]): CancelRow[] {
  const inDays = inList(ids);
  const userNames = new Map((ctx.db.prepare('SELECT id, name FROM users').all() as { id: string; name: string }[]).map((u) => [u.id, u.name]));
  const labels = new Map((ctx.db.prepare('SELECT id, label FROM tables').all() as { id: string; label: string }[]).map((t) => [t.id, t.label]));
  const by = (id: string | null) => ({ by_id: id, by_name: id ? (userNames.get(id) ?? null) : null });
  const out: CancelRow[] = [];
  for (const o of ctx.db
    .prepare(
      `SELECT o.id, o.day_no, o.table_id, o.status, o.updated_at, o.cancel_reason, o.cancelled_by,
              COALESCE((SELECT SUM(line_total) FROM order_items i WHERE i.order_id = o.id AND i.cancelled = 0), 0) amount,
              (SELECT COUNT(*) FROM order_items i WHERE i.order_id = o.id AND i.cancelled = 0) left_items
         FROM orders o WHERE o.business_day_id IN ${inDays} AND o.status IN ('cancelled','rejected')`,
    )
    .all(...ids) as { id: string; day_no: number; table_id: string | null; status: string; updated_at: number; cancel_reason: string | null; cancelled_by: string | null; amount: number; left_items: number }[]) {
    // an order whose last item was cancelled on its own is already listed item by item
    if (o.status === 'cancelled' && o.left_items === 0) continue;
    out.push({
      at: o.updated_at,
      kind: o.status === 'rejected' ? 'order_reject' : 'order_cancel',
      ref: `Order #${o.day_no}`,
      table_label: o.table_id ? (labels.get(o.table_id) ?? null) : null,
      item: null,
      amount: o.amount,
      reason: o.cancel_reason,
      ...by(o.cancelled_by),
    });
  }
  for (const i of ctx.db
    .prepare(
      `SELECT i.name_snapshot, i.qty, i.line_total, i.cancel_reason, i.cancelled_by, i.cancelled_at, o.day_no, o.table_id, o.updated_at
         FROM order_items i JOIN orders o ON o.id = i.order_id
        WHERE o.business_day_id IN ${inDays} AND i.cancelled = 1`,
    )
    .all(...ids) as { name_snapshot: string; qty: number; line_total: number; cancel_reason: string | null; cancelled_by: string | null; cancelled_at: number | null; day_no: number; table_id: string | null; updated_at: number }[]) {
    out.push({
      at: i.cancelled_at ?? i.updated_at,
      kind: 'item_cancel',
      ref: `Order #${i.day_no}`,
      table_label: i.table_id ? (labels.get(i.table_id) ?? null) : null,
      item: `${i.qty} x ${i.name_snapshot}`,
      amount: i.line_total,
      reason: i.cancel_reason,
      ...by(i.cancelled_by),
    });
  }
  for (const b of ctx.db
    .prepare(`SELECT bill_no, table_id, status, total, updated_at, created_at, void_reason, voided_by, discount_amount, discount_reason, discount_by FROM bills WHERE business_day_id IN ${inDays}`)
    .all(...ids) as { bill_no: number; table_id: string | null; status: string; total: number; updated_at: number; created_at: number; void_reason: string | null; voided_by: string | null; discount_amount: number; discount_reason: string | null; discount_by: string | null }[]) {
    const table = b.table_id ? (labels.get(b.table_id) ?? null) : null;
    if (b.status === 'void') {
      out.push({ at: b.updated_at, kind: 'bill_void', ref: `Bill #${b.bill_no}`, table_label: table, item: null, amount: b.total, reason: b.void_reason, ...by(b.voided_by) });
    } else if (b.discount_amount > 0) {
      out.push({ at: b.created_at, kind: 'discount', ref: `Bill #${b.bill_no}`, table_label: table, item: null, amount: b.discount_amount, reason: b.discount_reason, ...by(b.discount_by) });
    }
  }
  return out.sort((x, y) => x.at - y.at);
}

export const billingHandlers: HandlerMap = {
  // ---------------- bills ----------------
  billPreview: (a) => {
    const { ctx, params, query } = a;
    const staff = requireStaff(a);
    const s = loadSession(ctx, params.id);
    const existing = activeBillForSession(ctx.db, s.id);
    const rates = existing?.status === 'paid' ? (JSON.parse(existing.rates_json) as BillRates) : ratesFrom(getSettingsRow(ctx.db));
    let discount: Discount | null = existing ? discountOf(existing) : null;
    if (query.discount_type && query.discount_value !== undefined) discount = { type: query.discount_type, value: query.discount_value };
    const draft = draftBill(ctx.db, s.id, rates, discount);
    const table = ctx.db.prepare('SELECT id, label FROM tables WHERE id = ?').get(s.table_id) as { id: string; label: string } | undefined;
    return {
      session: toSession(s),
      table: table ?? null,
      orders: draft.orders,
      lines: draft.lines,
      breakdown: draft.breakdown,
      rates,
      bill: existing ? toBill(ctx.db, existing) : null,
      pending_orders: countOrders(ctx, s.id, ['pending_approval']),
      active_orders: countOrders(ctx, s.id, ['new', 'preparing', 'ready']),
      discount_limit_bp: discountLimitBp(staff.role, discountLimits(ctx)),
    };
  },

  billCreate: (a) => {
    const { ctx, params } = a;
    const body = a.body as BillCreateBody;
    const staff = requireStaff(a);
    const s = loadSession(ctx, params.id);
    if (s.status === 'closed') throw new ApiError('SESSION_CLOSED', 'This table session is already closed');
    const pending = countOrders(ctx, s.id, ['pending_approval']);
    if (pending > 0) throw new ApiError('ACTIVE_ORDERS', `${pending} order(s) are waiting for approval. Approve or reject them first.`, { pending_orders: pending });
    const existing = activeBillForSession(ctx.db, s.id);
    if (existing?.status === 'paid') throw new ApiError('BILL_PAID', `Bill #${existing.bill_no} is already paid`);
    if (existing && paymentRows(ctx.db, existing.id).length > 0) throw new ApiError('BILL_PAID', `Bill #${existing.bill_no} already has a payment. A Manager can void it first.`);

    const oldDiscount = existing ? discountOf(existing) : null;
    const discount: Discount | null = body.discount === undefined ? oldDiscount : body.discount && body.discount.value > 0 ? body.discount : null;
    const draft = draftBill(ctx.db, s.id, ratesFrom(getSettingsRow(ctx.db)), discount);
    if (draft.orders.length === 0) throw new ApiError('CONFLICT', 'Nothing to bill: this table has no served or running orders');

    let discountBy: string | null = null;
    let approvedBy: string | null = null;
    const unchanged = !!existing && sameDiscount(oldDiscount, discount);
    if (draft.breakdown.discount_amount > 0) {
      if (unchanged) discountBy = existing!.discount_by;
      else ({ by: discountBy, approvedBy } = authorizeDiscount(ctx, a, draft.breakdown.subtotal, discount!, body.approval));
    }
    const reason = body.discount_reason?.trim() || (unchanged ? existing!.discount_reason : null);

    const result = ctx.db
      .transaction(() => {
        const day = ensureBusinessDay(ctx, null);
        const row = saveBill(ctx, {
          existing,
          sessionId: s.id,
          tableId: s.table_id,
          businessDayId: existing?.business_day_id ?? day.id,
          draft,
          discountReason: reason,
          discountBy,
          userId: staff.id,
        });
        const b = draft.breakdown;
        if (existing) audit(ctx, staff.id, 'bill.revise', 'bill', row.id, { bill_no: row.bill_no, old_total: existing.total, total: b.total });
        else audit(ctx, staff.id, 'bill.create', 'bill', row.id, { bill_no: row.bill_no, total: b.total, session_id: s.id });
        if (b.discount_amount > 0 && !unchanged) {
          audit(ctx, staff.id, 'bill.discount', 'bill', row.id, {
            bill_no: row.bill_no,
            type: b.discount_type,
            value: b.discount_value,
            amount: b.discount_amount,
            reason,
            approved_by: approvedBy,
          });
        }
        setSessionBillPrinted(ctx, s, true);
        if (b.total === 0) {
          // 100% discount: nothing to collect
          ctx.db.prepare(`UPDATE bills SET status = 'paid', paid_at = ?, updated_at = ? WHERE id = ?`).run(ctx.clock.now(), ctx.clock.now(), row.id);
          closeSessionRow(ctx, getSessionRow(ctx.db, s.id)!, staff.id);
          audit(ctx, staff.id, 'bill.paid', 'bill', row.id, { bill_no: row.bill_no, total: 0 });
        }
        let jobId: string | null = null;
        if (body.print !== false) {
          ctx.db.prepare('UPDATE bills SET printed_count = printed_count + 1 WHERE id = ?').run(row.id);
          jobId = queueBill(ctx, toBill(ctx.db, getBillRow(ctx.db, row.id)!), { copy: false, userId: staff.id })?.id ?? null;
        }
        return { billId: row.id, jobId };
      })
      .immediate();
    emitAfterBill(ctx, result.billId, s);
    return billResponse(ctx, result.billId, result.jobId);
  },

  billsList: ({ ctx, query }) => {
    const where: string[] = [];
    const args: unknown[] = [];
    const day = query.day ?? 'current';
    if (day === 'current') {
      const d = currentBusinessDay(ctx.db);
      if (!d) return { bills: [] };
      where.push('business_day_id = ?');
      args.push(d.id);
    } else if (day !== 'all') {
      where.push('business_day_id = ?');
      args.push(day);
    }
    if (query.status) {
      where.push('status = ?');
      args.push(query.status);
    }
    const rows = ctx.db.prepare(`SELECT * FROM bills ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY bill_no DESC LIMIT ?`).all(...args, query.limit ?? 200) as BillRow[];
    return { bills: rows.map((r) => toBill(ctx.db, r)) };
  },

  billGet: ({ ctx, params }) => billResponse(ctx, loadBill(ctx, params.id).id),

  paymentCreate: (a) => {
    const { ctx, params } = a;
    const body = a.body as PaymentBody;
    const staff = requireStaff(a);
    const bill = loadBill(ctx, params.id);
    if (bill.status === 'paid') throw new ApiError('BILL_PAID', `Bill #${bill.bill_no} is already paid`);
    if (bill.status === 'void') throw new ApiError('CONFLICT', `Bill #${bill.bill_no} was voided`);
    const paid = paymentRows(ctx.db, bill.id).reduce((s, p) => s + p.amount, 0);
    const balance = bill.total - paid;
    if (body.amount > balance) {
      throw new ApiError('VALIDATION_ERROR', `Amount is more than the balance due (${csvRupees(balance)}). For cash, put the note given in "tendered".`, { balance });
    }
    if (body.tendered !== undefined) {
      if (body.method !== 'cash') throw new ApiError('VALIDATION_ERROR', 'Only a cash payment has a received amount', { field: 'tendered' });
      if (body.tendered < body.amount) throw new ApiError('VALIDATION_ERROR', 'Received cash is less than the amount', { field: 'tendered' });
    }
    const s = bill.session_id ? getSessionRow(ctx.db, bill.session_id) : undefined;
    const now = ctx.clock.now();
    const res = ctx.db
      .transaction(() => {
        const id = ulid(now);
        ctx.db
          .prepare('INSERT INTO payments (id, bill_id, method, amount, tendered, reference, received_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, bill.id, body.method, body.amount, body.tendered ?? null, body.reference?.trim() ?? '', staff.id, now);
        audit(ctx, staff.id, 'payment.add', 'bill', bill.id, { bill_no: bill.bill_no, method: body.method, amount: body.amount });
        const completed = paid + body.amount === bill.total;
        if (completed) {
          ctx.db.prepare(`UPDATE bills SET status = 'paid', paid_at = ?, updated_at = ? WHERE id = ?`).run(now, now, bill.id);
          audit(ctx, staff.id, 'bill.paid', 'bill', bill.id, { bill_no: bill.bill_no, total: bill.total });
          // "Payment ho jaye to closed, aur table free" (spec Section 5). If food is still
          // coming (paid in advance) the table stays taken; staff frees it after serving.
          const fresh = s ? getSessionRow(ctx.db, s.id) : undefined;
          if (fresh && fresh.status !== 'closed' && countOrders(ctx, fresh.id, ['pending_approval', 'new', 'preparing', 'ready']) === 0) {
            closeSessionRow(ctx, fresh, staff.id);
          }
        } else {
          ctx.db.prepare('UPDATE bills SET updated_at = ? WHERE id = ?').run(now, bill.id);
        }
        if (body.method === 'cash') queueDrawer(ctx, bill.id, staff.id);
        return { paymentId: id, completed };
      })
      .immediate();
    emitAfterBill(ctx, bill.id, s);
    const fullBill = getBill(ctx.db, bill.id)!;
    const sNow = s ? getSessionRow(ctx.db, s.id) : undefined;
    return {
      bill: fullBill,
      payment: fullBill.payments.find((p) => p.id === res.paymentId)!,
      session: sNow ? toSession(sNow) : null,
      completed: res.completed,
    };
  },

  billPrint: (a) => {
    const { ctx, params } = a;
    const staff = requireStaff(a);
    const bill = loadBill(ctx, params.id);
    const copy = bill.printed_count > 0;
    const jobId = ctx.db.transaction(() => {
      ctx.db.prepare('UPDATE bills SET printed_count = printed_count + 1 WHERE id = ?').run(bill.id);
      if (copy) audit(ctx, staff.id, 'bill.reprint', 'bill', bill.id, { bill_no: bill.bill_no, printed_count: bill.printed_count + 1 });
      return queueBill(ctx, toBill(ctx.db, getBillRow(ctx.db, bill.id)!), { copy, userId: staff.id })?.id ?? null;
    })();
    emitAfterBill(ctx, bill.id, undefined);
    return billResponse(ctx, bill.id, jobId);
  },

  billVoid: (a) => {
    const { ctx, params, body } = a;
    const staff = requireStaff(a);
    const bill = loadBill(ctx, params.id);
    if (bill.status === 'paid') throw new ApiError('BILL_PAID', `Bill #${bill.bill_no} is already paid and cannot be voided`);
    if (bill.status === 'void') throw new ApiError('CONFLICT', `Bill #${bill.bill_no} is already void`);
    if (paymentRows(ctx.db, bill.id).length > 0) throw new ApiError('BILL_PAID', `Bill #${bill.bill_no} has a payment`);
    const s = bill.session_id ? getSessionRow(ctx.db, bill.session_id) : undefined;
    ctx.db.transaction(() => {
      ctx.db.prepare(`UPDATE bills SET status = 'void', void_reason = ?, voided_by = ?, updated_at = ? WHERE id = ?`).run(body.reason, staff.id, ctx.clock.now(), bill.id);
      audit(ctx, staff.id, 'bill.void', 'bill', bill.id, { bill_no: bill.bill_no, total: bill.total, reason: body.reason });
      if (s) setSessionBillPrinted(ctx, s, false);
    })();
    emitAfterBill(ctx, bill.id, s);
    return billResponse(ctx, bill.id);
  },

  // ---------------- business day ----------------
  dayCurrent: ({ ctx }) => {
    const d = currentBusinessDay(ctx.db);
    return { day: d ? toBusinessDay(ctx.db, getDayRow(ctx.db, d.id)!) : null };
  },

  daysList: ({ ctx, query }) => {
    const rows = ctx.db.prepare('SELECT * FROM business_days ORDER BY opened_at DESC LIMIT ?').all(query.limit ?? 60) as BusinessDayRow[];
    return { days: rows.map((r) => toBusinessDay(ctx.db, r)) };
  },

  dayOpen: (a) => {
    const { ctx, body } = a;
    const staff = requireStaff(a);
    const cash = body.opening_cash ?? 0;
    const cur = currentBusinessDay(ctx.db);
    let id: string;
    if (cur) {
      const row = getDayRow(ctx.db, cur.id)!;
      if (row.opened_by) throw new ApiError('CONFLICT', 'The business day is already open. Close it first.', { day_id: row.id });
      // opened by itself with the first order: now just record who opened it and the opening cash
      ctx.db.prepare('UPDATE business_days SET opened_by = ?, opening_cash = ? WHERE id = ?').run(staff.id, cash, row.id);
      id = row.id;
    } else {
      id = ensureBusinessDay(ctx, staff.id).id;
      ctx.db.prepare('UPDATE business_days SET opening_cash = ? WHERE id = ?').run(cash, id);
    }
    audit(ctx, staff.id, 'day.open', 'business_day', id, { opening_cash: cash });
    return { day: toBusinessDay(ctx.db, getDayRow(ctx.db, id)!) };
  },

  dayClose: (a) => {
    const { ctx, body } = a;
    const staff = requireStaff(a);
    const cur = currentBusinessDay(ctx.db);
    if (!cur) throw new ApiError('CONFLICT', 'No business day is open');
    const open = (
      ctx.db
        .prepare(
          `SELECT t.label, s.kind, (SELECT MIN(day_no) FROM orders o WHERE o.session_id = s.id) ticket
             FROM table_sessions s LEFT JOIN tables t ON t.id = s.table_id WHERE s.status <> 'closed' ORDER BY t.sort, t.label, s.opened_at`,
        )
        .all() as { label: string | null; kind: string; ticket: number | null }[]
    ).map((r) => ({ label: r.label ?? `${r.kind === 'delivery' ? 'Delivery' : 'Takeaway'} #${r.ticket ?? '?'}` }));
    if (open.length > 0) {
      throw new ApiError('OPEN_TABLES', `Tables still open: ${open.map((o) => o.label).join(', ')}. Take payment or close them first.`, { tables: open.map((o) => o.label) });
    }
    const row = getDayRow(ctx.db, cur.id)!;
    const now = ctx.clock.now();
    const jobId = ctx.db
      .transaction(() => {
        const totals = dayTotals(ctx.db, row, body.closing_cash);
        ctx.db
          .prepare('UPDATE business_days SET closed_at = ?, closed_by = ?, closing_cash = ?, note = ?, totals_json = ? WHERE id = ?')
          .run(now, staff.id, body.closing_cash, body.note?.trim() ?? '', JSON.stringify(totals), row.id);
        audit(ctx, staff.id, 'day.close', 'business_day', row.id, { total: totals.total, bills: totals.bills, cash_difference: totals.cash_difference });
        if (body.print === false) return null;
        return queueDayReport(ctx, toBusinessDay(ctx.db, getDayRow(ctx.db, row.id)!), staff.id)?.id ?? null;
      })
      .immediate();
    ctx.printer.kick();
    // spec Section 9: a backup at every day close (never makes the close fail)
    if (!ctx.db.memory) tryBackup(ctx, 'day-close');
    return { day: toBusinessDay(ctx.db, getDayRow(ctx.db, row.id)!), print_job: jobOrNull(ctx, jobId) };
  },

  // ---------------- reports ----------------
  reportSummary: (a) => {
    const { ctx, query, reply } = a;
    const range = resolveRange(ctx, a);
    const ids = range.dayIds;
    const totals = salesTotals(ctx.db, ids);
    const byType = ids.length
      ? (ctx.db
          .prepare(`SELECT order_type type, COUNT(*) bills, COALESCE(SUM(total),0) total FROM bills WHERE status = 'paid' AND business_day_id IN ${inList(ids)} GROUP BY order_type ORDER BY order_type`)
          .all(...ids) as SummaryReport['by_type'])
      : [];
    const days = ids.length
      ? (ctx.db
          .prepare(
            `SELECT d.id, d.opened_at, d.closed_at,
               (SELECT COUNT(*) FROM bills b WHERE b.business_day_id = d.id AND b.status = 'paid') bills,
               (SELECT COALESCE(SUM(total),0) FROM bills b WHERE b.business_day_id = d.id AND b.status = 'paid') total
             FROM business_days d WHERE d.id IN ${inList(ids)} ORDER BY d.opened_at`,
          )
          .all(...ids) as SummaryReport['days'])
      : [];
    const report: SummaryReport = { range: rangeDto(range, ctx), totals, by_type: byType, days };
    if (query.format !== 'csv') return report;
    const off = report.range.utc_offset_minutes;
    const date = (ms: number | null) => (ms === null ? '' : new Date(ms + off * 60_000).toISOString().slice(0, 16).replace('T', ' '));
    const t = totals;
    const rows: (string | number)[][] = [
      [
        'IronicXsoft QR Menu - Sales summary',
        range.from || range.to ? `${range.from} to ${range.to}` : days.length === 1 && days[0].closed_at !== null ? `business day opened ${date(days[0].opened_at)}` : 'current day',
      ],
      [],
      ['Metric', 'Value'],
      ['Orders', t.orders],
      ['Cancelled orders', t.cancelled_orders],
      ['Cancelled amount (Rs)', csvRupees(t.cancelled_amount)],
      ['Bills (paid)', t.bills],
      ['Void bills', t.void_bills],
      ['Gross sales (Rs)', csvRupees(t.subtotal)],
      ['Discount (Rs)', csvRupees(t.discount)],
      ['Service charge (Rs)', csvRupees(t.service_charge)],
      ['Tax (Rs)', csvRupees(t.tax)],
      ['Rounding (Rs)', csvRupees(t.rounding)],
      ['Net sales (Rs)', csvRupees(t.total)],
      ['Average bill (Rs)', csvRupees(t.average_bill)],
      ...PAYMENT_METHODS.map((m) => [`Payments: ${m} (Rs)`, csvRupees(t.payments[m])]),
      ['Payments total (Rs)', csvRupees(t.payments_total)],
      [],
      ['Day opened', 'Day closed', 'Bills', 'Net sales (Rs)'],
      ...days.map((d) => [date(d.opened_at), date(d.closed_at), d.bills, csvRupees(d.total)]),
    ];
    return sendCsv(reply, 'sales-summary', rows);
  },

  reportHourly: (a) => {
    const { ctx, query, reply } = a;
    const range = resolveRange(ctx, a);
    const ids = range.dayIds;
    const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, orders: 0, items: 0, bills: 0, sales: 0 }));
    if (ids.length) {
      const orders = ctx.db
        .prepare(
          `SELECT o.created_at, COALESCE((SELECT SUM(qty) FROM order_items i WHERE i.order_id = o.id AND i.cancelled = 0), 0) items
             FROM orders o WHERE o.business_day_id IN ${inList(ids)} AND o.status NOT IN ('rejected','cancelled')`,
        )
        .all(...ids) as { created_at: number; items: number }[];
      for (const o of orders) {
        const h = hours[new Date(o.created_at).getHours()];
        h.orders++;
        h.items += o.items;
      }
      const bills = ctx.db.prepare(`SELECT paid_at, total FROM bills WHERE status = 'paid' AND business_day_id IN ${inList(ids)}`).all(...ids) as { paid_at: number; total: number }[];
      for (const b of bills) {
        const h = hours[new Date(b.paid_at).getHours()];
        h.bills++;
        h.sales += b.total;
      }
    }
    const busiest = hours.reduce<(typeof hours)[number] | null>((best, h) => (h.orders > 0 && (!best || h.orders > best.orders) ? h : best), null);
    const report: HourlyReport = { range: rangeDto(range, ctx), hours, busiest_hour: busiest?.hour ?? null };
    if (query.format !== 'csv') return report;
    return sendCsv(reply, 'hourly-sales', [
      ['Hour', 'Orders', 'Items', 'Bills paid', 'Sales (Rs)'],
      ...hours.map((h) => [`${pad2(h.hour)}:00-${pad2(h.hour)}:59`, h.orders, h.items, h.bills, csvRupees(h.sales)]),
      ['TOTAL', hours.reduce((x, h) => x + h.orders, 0), hours.reduce((x, h) => x + h.items, 0), hours.reduce((x, h) => x + h.bills, 0), csvRupees(hours.reduce((x, h) => x + h.sales, 0))],
    ]);
  },

  reportStaff: (a) => {
    const { ctx, query, reply } = a;
    const range = resolveRange(ctx, a);
    const ids = range.dayIds;
    type Row = StaffReport['staff'][number];
    const users = new Map(
      (ctx.db.prepare('SELECT id, name, role FROM users').all() as { id: string; name: string; role: Row['role'] }[]).map((u) => [u.id, u]),
    );
    const rows = new Map<string, Row>();
    const row = (id: string): Row => {
      let r = rows.get(id);
      if (!r) {
        const u = users.get(id);
        r = {
          user_id: id,
          name: u?.name ?? 'Unknown',
          role: u?.role ?? null,
          orders: 0,
          order_amount: 0,
          approved: 0,
          served: 0,
          bills: 0,
          payments: 0,
          payments_amount: 0,
          discounts: 0,
          discount_amount: 0,
          cancellations: 0,
          cancelled_amount: 0,
        };
        rows.set(id, r);
      }
      return r;
    };
    if (ids.length) {
      const inDays = inList(ids);
      const lineSum = `COALESCE((SELECT SUM(line_total) FROM order_items i WHERE i.order_id = o.id AND i.cancelled = 0), 0)`;
      for (const o of ctx.db
        .prepare(`SELECT o.created_by, ${lineSum} amount FROM orders o WHERE o.business_day_id IN ${inDays} AND o.created_by IS NOT NULL AND o.status NOT IN ('rejected','cancelled')`)
        .all(...ids) as { created_by: string; amount: number }[]) {
        const r = row(o.created_by);
        r.orders++;
        r.order_amount += o.amount;
      }
      for (const o of ctx.db.prepare(`SELECT accepted_by u, COUNT(*) n FROM orders WHERE business_day_id IN ${inDays} AND accepted_by IS NOT NULL GROUP BY accepted_by`).all(...ids) as { u: string; n: number }[]) row(o.u).approved += o.n;
      for (const o of ctx.db.prepare(`SELECT served_by u, COUNT(*) n FROM orders WHERE business_day_id IN ${inDays} AND served_by IS NOT NULL GROUP BY served_by`).all(...ids) as { u: string; n: number }[]) row(o.u).served += o.n;
      for (const b of ctx.db.prepare(`SELECT created_by u, COUNT(*) n FROM bills WHERE business_day_id IN ${inDays} AND status <> 'void' AND created_by IS NOT NULL GROUP BY created_by`).all(...ids) as { u: string; n: number }[]) row(b.u).bills += b.n;
      for (const p of ctx.db
        .prepare(`SELECT p.received_by u, COUNT(*) n, SUM(p.amount) amount FROM payments p JOIN bills b ON b.id = p.bill_id WHERE b.business_day_id IN ${inDays} AND p.received_by IS NOT NULL GROUP BY p.received_by`)
        .all(...ids) as { u: string; n: number; amount: number }[]) {
        const r = row(p.u);
        r.payments += p.n;
        r.payments_amount += p.amount;
      }
      for (const d of ctx.db
        .prepare(`SELECT discount_by u, COUNT(*) n, SUM(discount_amount) amount FROM bills WHERE business_day_id IN ${inDays} AND status <> 'void' AND discount_amount > 0 AND discount_by IS NOT NULL GROUP BY discount_by`)
        .all(...ids) as { u: string; n: number; amount: number }[]) {
        const r = row(d.u);
        r.discounts += d.n;
        r.discount_amount += d.amount;
      }
      for (const c of cancelRows(ctx, ids)) {
        if (!c.by_id || (c.kind !== 'order_cancel' && c.kind !== 'item_cancel')) continue;
        const r = row(c.by_id);
        r.cancellations++;
        r.cancelled_amount += c.amount;
      }
    }
    const list = [...rows.values()].sort((x, y) => (ROLE_RANK[x.role ?? 'kitchen'] ?? 9) - (ROLE_RANK[y.role ?? 'kitchen'] ?? 9) || x.name.localeCompare(y.name));
    const report: StaffReport = { range: rangeDto(range, ctx), staff: list };
    if (query.format !== 'csv') return report;
    return sendCsv(reply, 'staff-report', [
      ['Name', 'Role', 'Orders taken', 'Order amount (Rs)', 'QR orders approved', 'Orders served', 'Bills made', 'Payments', 'Payments (Rs)', 'Discounts', 'Discount (Rs)', 'Cancellations', 'Cancelled (Rs)'],
      ...list.map((r) => [r.name, r.role ?? '', r.orders, csvRupees(r.order_amount), r.approved, r.served, r.bills, r.payments, csvRupees(r.payments_amount), r.discounts, csvRupees(r.discount_amount), r.cancellations, csvRupees(r.cancelled_amount)]),
    ]);
  },

  reportCancellations: (a) => {
    const { ctx, query, reply } = a;
    const range = resolveRange(ctx, a);
    const rows = range.dayIds.length ? cancelRows(ctx, range.dayIds) : [];
    const kinds: CancellationsReport['totals'][number]['kind'][] = ['order_cancel', 'item_cancel', 'order_reject', 'bill_void', 'discount'];
    const totals = kinds.map((kind) => {
      const of = rows.filter((r) => r.kind === kind);
      return { kind, count: of.length, amount: of.reduce((x, r) => x + r.amount, 0) };
    });
    const report: CancellationsReport = { range: rangeDto(range, ctx), rows, totals };
    if (query.format !== 'csv') return report;
    const off = report.range.utc_offset_minutes;
    const time = (ms: number) => new Date(ms + off * 60_000).toISOString().slice(0, 16).replace('T', ' ');
    const label: Record<string, string> = { order_cancel: 'Order cancelled', item_cancel: 'Item cancelled', order_reject: 'Order rejected', bill_void: 'Bill void', discount: 'Discount' };
    return sendCsv(reply, 'cancellations-discounts', [
      ['Time', 'Type', 'Ref', 'Table', 'Item', 'Amount (Rs)', 'Reason', 'By'],
      ...rows.map((r) => [time(r.at), label[r.kind], r.ref, r.table_label ?? '', r.item ?? '', csvRupees(r.amount), r.reason ?? '', r.by_name ?? '']),
      [],
      ['Type', 'Count', 'Amount (Rs)'],
      ...totals.map((t) => [label[t.kind], t.count, csvRupees(t.amount)]),
    ]);
  },

  reportItems: (a) => {
    const { ctx, query, reply } = a;
    const range = resolveRange(ctx, a);
    const ids = range.dayIds;
    const cats = new Map(
      (ctx.db.prepare('SELECT i.id, c.name_en FROM items i JOIN categories c ON c.id = i.category_id').all() as { id: string; name_en: string }[]).map((r) => [r.id, r.name_en]),
    );
    const items = new Map<string, ItemsReport['items'][number]>();
    if (ids.length) {
      for (const r of ctx.db.prepare(`SELECT lines_json FROM bills WHERE status = 'paid' AND business_day_id IN ${inList(ids)}`).all(...ids) as { lines_json: string }[]) {
        for (const l of JSON.parse(r.lines_json) as { item_id: string; name_en: string; name_ur: string; variant_en: string | null; variant_ur: string | null; qty: number; amount: number }[]) {
          const key = `${l.item_id}|${l.variant_en ?? ''}`;
          const cur = items.get(key) ?? {
            item_id: l.item_id,
            name_en: l.variant_en ? `${l.name_en} (${l.variant_en})` : l.name_en,
            name_ur: l.variant_ur ? `${l.name_ur} (${l.variant_ur})` : l.name_ur,
            category: cats.get(l.item_id) ?? 'Other',
            qty: 0,
            amount: 0,
          };
          cur.qty += l.qty;
          cur.amount += l.amount;
          items.set(key, cur);
        }
      }
    }
    const list = [...items.values()].sort((x, y) => y.amount - x.amount || x.name_en.localeCompare(y.name_en));
    const catMap = new Map<string, { category: string; qty: number; amount: number }>();
    for (const it of list) {
      const c = catMap.get(it.category) ?? { category: it.category, qty: 0, amount: 0 };
      c.qty += it.qty;
      c.amount += it.amount;
      catMap.set(it.category, c);
    }
    const report: ItemsReport = {
      range: rangeDto(range, ctx),
      items: list,
      categories: [...catMap.values()].sort((x, y) => y.amount - x.amount),
      total_amount: list.reduce((s, i) => s + i.amount, 0),
    };
    if (query.format !== 'csv') return report;
    return sendCsv(reply, 'item-sales', [
      ['Item', 'Urdu', 'Category', 'Qty', 'Amount (Rs)'],
      ...list.map((i) => [i.name_en, i.name_ur, i.category, i.qty, csvRupees(i.amount)]),
      ['TOTAL', '', '', list.reduce((s, i) => s + i.qty, 0), csvRupees(report.total_amount)],
    ]);
  },
};
