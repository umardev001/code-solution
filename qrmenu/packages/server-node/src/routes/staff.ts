/** Staff endpoints: PIN login, tables, orders (kitchen / waiter), calls, devices, out-of-stock. */
import { canCancel, canTransition, can, LIMITS, permissionsOf, type StaffOrderBody } from '@qrmenu/shared';
import { signToken, type StaffTokenPayload } from '../auth.js';
import { emitCall, emitMenu, emitOrder, emitSession, emitTable } from '../emit.js';
import { ApiError, notFound } from '../errors.js';
import { getItem, getItemRow, listItems } from '../repo/menu.js';
import {
  audit,
  checkPinOrLock,
  currentBusinessDay,
  ensureBusinessDay,
  expireCalls,
  getCallRow,
  getDeviceRow,
  getUserRow,
  ROLE_ORDER,
  toCall,
  toDevice,
  type CallRow,
  type DeviceRow,
  type UserRow,
} from '../repo/misc.js';
import {
  getOrder,
  getOrderItemRow,
  getOrderRow,
  insertOrder,
  syncOrderWithItems,
  toOrderItemDto,
  priceLines,
  sessionActiveOrderCount,
  sessionHasBillableOrActive,
  toOrders,
  type OrderRow,
} from '../repo/orders.js';
import { bumpMenuVersion } from '../repo/settings.js';
import {
  closeSessionRow,
  getSessionRow,
  getTable,
  getTableRow,
  listSessionSummaries,
  listTables,
  mergeSessions,
  openSession,
  toSession,
  transferSession,
  type SessionRow,
} from '../repo/tables.js';
import { assertCanOrder } from '../license.js';
import type { Ctx } from '../context.js';
import { queueKots } from '../print/jobs.js';
import { activeBillForSession, billableOrderRows } from '../repo/bills.js';
import { assertBillChangeable, refreshOpenBill } from './billing.js';
import { emitBill } from '../emit.js';
import { requireStaff, type HandlerMap } from './types.js';

function loadOrderOr404(ctx: Ctx, id: string): OrderRow {
  const o = getOrderRow(ctx.db, id);
  if (!o) throw notFound('Order');
  return o;
}

/** Expire stale calls and tell the screens. */
export function runCallExpiry(ctx: Ctx): void {
  const expired = expireCalls(ctx);
  const tables = new Set<string>();
  for (const c of expired) {
    emitCall(ctx, c, 'call.updated');
    tables.add(c.table_id);
  }
  for (const t of tables) emitTable(ctx, t);
}

/** If a session ended up with nothing billable (all rejected/cancelled), free the table. */
function closeEmptySession(ctx: Ctx, sessionId: string | null, userId: string): SessionRow | null {
  if (!sessionId) return null;
  if (activeBillForSession(ctx.db, sessionId)) return null;
  const s = getSessionRow(ctx.db, sessionId);
  if (!s || s.status === 'closed') return null;
  if (sessionHasBillableOrActive(ctx.db, sessionId)) return null;
  return closeSessionRow(ctx, s, userId);
}

/** A paid takeaway / delivery ticket closes once all its food is handed over. */
function closePaidTicket(ctx: Ctx, sessionId: string | null, userId: string): SessionRow | null {
  if (!sessionId) return null;
  const s = getSessionRow(ctx.db, sessionId);
  if (!s || s.kind === 'dine_in' || s.status === 'closed') return null;
  const bill = activeBillForSession(ctx.db, s.id);
  if (!bill || bill.status !== 'paid') return null;
  if (sessionActiveOrderCount(ctx.db, s.id) > 0) return null;
  return closeSessionRow(ctx, s, userId);
}

/** Events after a transfer / merge: every moved order (new table label on the kitchen), both tables, bill. */
function moveAfter(ctx: Ctx, sessionId: string, fromTableId: string, toTableId: string): void {
  for (const r of ctx.db.prepare('SELECT id FROM orders WHERE session_id = ?').all(sessionId) as { id: string }[]) emitOrder(ctx, r.id, 'order.updated');
  emitSession(ctx, sessionId);
  emitTable(ctx, fromTableId);
  emitTable(ctx, toTableId);
  const bill = activeBillForSession(ctx.db, sessionId);
  if (bill) emitBill(ctx, bill.id);
}

function startOfToday(): number {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export const staffHandlers: HandlerMap = {
  // ---------------- auth ----------------
  authStaff: ({ ctx }) => {
    const rows = ctx.db.prepare('SELECT id, name, role FROM users WHERE active = 1 AND deleted_at IS NULL').all() as Pick<UserRow, 'id' | 'name' | 'role'>[];
    rows.sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.name.localeCompare(b.name));
    return { staff: rows };
  },

  authLogin: ({ ctx, body }) => {
    const now = ctx.clock.now();
    const user = getUserRow(ctx.db, body.user_id);
    if (!user || !user.active) throw notFound('User');
    checkPinOrLock(ctx, user, body.pin);
    const payload: StaffTokenPayload = { typ: 'staff', uid: user.id, role: user.role, tv: user.token_version, iat: now, exp: now + LIMITS.staffTokenTtlMs };
    return {
      token: signToken(ctx.secret, payload),
      expires_at: payload.exp,
      user: { id: user.id, name: user.name, role: user.role },
      permissions: permissionsOf(user.role),
    };
  },

  authMe: (a) => {
    const s = requireStaff(a);
    return { user: { id: s.id, name: s.name, role: s.role }, permissions: permissionsOf(s.role), expires_at: s.exp, pin_is_default: s.pinIsDefault };
  },

  // ---------------- tables ----------------
  tablesList: ({ ctx }) => {
    runCallExpiry(ctx);
    return { tables: listTables(ctx.db) };
  },

  sessionClose: (a) => {
    const { ctx, params } = a;
    const staff = requireStaff(a);
    const s = getSessionRow(ctx.db, params.id);
    if (!s) throw notFound('Session');
    if (s.status === 'closed') throw new ApiError('SESSION_CLOSED', 'Session is already closed');
    const active = sessionActiveOrderCount(ctx.db, s.id);
    if (active > 0) throw new ApiError('ACTIVE_ORDERS', `${active} order(s) are still in progress`, { active_orders: active });
    if (billableOrderRows(ctx.db, s.id).length > 0) {
      const bill = activeBillForSession(ctx.db, s.id);
      if (!bill || bill.status !== 'paid') throw new ApiError('BILL_UNPAID', bill ? `Bill #${bill.bill_no} is not paid yet` : 'Make the bill and take payment first');
    }
    const closed = ctx.db.transaction(() => {
      const row = closeSessionRow(ctx, s, staff.id);
      audit(ctx, staff.id, 'session.close', 'session', s.id, { table_id: s.table_id });
      return row;
    })();
    emitSession(ctx, closed.id);
    emitTable(ctx, closed.table_id);
    return { session: toSession(closed), table: closed.table_id ? (getTable(ctx.db, closed.table_id) ?? null) : null };
  },

  tableTransfer: (a) => {
    const { ctx, params, body } = a;
    const staff = requireStaff(a);
    const from = getTableRow(ctx.db, params.id);
    if (!from) throw notFound('Table');
    const to = getTableRow(ctx.db, body.to_table_id);
    if (!to) throw notFound('Table');
    const r = ctx.db
      .transaction(() => {
        const res = transferSession(ctx, from, to);
        audit(ctx, staff.id, 'table.transfer', 'session', res.session.id, { from: from.label, to: to.label, orders: res.moved });
        return res;
      })
      .immediate();
    moveAfter(ctx, r.session.id, from.id, to.id);
    return { session: toSession(r.session), from_table: getTable(ctx.db, from.id)!, to_table: getTable(ctx.db, to.id)!, moved_orders: r.moved };
  },

  tableMerge: (a) => {
    const { ctx, params, body } = a;
    const staff = requireStaff(a);
    const from = getTableRow(ctx.db, params.id);
    if (!from) throw notFound('Table');
    const into = getTableRow(ctx.db, body.into_table_id);
    if (!into) throw notFound('Table');
    const r = ctx.db
      .transaction(() => {
        const res = mergeSessions(ctx, from, into, staff.id);
        audit(ctx, staff.id, 'table.merge', 'session', res.target.id, { from: from.label, into: into.label, orders: res.moved, closed_session: res.source.id });
        return res;
      })
      .immediate();
    // customer phones of the merged table now follow the other session
    ctx.hub.moveSession(r.source.id, r.target.id);
    emitSession(ctx, r.source.id);
    moveAfter(ctx, r.target.id, from.id, into.id);
    return { session: toSession(r.target), from_table: getTable(ctx.db, from.id)!, to_table: getTable(ctx.db, into.id)!, moved_orders: r.moved };
  },

  sessionsList: ({ ctx, query }) => {
    const q = query as { kind?: string; status?: string };
    const kinds: SessionRow['kind'][] =
      q.kind === 'takeaway' || q.kind === 'delivery' || q.kind === 'dine_in'
        ? [q.kind]
        : q.kind === 'all'
          ? ['dine_in', 'takeaway', 'delivery']
          : ['takeaway', 'delivery'];
    const day = currentBusinessDay(ctx.db);
    const since = q.status === 'today' ? (day?.opened_at ?? startOfToday()) : null;
    return { sessions: listSessionSummaries(ctx.db, { kinds, since }) };
  },

  // ---------------- orders ----------------
  ordersList: ({ ctx, query }) => {
    const where: string[] = [];
    const args: unknown[] = [];
    const day = query.day ?? 'current';
    if (day === 'current') {
      const d = currentBusinessDay(ctx.db);
      if (!d) return { orders: [], server_time: ctx.clock.now() };
      where.push('business_day_id = ?');
      args.push(d.id);
    } else if (day !== 'all') {
      where.push('business_day_id = ?');
      args.push(day);
    }
    if (query.status) {
      const statuses = String(query.status).split(',');
      where.push(`status IN (${statuses.map(() => '?').join(',')})`);
      args.push(...statuses);
    }
    if (query.since !== undefined) {
      where.push('updated_at > ?');
      args.push(query.since);
    }
    if (query.session_id) {
      where.push('session_id = ?');
      args.push(query.session_id);
    }
    if (query.table_id) {
      where.push('table_id = ?');
      args.push(query.table_id);
    }
    if (query.station) {
      where.push('id IN (SELECT order_id FROM order_items WHERE station = ? COLLATE NOCASE)');
      args.push(query.station);
    }
    const limit = query.limit ?? 300;
    // newest N, returned oldest first (kitchen reads top to bottom)
    const rows = ctx.db
      .prepare(`SELECT * FROM (SELECT * FROM orders ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC LIMIT ?) ORDER BY created_at`)
      .all(...args, limit) as OrderRow[];
    return { orders: toOrders(ctx.db, rows), server_time: ctx.clock.now() };
  },

  orderGet: ({ ctx, params }) => {
    const o = getOrder(ctx.db, params.id);
    if (!o) throw notFound('Order');
    return { order: o };
  },

  orderCreate: (a) => {
    const { ctx } = a;
    const staff = requireStaff(a);
    const body = a.body as StaffOrderBody;
    // an open takeaway / delivery ticket gets more food
    const ticket = body.session_id ? getSessionRow(ctx.db, body.session_id) : undefined;
    if (body.session_id) {
      if (!ticket) throw notFound('Session');
      if (ticket.kind === 'dine_in') throw new ApiError('VALIDATION_ERROR', 'session_id is for takeaway / delivery tickets; use table_id', { field: 'session_id' });
      if (body.table_id) throw new ApiError('VALIDATION_ERROR', 'A takeaway / delivery ticket has no table', { field: 'table_id' });
      if (body.type && body.type !== ticket.kind) throw new ApiError('VALIDATION_ERROR', `This ticket is ${ticket.kind}`, { field: 'type' });
      if (ticket.status === 'closed') throw new ApiError('SESSION_CLOSED', 'This ticket is already closed');
      if (ticket.status !== 'open') throw new ApiError('SESSION_CLOSED', 'The bill of this ticket is already made');
    }
    const type = ticket?.kind ?? body.type ?? (body.table_id ? 'dine_in' : 'takeaway');
    if (type === 'dine_in' && !body.table_id) throw new ApiError('VALIDATION_ERROR', 'Dine-in order needs a table', { field: 'table_id' });
    if (type !== 'dine_in' && body.table_id) throw new ApiError('VALIDATION_ERROR', 'A takeaway / delivery order has no table', { field: 'table_id' });
    if (type === 'delivery' && !ticket && (!body.customer?.phone?.trim() || !body.customer?.address?.trim())) {
      throw new ApiError('VALIDATION_ERROR', 'Delivery needs the customer phone and address', { field: 'customer' });
    }
    const table = body.table_id ? getTableRow(ctx.db, body.table_id) : undefined;
    if (body.table_id && !table) throw notFound('Table');

    if (body.client_order_id) {
      const existing = (
        table
          ? ctx.db.prepare('SELECT * FROM orders WHERE table_id = ? AND client_order_id = ?').get(table.id, body.client_order_id)
          : ctx.db.prepare('SELECT * FROM orders WHERE table_id IS NULL AND client_order_id = ? AND created_by = ?').get(body.client_order_id, staff.id)
      ) as OrderRow | undefined;
      if (existing) return { order: toOrders(ctx.db, [existing])[0] };
    }
    assertCanOrder(ctx);

    const lines = priceLines(ctx.db, body.items);
    let openedSession: string | null = null;
    const order = ctx.db
      .transaction((): OrderRow => {
        let session: SessionRow | undefined;
        let isAddon = false;
        if (type !== 'dine_in') {
          if (ticket) {
            session = getSessionRow(ctx.db, ticket.id)!;
            if (session.status !== 'open') throw new ApiError('SESSION_CLOSED', 'The bill of this ticket is already made');
            isAddon = sessionHasBillableOrActive(ctx.db, session.id);
          } else {
            session = openSession(ctx, null, null, { kind: type, customer: body.customer });
            openedSession = session.id;
          }
        } else if (table) {
          const fresh = getTableRow(ctx.db, table.id)!;
          session = fresh.current_session_id ? getSessionRow(ctx.db, fresh.current_session_id) : undefined;
          if (!session || session.status === 'closed') {
            session = openSession(ctx, fresh, staff.role === 'waiter' ? staff.id : null);
            openedSession = session.id;
          } else {
            isAddon = sessionHasBillableOrActive(ctx.db, session.id);
          }
          if (session.status !== 'open') throw new ApiError('SESSION_CLOSED', 'Bill already printed for this table');
        }
        const day = ensureBusinessDay(ctx, null);
        const row = insertOrder(ctx, {
          sessionId: session?.id ?? null,
          tableId: table?.id ?? null,
          businessDayId: day.id,
          source: staff.role === 'waiter' ? 'waiter' : 'counter',
          type,
          status: 'new',
          isAddon,
          note: body.note?.trim() ?? '',
          createdBy: staff.id,
          deviceId: null,
          clientOrderId: body.client_order_id ?? null,
          lines,
        });
        queueKots(ctx, row.id);
        return row;
      })
      .immediate();
    ctx.printer.kick();
    if (openedSession) emitSession(ctx, openedSession);
    emitOrder(ctx, order.id, 'order.created');
    emitTable(ctx, order.table_id);
    return { order: getOrder(ctx.db, order.id)! };
  },

  orderApprove: (a) => {
    const { ctx, params } = a;
    const o = loadOrderOr404(ctx, params.id);
    if (o.status !== 'pending_approval') throw new ApiError('INVALID_STATUS_TRANSITION', `Order is ${o.status}, not waiting for approval`);
    const staff = requireStaff(a);
    const now = ctx.clock.now();
    ctx.db.transaction(() => {
      ctx.db.prepare(`UPDATE orders SET status = 'new', accepted_at = ?, accepted_by = ?, updated_at = ? WHERE id = ?`).run(now, staff.id, now, o.id);
      queueKots(ctx, o.id);
    })();
    ctx.printer.kick();
    emitOrder(ctx, o.id, 'order.updated');
    emitTable(ctx, o.table_id);
    return { order: getOrder(ctx.db, o.id)! };
  },

  orderReject: (a) => {
    const { ctx, params, body } = a;
    const staff = requireStaff(a);
    const o = loadOrderOr404(ctx, params.id);
    if (o.status !== 'pending_approval') throw new ApiError('INVALID_STATUS_TRANSITION', `Order is ${o.status}, not waiting for approval`);
    const now = ctx.clock.now();
    const closed = ctx.db.transaction(() => {
      ctx.db.prepare(`UPDATE orders SET status = 'rejected', cancel_reason = ?, cancelled_by = ?, updated_at = ? WHERE id = ?`).run(body.reason, staff.id, now, o.id);
      audit(ctx, staff.id, 'order.reject', 'order', o.id, { reason: body.reason, day_no: o.day_no });
      return closeEmptySession(ctx, o.session_id, staff.id);
    })();
    emitOrder(ctx, o.id, 'order.updated');
    if (closed) emitSession(ctx, closed.id);
    emitTable(ctx, o.table_id);
    return { order: getOrder(ctx.db, o.id)! };
  },

  orderStatus: (a) => {
    const { ctx, params, body } = a;
    const staff = requireStaff(a);
    const target = body.status as 'preparing' | 'ready' | 'served';
    const needed = target === 'served' ? 'orders.serve' : 'orders.kitchen_status';
    if (!can(staff.role, needed)) throw new ApiError('FORBIDDEN', `Your role cannot mark orders ${target}`);
    const o = loadOrderOr404(ctx, params.id);
    if (o.status === target) return { order: getOrder(ctx.db, o.id)! };
    if (!canTransition(o.status, target)) throw new ApiError('INVALID_STATUS_TRANSITION', `Cannot change ${o.status} to ${target}`, { from: o.status, to: target });
    const now = ctx.clock.now();
    const closed = ctx.db.transaction(() => {
      if (target === 'preparing') {
        ctx.db.prepare(`UPDATE orders SET status = 'preparing', ready_at = NULL, updated_at = ? WHERE id = ?`).run(now, o.id);
        // back from "ready": the item ticks go too
        if (o.status === 'ready') ctx.db.prepare('UPDATE order_items SET ready_at = NULL WHERE order_id = ?').run(o.id);
      }
      if (target === 'ready') {
        ctx.db.prepare(`UPDATE orders SET status = 'ready', ready_at = ?, updated_at = ? WHERE id = ?`).run(now, now, o.id);
        ctx.db.prepare('UPDATE order_items SET ready_at = ? WHERE order_id = ? AND ready_at IS NULL AND cancelled = 0').run(now, o.id);
      }
      if (target === 'served') {
        ctx.db.prepare(`UPDATE orders SET status = 'served', served_at = ?, served_by = ?, updated_at = ? WHERE id = ?`).run(now, staff.id, now, o.id);
        return closePaidTicket(ctx, o.session_id, staff.id);
      }
      return null;
    })();
    emitOrder(ctx, o.id, 'order.updated');
    if (closed) emitSession(ctx, closed.id);
    else if (o.session_id && o.table_id === null) emitSession(ctx, o.session_id);
    emitTable(ctx, o.table_id);
    return { order: getOrder(ctx.db, o.id)! };
  },

  orderItemReady: (a) => {
    const { ctx, params, body } = a;
    const o = loadOrderOr404(ctx, params.id);
    const it = getOrderItemRow(ctx.db, o.id, params.item_id);
    if (!it) throw notFound('Order item');
    if (it.cancelled) throw new ApiError('CONFLICT', 'This item was cancelled');
    if (!['new', 'preparing', 'ready'].includes(o.status)) throw new ApiError('INVALID_STATUS_TRANSITION', `The order is ${o.status}`, { status: o.status });
    const now = ctx.clock.now();
    ctx.db.transaction(() => {
      ctx.db.prepare('UPDATE order_items SET ready_at = ? WHERE id = ?').run(body.ready ? (it.ready_at ?? now) : null, it.id);
      syncOrderWithItems(ctx, getOrderRow(ctx.db, o.id)!);
    })();
    emitOrder(ctx, o.id, 'order.updated');
    emitTable(ctx, o.table_id);
    if (o.session_id && o.table_id === null) emitSession(ctx, o.session_id);
    return { order: getOrder(ctx.db, o.id)! };
  },

  orderItemCancel: (a) => {
    const { ctx, params, body } = a;
    const staff = requireStaff(a);
    const o = loadOrderOr404(ctx, params.id);
    const it = getOrderItemRow(ctx.db, o.id, params.item_id);
    if (!it) throw notFound('Order item');
    if (it.cancelled) throw new ApiError('CONFLICT', 'This item is already cancelled');
    if (!['pending_approval', 'new', 'preparing', 'ready'].includes(o.status)) {
      throw new ApiError('INVALID_STATUS_TRANSITION', `An item of a ${o.status} order cannot be cancelled`);
    }
    if (!canCancel(staff.role, o.status)) throw new ApiError('FORBIDDEN', 'Only a Manager or Owner can cancel after cooking started');
    assertBillChangeable(ctx, o.session_id);
    const left = (ctx.db.prepare('SELECT COUNT(*) n FROM order_items WHERE order_id = ? AND cancelled = 0').get(o.id) as { n: number }).n;
    const now = ctx.clock.now();
    const kotSent = ['new', 'preparing', 'ready'].includes(o.status);
    let billId: string | null = null;
    const closed = ctx.db.transaction(() => {
      ctx.db
        .prepare('UPDATE order_items SET cancelled = 1, cancel_reason = ?, cancelled_by = ?, cancelled_at = ? WHERE id = ?')
        .run(body.reason, staff.id, now, it.id);
      audit(ctx, staff.id, 'order.item_cancel', 'order', o.id, {
        reason: body.reason,
        item: it.name_snapshot,
        qty: it.qty,
        amount: it.line_total,
        from_status: o.status,
        day_no: o.day_no,
      });
      if (kotSent) queueKots(ctx, o.id, { heading: 'CANCEL', items: [toOrderItemDto(getOrderItemRow(ctx.db, o.id, it.id)!)] });
      if (left <= 1) {
        // last item gone: the whole order is cancelled
        ctx.db.prepare(`UPDATE orders SET status = 'cancelled', cancel_reason = ?, cancelled_by = ?, updated_at = ? WHERE id = ?`).run(body.reason, staff.id, now, o.id);
      } else if (kotSent) {
        syncOrderWithItems(ctx, getOrderRow(ctx.db, o.id)!);
      } else {
        ctx.db.prepare('UPDATE orders SET updated_at = ? WHERE id = ?').run(now, o.id);
      }
      if (o.session_id) billId = refreshOpenBill(ctx, o.session_id, staff.id);
      return left <= 1 ? closeEmptySession(ctx, o.session_id, staff.id) : null;
    })();
    ctx.printer.kick();
    if (billId) emitBill(ctx, billId);
    emitOrder(ctx, o.id, left <= 1 ? 'order.cancelled' : 'order.updated');
    if (closed) emitSession(ctx, closed.id);
    else if (o.session_id && o.table_id === null) emitSession(ctx, o.session_id);
    emitTable(ctx, o.table_id);
    return { order: getOrder(ctx.db, o.id)! };
  },

  stationsList: ({ ctx }) => {
    const rows = ctx.db.prepare(`SELECT DISTINCT station FROM categories WHERE station <> '' ORDER BY station COLLATE NOCASE`).all() as { station: string }[];
    return { stations: rows.map((r) => r.station) };
  },

  orderCancel: (a) => {
    const { ctx, params, body } = a;
    const staff = requireStaff(a);
    const o = loadOrderOr404(ctx, params.id);
    if (!['pending_approval', 'new', 'preparing', 'ready'].includes(o.status)) {
      throw new ApiError('INVALID_STATUS_TRANSITION', `A ${o.status} order cannot be cancelled`);
    }
    if (!canCancel(staff.role, o.status)) throw new ApiError('FORBIDDEN', 'Only a Manager or Owner can cancel an order after cooking started');
    assertBillChangeable(ctx, o.session_id);
    const now = ctx.clock.now();
    let billId: string | null = null;
    const kotSent = ['new', 'preparing', 'ready'].includes(o.status);
    const closed = ctx.db.transaction(() => {
      const before = getOrder(ctx.db, o.id)!;
      ctx.db.prepare(`UPDATE orders SET status = 'cancelled', cancel_reason = ?, cancelled_by = ?, updated_at = ? WHERE id = ?`).run(body.reason, staff.id, now, o.id);
      audit(ctx, staff.id, 'order.cancel', 'order', o.id, { reason: body.reason, from_status: o.status, day_no: o.day_no, amount: before.total });
      // the kitchen already has the KOT: tell it to stop (spec Section 12, CANCEL KOT)
      if (kotSent) queueKots(ctx, o.id, { heading: 'CANCEL', items: before.items.filter((i) => !i.cancelled) });
      if (o.session_id) billId = refreshOpenBill(ctx, o.session_id, staff.id);
      return closeEmptySession(ctx, o.session_id, staff.id);
    })();
    ctx.printer.kick();
    if (billId) emitBill(ctx, billId);
    emitOrder(ctx, o.id, 'order.cancelled');
    if (closed) emitSession(ctx, closed.id);
    emitTable(ctx, o.table_id);
    return { order: getOrder(ctx.db, o.id)! };
  },

  // ---------------- calls ----------------
  callsList: ({ ctx, query }) => {
    runCallExpiry(ctx);
    const rows =
      query.status === 'all'
        ? (ctx.db.prepare('SELECT * FROM call_requests ORDER BY created_at DESC LIMIT 100').all() as CallRow[])
        : (ctx.db.prepare(`SELECT * FROM call_requests WHERE status = 'open' ORDER BY created_at`).all() as CallRow[]);
    return { calls: rows.map((r) => toCall(ctx.db, r)) };
  },

  callDone: (a) => {
    const { ctx, params } = a;
    const staff = requireStaff(a);
    const c = getCallRow(ctx.db, params.id);
    if (!c) throw notFound('Call');
    if (c.status === 'open') {
      ctx.db.prepare(`UPDATE call_requests SET status = 'done', done_by = ?, done_at = ? WHERE id = ?`).run(staff.id, ctx.clock.now(), c.id);
      emitCall(ctx, c.id, 'call.updated');
      emitTable(ctx, c.table_id);
    }
    return { call: toCall(ctx.db, getCallRow(ctx.db, c.id)!) };
  },

  // ---------------- out of stock ----------------
  itemsList: ({ ctx, query }) => ({ items: listItems(ctx.db, { lang: query.lang ?? 'en', publicOnly: true, includeUnavailable: true }) }),

  itemAvailability: (a) => {
    const { ctx, params, body } = a;
    const staff = requireStaff(a);
    const row = getItemRow(ctx.db, params.id);
    if (!row) throw notFound('Item');
    if (Boolean(row.available) !== body.available) {
      ctx.db.transaction(() => {
        ctx.db.prepare('UPDATE items SET available = ?, updated_at = ? WHERE id = ?').run(body.available ? 1 : 0, ctx.clock.now(), row.id);
        bumpMenuVersion(ctx.db);
        audit(ctx, staff.id, body.available ? 'item.in_stock' : 'item.out_of_stock', 'item', row.id, { name: row.name_en });
      })();
      emitMenu(ctx, 'availability', { item_id: row.id, available: body.available });
    }
    return { item: getItem(ctx.db, row.id)! };
  },

  // ---------------- devices ----------------
  devicesList: ({ ctx }) => {
    const online = ctx.hub.onlineDeviceIds();
    const rows = ctx.db.prepare('SELECT * FROM devices ORDER BY last_seen DESC LIMIT 300').all() as DeviceRow[];
    return { devices: rows.map((r) => toDevice(r, online)) };
  },

  deviceBlock: (a) => setBlocked(a.ctx, a.params.id, true, requireStaff(a).id),
  deviceUnblock: (a) => setBlocked(a.ctx, a.params.id, false, requireStaff(a).id),
};

function setBlocked(ctx: Ctx, id: string, blocked: boolean, userId: string) {
  const d = getDeviceRow(ctx.db, id);
  if (!d) throw notFound('Device');
  if (d.kind !== 'customer') throw new ApiError('FORBIDDEN', 'Only customer phones can be blocked');
  ctx.db.prepare('UPDATE devices SET blocked = ? WHERE id = ?').run(blocked ? 1 : 0, id);
  audit(ctx, userId, blocked ? 'device.block' : 'device.unblock', 'device', id, {});
  return { device: toDevice(getDeviceRow(ctx.db, id)!, ctx.hub.onlineDeviceIds()) };
}
