/** Staff endpoints: PIN login, tables, orders (kitchen / waiter), calls, devices, out-of-stock. */
import { canCancel, canTransition, can, LIMITS, permissionsOf, type StaffOrderBody } from '@qrmenu/shared';
import { signToken, verifyPin, type StaffTokenPayload } from '../auth.js';
import { emitCall, emitMenu, emitOrder, emitSession, emitTable } from '../emit.js';
import { ApiError, notFound } from '../errors.js';
import { getItem, getItemRow, listItems } from '../repo/menu.js';
import {
  audit,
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
  getOrderRow,
  insertOrder,
  priceLines,
  sessionActiveOrderCount,
  sessionHasBillableOrActive,
  toOrders,
  type OrderRow,
} from '../repo/orders.js';
import { bumpMenuVersion } from '../repo/settings.js';
import { closeSessionRow, getSessionRow, getTable, getTableRow, listTables, openSession, toSession, type SessionRow } from '../repo/tables.js';
import type { Ctx } from '../context.js';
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
  const s = getSessionRow(ctx.db, sessionId);
  if (!s || s.status === 'closed') return null;
  if (sessionHasBillableOrActive(ctx.db, sessionId)) return null;
  return closeSessionRow(ctx, s, userId);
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
    if (user.locked_until && user.locked_until > now) {
      throw new ApiError('USER_LOCKED', 'Too many wrong PINs. Try again in 5 minutes.', { locked_until: user.locked_until });
    }
    if (!verifyPin(body.pin, user.pin_hash)) {
      const attempts = user.failed_attempts + 1;
      if (attempts >= LIMITS.pinMaxAttempts) {
        const until = now + LIMITS.pinLockMs;
        ctx.db.prepare('UPDATE users SET failed_attempts = 0, locked_until = ? WHERE id = ?').run(until, user.id);
        audit(ctx, null, 'auth.locked', 'user', user.id, { attempts });
        throw new ApiError('USER_LOCKED', 'Too many wrong PINs. Try again in 5 minutes.', { locked_until: until });
      }
      ctx.db.prepare('UPDATE users SET failed_attempts = ?, locked_until = NULL WHERE id = ?').run(attempts, user.id);
      throw new ApiError('INVALID_PIN', 'Wrong PIN', { attempts_left: LIMITS.pinMaxAttempts - attempts });
    }
    ctx.db.prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?').run(user.id);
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
    const closed = ctx.db.transaction(() => {
      const row = closeSessionRow(ctx, s, staff.id);
      audit(ctx, staff.id, 'session.close', 'session', s.id, { table_id: s.table_id });
      return row;
    })();
    emitSession(ctx, closed.id);
    emitTable(ctx, closed.table_id);
    return { session: toSession(closed), table: getTable(ctx.db, closed.table_id)! };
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
    const type = body.type ?? (body.table_id ? 'dine_in' : 'takeaway');
    if (type === 'dine_in' && !body.table_id) throw new ApiError('VALIDATION_ERROR', 'Dine-in order needs a table', { field: 'table_id' });
    const table = body.table_id ? getTableRow(ctx.db, body.table_id) : undefined;
    if (body.table_id && !table) throw notFound('Table');

    if (body.client_order_id && table) {
      const existing = ctx.db.prepare('SELECT * FROM orders WHERE table_id = ? AND client_order_id = ?').get(table.id, body.client_order_id) as OrderRow | undefined;
      if (existing) return { order: toOrders(ctx.db, [existing])[0] };
    }

    const lines = priceLines(ctx.db, body.items);
    let openedSession: string | null = null;
    const order = ctx.db
      .transaction((): OrderRow => {
        let session: SessionRow | undefined;
        let isAddon = false;
        if (table && type === 'dine_in') {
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
        const day = ensureBusinessDay(ctx, staff.id);
        return insertOrder(ctx, {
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
      })
      .immediate();
    if (openedSession) emitSession(ctx, openedSession);
    emitOrder(ctx, order.id, 'order.created');
    emitTable(ctx, order.table_id);
    return { order: getOrder(ctx.db, order.id)! };
  },

  orderApprove: (a) => {
    const { ctx, params } = a;
    const o = loadOrderOr404(ctx, params.id);
    if (o.status !== 'pending_approval') throw new ApiError('INVALID_STATUS_TRANSITION', `Order is ${o.status}, not waiting for approval`);
    const now = ctx.clock.now();
    ctx.db.prepare(`UPDATE orders SET status = 'new', accepted_at = ?, updated_at = ? WHERE id = ?`).run(now, now, o.id);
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
    if (target === 'preparing') ctx.db.prepare(`UPDATE orders SET status = 'preparing', ready_at = NULL, updated_at = ? WHERE id = ?`).run(now, o.id);
    if (target === 'ready') ctx.db.prepare(`UPDATE orders SET status = 'ready', ready_at = ?, updated_at = ? WHERE id = ?`).run(now, now, o.id);
    if (target === 'served') ctx.db.prepare(`UPDATE orders SET status = 'served', served_at = ?, updated_at = ? WHERE id = ?`).run(now, now, o.id);
    emitOrder(ctx, o.id, 'order.updated');
    emitTable(ctx, o.table_id);
    return { order: getOrder(ctx.db, o.id)! };
  },

  orderCancel: (a) => {
    const { ctx, params, body } = a;
    const staff = requireStaff(a);
    const o = loadOrderOr404(ctx, params.id);
    if (!['pending_approval', 'new', 'preparing', 'ready'].includes(o.status)) {
      throw new ApiError('INVALID_STATUS_TRANSITION', `A ${o.status} order cannot be cancelled`);
    }
    if (!canCancel(staff.role, o.status)) throw new ApiError('FORBIDDEN', 'Only a Manager or Owner can cancel an order after cooking started');
    const now = ctx.clock.now();
    const closed = ctx.db.transaction(() => {
      ctx.db.prepare(`UPDATE orders SET status = 'cancelled', cancel_reason = ?, cancelled_by = ?, updated_at = ? WHERE id = ?`).run(body.reason, staff.id, now, o.id);
      audit(ctx, staff.id, 'order.cancel', 'order', o.id, { reason: body.reason, from_status: o.status, day_no: o.day_no });
      return closeEmptySession(ctx, o.session_id, staff.id);
    })();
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
