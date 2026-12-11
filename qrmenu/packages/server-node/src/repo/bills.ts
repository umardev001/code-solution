/** Bills, payments, business-day totals (spec Sections 5 and 6). All money is integer paisa. */
import {
  BILLABLE_ORDER_STATUSES,
  calculateBill,
  mulDivRound,
  ulid,
  type Bill,
  type BillBreakdown,
  type BillLine,
  type BusinessDay,
  type DayTotals,
  type Discount,
  type Order,
  type Payment,
  type PaymentMethod,
  type SalesTotals,
} from '@qrmenu/shared';
import type { Ctx } from '../context.js';
import type { DB } from '../db.js';
import { toOrders, type OrderRow } from './orders.js';
import type { SettingsRow } from './settings.js';
import { getSessionRow } from './tables.js';

export interface BillRow {
  id: string;
  session_id: string | null;
  bill_no: number;
  subtotal: number;
  discount_type: 'percent' | 'amount' | null;
  discount_value: number;
  discount_amount: number;
  service_charge: number;
  tax: number;
  rounding: number;
  total: number;
  status: Bill['status'];
  printed_count: number;
  created_by: string | null;
  created_at: number;
  paid_at: number | null;
  business_day_id: string;
  table_id: string | null;
  order_type: Bill['order_type'];
  lines_json: string;
  order_ids_json: string;
  tax_included: number;
  gross_total: number;
  rates_json: string;
  discount_reason: string | null;
  discount_by: string | null;
  void_reason: string | null;
  voided_by: string | null;
  updated_at: number;
}

export interface PaymentRow {
  id: string;
  bill_id: string;
  method: PaymentMethod;
  amount: number;
  tendered: number | null;
  reference: string;
  received_by: string | null;
  created_at: number;
}

export type BillRates = Bill['rates'];

export function ratesFrom(s: SettingsRow): BillRates {
  return {
    tax_rate_bp: s.tax_rate_bp,
    tax_inclusive: s.tax_inclusive === 1,
    tax_on_service_charge: s.tax_on_service_charge === 1,
    service_charge_bp: s.service_charge_bp,
    rounding: s.rounding as BillRates['rounding'],
  };
}

export function getBillRow(db: DB, id: string): BillRow | undefined {
  return db.prepare('SELECT * FROM bills WHERE id = ?').get(id) as BillRow | undefined;
}

/** The open or paid bill of a session (void bills are history). */
export function activeBillForSession(db: DB, sessionId: string): BillRow | undefined {
  return db.prepare(`SELECT * FROM bills WHERE session_id = ? AND status IN ('open','paid') ORDER BY created_at DESC LIMIT 1`).get(sessionId) as BillRow | undefined;
}

export function billableOrderRows(db: DB, sessionId: string): OrderRow[] {
  return db
    .prepare(`SELECT * FROM orders WHERE session_id = ? AND status IN (${BILLABLE_ORDER_STATUSES.map(() => '?').join(',')}) ORDER BY created_at, day_no`)
    .all(sessionId, ...BILLABLE_ORDER_STATUSES) as OrderRow[];
}

/** Same item + size + add-ons + price from several orders become one bill line (3 orders, one bill). */
export function mergeLines(orders: Order[]): BillLine[] {
  const map = new Map<string, BillLine>();
  for (const o of orders) {
    for (const it of o.items) {
      if (it.cancelled) continue;
      const addonKey = it.addons
        .map((a) => `${a.id}x${a.qty}`)
        .sort()
        .join(',');
      const key = `${it.item_id}|${it.variant?.id ?? ''}|${addonKey}|${it.unit_price}`;
      const line = map.get(key);
      if (line) {
        line.qty += it.qty;
        line.amount += it.line_total;
      } else {
        map.set(key, {
          item_id: it.item_id,
          name_en: it.name_en,
          name_ur: it.name_ur,
          variant_en: it.variant?.name_en ?? null,
          variant_ur: it.variant?.name_ur || null,
          addons: it.addons.map((a) => ({ name_en: a.name_en, name_ur: a.name_ur, qty: a.qty })),
          qty: it.qty,
          unit_price: it.unit_price,
          amount: it.line_total,
        });
      }
    }
  }
  return [...map.values()];
}

export interface BillDraft {
  orders: Order[];
  lines: BillLine[];
  breakdown: BillBreakdown;
  rates: BillRates;
  orderType: Bill['order_type'];
}

/** Lines and totals of a session for a discount (prices from the order snapshots = from the database). */
export function draftBill(db: DB, sessionId: string, rates: BillRates, discount: Discount | null): BillDraft {
  const orders = toOrders(db, billableOrderRows(db, sessionId));
  const lines = mergeLines(orders);
  const subtotal = lines.reduce((s, l) => s + l.amount, 0);
  const orderType = orders[0]?.type ?? 'dine_in';
  const breakdown = calculateBill({ subtotal, discount, order_type: orderType, settings: rates });
  return { orders, lines, breakdown, rates, orderType };
}

function names(db: DB): Map<string, string> {
  return new Map((db.prepare('SELECT id, name FROM users').all() as { id: string; name: string }[]).map((u) => [u.id, u.name]));
}

export function toPayment(r: PaymentRow, userNames: Map<string, string>): Payment {
  return {
    id: r.id,
    bill_id: r.bill_id,
    method: r.method,
    amount: r.amount,
    tendered: r.tendered,
    change: r.tendered !== null && r.tendered > r.amount ? r.tendered - r.amount : 0,
    reference: r.reference,
    received_by: r.received_by,
    received_by_name: r.received_by ? (userNames.get(r.received_by) ?? null) : null,
    created_at: r.created_at,
  };
}

export function paymentRows(db: DB, billId: string): PaymentRow[] {
  return db.prepare('SELECT * FROM payments WHERE bill_id = ? ORDER BY created_at, id').all(billId) as PaymentRow[];
}

export function toBill(db: DB, r: BillRow): Bill {
  const userNames = names(db);
  const payments = paymentRows(db, r.id).map((p) => toPayment(p, userNames));
  const paid = payments.reduce((s, p) => s + p.amount, 0);
  const orderIds = JSON.parse(r.order_ids_json) as string[];
  const nos = orderIds.length
    ? (db.prepare(`SELECT id, day_no, created_by, source FROM orders WHERE id IN (${orderIds.map(() => '?').join(',')})`).all(...orderIds) as {
        id: string;
        day_no: number;
        created_by: string | null;
        source: string;
      }[])
    : [];
  const byId = new Map(nos.map((o) => [o.id, o]));
  const session = r.session_id ? getSessionRow(db, r.session_id) : undefined;
  const waiterId = session?.waiter_id ?? orderIds.map((id) => byId.get(id)).find((o) => o?.source === 'waiter')?.created_by ?? null;
  const label = r.table_id ? ((db.prepare('SELECT label FROM tables WHERE id = ?').get(r.table_id) as { label: string } | undefined)?.label ?? null) : null;
  return {
    id: r.id,
    bill_no: r.bill_no,
    session_id: r.session_id,
    table_id: r.table_id,
    table_label: label,
    business_day_id: r.business_day_id,
    order_type: r.order_type,
    order_ids: orderIds,
    order_nos: orderIds.map((id) => byId.get(id)?.day_no).filter((n): n is number => n !== undefined),
    status: r.status,
    lines: JSON.parse(r.lines_json) as BillLine[],
    rates: JSON.parse(r.rates_json) as BillRates,
    subtotal: r.subtotal,
    discount_type: r.discount_type,
    discount_value: r.discount_value,
    discount_amount: r.discount_amount,
    net_subtotal: r.subtotal - r.discount_amount,
    service_charge: r.service_charge,
    tax: r.tax,
    tax_included: r.tax_included,
    tax_added: r.tax - r.tax_included,
    gross_total: r.gross_total,
    rounding: r.rounding,
    total: r.total,
    discount_reason: r.discount_reason,
    discount_by: r.discount_by,
    waiter_name: waiterId ? (userNames.get(waiterId) ?? null) : null,
    created_by: r.created_by,
    created_by_name: r.created_by ? (userNames.get(r.created_by) ?? null) : null,
    created_at: r.created_at,
    updated_at: r.updated_at,
    printed_count: r.printed_count,
    paid_at: r.paid_at,
    void_reason: r.void_reason,
    payments,
    paid,
    balance: Math.max(0, r.total - paid),
  };
}

export function getBill(db: DB, id: string): Bill | undefined {
  const r = getBillRow(db, id);
  return r ? toBill(db, r) : undefined;
}

/** Write a draft into a bill row (new bill or revision of an unpaid one). Caller: inside a transaction. */
export function saveBill(
  ctx: Ctx,
  p: { existing?: BillRow; sessionId: string; tableId: string | null; businessDayId: string; draft: BillDraft; discountReason: string | null; discountBy: string | null; userId: string },
): BillRow {
  const now = ctx.clock.now();
  const b = p.draft.breakdown;
  const fields = {
    subtotal: b.subtotal,
    discount_type: b.discount_type,
    discount_value: b.discount_value,
    discount_amount: b.discount_amount,
    service_charge: b.service_charge,
    tax: b.tax,
    tax_included: b.tax_included,
    gross_total: b.gross_total,
    rounding: b.rounding,
    total: b.total,
    order_type: p.draft.orderType,
    lines_json: JSON.stringify(p.draft.lines),
    order_ids_json: JSON.stringify(p.draft.orders.map((o) => o.id)),
    rates_json: JSON.stringify(p.draft.rates),
    discount_reason: b.discount_amount > 0 ? p.discountReason : null,
    discount_by: b.discount_amount > 0 ? p.discountBy : null,
    updated_at: now,
  };
  if (p.existing) {
    ctx.db
      .prepare(
        `UPDATE bills SET subtotal = @subtotal, discount_type = @discount_type, discount_value = @discount_value, discount_amount = @discount_amount,
           service_charge = @service_charge, tax = @tax, tax_included = @tax_included, gross_total = @gross_total, rounding = @rounding, total = @total,
           order_type = @order_type, lines_json = @lines_json, order_ids_json = @order_ids_json, rates_json = @rates_json,
           discount_reason = @discount_reason, discount_by = @discount_by, updated_at = @updated_at WHERE id = @id`,
      )
      .run({ ...fields, id: p.existing.id });
    return getBillRow(ctx.db, p.existing.id)!;
  }
  // bill number: continuous all year, never reset (spec Section 5)
  const billNo = ((ctx.db.prepare('SELECT MAX(bill_no) n FROM bills').get() as { n: number | null }).n ?? 0) + 1;
  const id = ulidFor(ctx);
  ctx.db
    .prepare(
      `INSERT INTO bills (id, session_id, bill_no, subtotal, discount_type, discount_value, discount_amount, service_charge, tax, tax_included, gross_total,
         rounding, total, status, printed_count, created_by, created_at, business_day_id, table_id, order_type, lines_json, order_ids_json, rates_json,
         discount_reason, discount_by, updated_at)
       VALUES (@id, @session_id, @bill_no, @subtotal, @discount_type, @discount_value, @discount_amount, @service_charge, @tax, @tax_included, @gross_total,
         @rounding, @total, 'open', 0, @created_by, @created_at, @business_day_id, @table_id, @order_type, @lines_json, @order_ids_json, @rates_json,
         @discount_reason, @discount_by, @updated_at)`,
    )
    .run({ ...fields, id, session_id: p.sessionId, bill_no: billNo, created_by: p.userId, created_at: now, business_day_id: p.businessDayId, table_id: p.tableId });
  return getBillRow(ctx.db, id)!;
}

const ulidFor = (ctx: Ctx) => ulid(ctx.clock.now());

// ---------------- totals (day close, reports) ----------------
const zeroPayments = (): SalesTotals['payments'] => ({ cash: 0, card: 0, jazzcash: 0, easypaisa: 0, bank: 0 });

/** Sales totals of a set of business days. Bill totals count paid bills only. */
export function salesTotals(db: DB, dayIds: string[]): SalesTotals {
  const t: SalesTotals = {
    orders: 0,
    cancelled_orders: 0,
    cancelled_amount: 0,
    bills: 0,
    void_bills: 0,
    subtotal: 0,
    discount: 0,
    service_charge: 0,
    tax: 0,
    rounding: 0,
    total: 0,
    payments: zeroPayments(),
    payments_total: 0,
    average_bill: 0,
    unpaid_bills: 0,
    unpaid_amount: 0,
    first_bill_no: null,
    last_bill_no: null,
  };
  if (dayIds.length === 0) return t;
  const inList = `(${dayIds.map(() => '?').join(',')})`;
  for (const r of db.prepare(`SELECT status, COUNT(*) n FROM orders WHERE business_day_id IN ${inList} GROUP BY status`).all(...dayIds) as { status: string; n: number }[]) {
    if ((BILLABLE_ORDER_STATUSES as readonly string[]).includes(r.status)) t.orders += r.n;
    if (r.status === 'cancelled') t.cancelled_orders += r.n;
  }
  t.cancelled_amount = (
    db
      .prepare(
        `SELECT COALESCE(SUM(oi.line_total), 0) s FROM order_items oi JOIN orders o ON o.id = oi.order_id
         WHERE o.business_day_id IN ${inList} AND o.status = 'cancelled' AND oi.cancelled = 0`,
      )
      .get(...dayIds) as { s: number }
  ).s;
  const paid = db
    .prepare(
      `SELECT COUNT(*) n, COALESCE(SUM(subtotal),0) subtotal, COALESCE(SUM(discount_amount),0) discount, COALESCE(SUM(service_charge),0) sc,
         COALESCE(SUM(tax),0) tax, COALESCE(SUM(rounding),0) rounding, COALESCE(SUM(total),0) total
       FROM bills WHERE business_day_id IN ${inList} AND status = 'paid'`,
    )
    .get(...dayIds) as { n: number; subtotal: number; discount: number; sc: number; tax: number; rounding: number; total: number };
  Object.assign(t, { bills: paid.n, subtotal: paid.subtotal, discount: paid.discount, service_charge: paid.sc, tax: paid.tax, rounding: paid.rounding, total: paid.total });
  t.void_bills = (db.prepare(`SELECT COUNT(*) n FROM bills WHERE business_day_id IN ${inList} AND status = 'void'`).get(...dayIds) as { n: number }).n;
  const unpaid = db
    .prepare(
      `SELECT COUNT(*) n, COALESCE(SUM(b.total - COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.bill_id = b.id), 0)), 0) due
       FROM bills b WHERE b.business_day_id IN ${inList} AND b.status = 'open'`,
    )
    .get(...dayIds) as { n: number; due: number };
  t.unpaid_bills = unpaid.n;
  t.unpaid_amount = unpaid.due;
  for (const r of db
    .prepare(
      `SELECT p.method, SUM(p.amount) s FROM payments p JOIN bills b ON b.id = p.bill_id
       WHERE b.business_day_id IN ${inList} AND b.status <> 'void' GROUP BY p.method`,
    )
    .all(...dayIds) as { method: PaymentMethod; s: number }[]) {
    t.payments[r.method] = r.s;
    t.payments_total += r.s;
  }
  const range = db.prepare(`SELECT MIN(bill_no) a, MAX(bill_no) b FROM bills WHERE business_day_id IN ${inList}`).get(...dayIds) as { a: number | null; b: number | null };
  t.first_bill_no = range.a;
  t.last_bill_no = range.b;
  t.average_bill = t.bills > 0 ? mulDivRound(t.total, 1, t.bills) : 0;
  return t;
}

export interface BusinessDayRow {
  id: string;
  opened_at: number;
  opened_by: string | null;
  closed_at: number | null;
  closed_by: string | null;
  opening_cash: number;
  closing_cash: number | null;
  totals_json: string | null;
  note: string;
}

export function openSessionCount(db: DB): number {
  return (db.prepare(`SELECT COUNT(*) n FROM table_sessions WHERE status <> 'closed'`).get() as { n: number }).n;
}

export function dayTotals(db: DB, d: BusinessDayRow, closingCash: number | null): DayTotals {
  const t = salesTotals(db, [d.id]);
  const expected = d.opening_cash + t.payments.cash;
  return {
    ...t,
    opening_cash: d.opening_cash,
    cash_expected: expected,
    closing_cash: closingCash,
    cash_difference: closingCash === null ? null : closingCash - expected,
    open_sessions: openSessionCount(db),
  };
}

export function getDayRow(db: DB, id: string): BusinessDayRow | undefined {
  return db.prepare('SELECT * FROM business_days WHERE id = ?').get(id) as BusinessDayRow | undefined;
}

export function toBusinessDay(db: DB, r: BusinessDayRow): BusinessDay {
  const userNames = names(db);
  return {
    id: r.id,
    opened_at: r.opened_at,
    opened_by: r.opened_by,
    opened_by_name: r.opened_by ? (userNames.get(r.opened_by) ?? null) : null,
    closed_at: r.closed_at,
    closed_by: r.closed_by,
    closed_by_name: r.closed_by ? (userNames.get(r.closed_by) ?? null) : null,
    opening_cash: r.opening_cash,
    closing_cash: r.closing_cash,
    note: r.note,
    totals: r.closed_at && r.totals_json ? (JSON.parse(r.totals_json) as DayTotals) : dayTotals(db, r, r.closing_cash),
  };
}
