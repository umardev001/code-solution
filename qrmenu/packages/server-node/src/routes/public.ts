/** Customer endpoints: menu, join table session, place order, my orders, call staff. */
import { timingSafeEqual } from 'node:crypto';
import { calculateBill, LIMITS, type Lang, type PublicOrderBody } from '@qrmenu/shared';
import { assertCanOrder } from '../license.js';
import { activeBillForSession, draftBill, ratesFrom, toBill } from '../repo/bills.js';
import { signToken, type CustomerTokenPayload } from '../auth.js';
import type { Ctx } from '../context.js';
import { emitCall, emitOrder, emitSession, emitTable } from '../emit.js';
import { queueKots } from '../print/jobs.js';
import { ApiError } from '../errors.js';
import { listCategories, listItems } from '../repo/menu.js';
import { ensureBusinessDay, getDeviceRow, toCall, touchDevice, type CallRow } from '../repo/misc.js';
import { getOrderRow, insertOrder, priceLines, sessionHasAcceptedOrder, sessionHasBillableOrActive, toOrders, toPublicOrder, type OrderRow } from '../repo/orders.js';
import { getSettingsRow, restaurantInfo } from '../repo/settings.js';
import { findTable, getSessionRow, getTableRow, openSession, type SessionRow } from '../repo/tables.js';
import { ulid } from '@qrmenu/shared';
import { requireCustomer, type HandlerArgs, type HandlerMap } from './types.js';

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function customerToken(ctx: Ctx, tableId: string, sessionId: string | null): { token: string; exp: number } {
  const now = ctx.clock.now();
  const exp = now + (sessionId ? LIMITS.customerSessionTtlMs : LIMITS.customerJoinTtlMs);
  const payload: CustomerTokenPayload = { typ: 'cust', tid: tableId, sid: sessionId, iat: now, exp };
  return { token: signToken(ctx.secret, payload), exp };
}

function assertDeviceAllowed(a: HandlerArgs): void {
  touchDevice(a.ctx, a.deviceId, 'customer', a.ip);
  const d = getDeviceRow(a.ctx.db, a.deviceId);
  if (d?.blocked) throw new ApiError('DEVICE_BLOCKED', 'This phone has been blocked by the staff');
}

export const publicHandlers: HandlerMap = {
  ping: ({ ctx }) => ({ ok: true, server_time: ctx.clock.now(), version: ctx.config.version, app: 'IronicXsoft QR Menu' }),

  publicMenu: ({ ctx, req, reply, query }) => {
    const settings = getSettingsRow(ctx.db);
    const langs = JSON.parse(settings.languages) as Lang[];
    const lang: Lang = query.lang && langs.includes(query.lang) ? query.lang : (settings.default_lang as Lang);
    const etag = `W/"menu-${settings.menu_version}-${lang}"`;
    reply.header('ETag', etag);
    reply.header('Cache-Control', 'no-cache');
    if (req.headers['if-none-match'] === etag) {
      reply.code(304).send();
      return;
    }
    return {
      restaurant: restaurantInfo(settings),
      lang,
      categories: listCategories(ctx.db, { activeOnly: true, lang }),
      items: listItems(ctx.db, { lang, publicOnly: true, includeUnavailable: settings.show_unavailable_items === 1 }),
      version: String(settings.menu_version),
      server_time: ctx.clock.now(),
    };
  },

  sessionJoin: (a) => {
    const { ctx, body } = a;
    const table = findTable(ctx.db, body.table);
    if (!table) throw new ApiError('NOT_FOUND', 'Table not found');
    if (!safeEqual(table.qr_token, body.qr_token)) {
      throw new ApiError('INVALID_QR', 'This QR code is not valid for this table. Please scan the QR on your table.');
    }
    assertDeviceAllowed(a);
    const session = table.current_session_id ? getSessionRow(ctx.db, table.current_session_id) : undefined;
    const sid = session && session.status === 'open' ? session.id : null;
    const { token, exp } = customerToken(ctx, table.id, sid);
    return { session_token: token, expires_at: exp, table: { id: table.id, label: table.label }, session_id: sid };
  },

  publicOrderCreate: (a) => {
    const { ctx, body } = a;
    const cust = requireCustomer(a);
    assertDeviceAllowed(a);
    const input = body as PublicOrderBody;
    const table = cust.table;

    // retry of the same order from the same phone -> same order (never double)
    if (input.client_order_id) {
      const existing = ctx.db
        .prepare('SELECT * FROM orders WHERE table_id = ? AND client_order_id = ?')
        .get(table.id, input.client_order_id) as OrderRow | undefined;
      if (existing && existing.session_id) {
        const { token, exp } = customerToken(ctx, table.id, existing.session_id);
        return { order: toPublicOrder(toOrders(ctx.db, [existing])[0]), session_id: existing.session_id, session_token: token, expires_at: exp };
      }
    }

    // trial / license over: no new orders (bills and payments keep working)
    assertCanOrder(ctx);

    // rate limit: one order per session every 20 s (spec Section 11)
    const sessionForLimit = cust.session?.id ?? table.current_session_id;
    if (sessionForLimit && ctx.limits.orderIntervalMs > 0) {
      const last = ctx.db
        .prepare(`SELECT MAX(created_at) AS t FROM orders WHERE session_id = ? AND source = 'qr'`)
        .get(sessionForLimit) as { t: number | null };
      if (last.t !== null) {
        const wait = last.t + ctx.limits.orderIntervalMs - ctx.clock.now();
        if (wait > 0) throw new ApiError('RATE_LIMITED', 'Please wait a few seconds before placing another order', { retry_after_ms: wait });
      }
    }

    const lines = priceLines(ctx.db, input.items, { maxTotalQty: LIMITS.maxItemsPerOrder });
    const settings = getSettingsRow(ctx.db);

    let openedSession = false;
    const tx = ctx.db.transaction((): { order: OrderRow; session: SessionRow } => {
      const freshTable = getTableRow(ctx.db, table.id)!;
      let session: SessionRow | undefined = cust.session ?? undefined;
      if (!session) {
        // phone joined while the table was free: use the session opened since, or open one now
        session = freshTable.current_session_id ? getSessionRow(ctx.db, freshTable.current_session_id) : undefined;
        if (!session || session.status === 'closed') {
          session = openSession(ctx, freshTable, null);
          openedSession = true;
        }
      }
      if (session.status !== 'open') throw new ApiError('SESSION_CLOSED', 'The bill for this table is already printed. Please ask the staff.');

      let status: OrderRow['status'] = 'new';
      if (settings.order_approval === 'all') status = 'pending_approval';
      else if (settings.order_approval === 'first' && !sessionHasAcceptedOrder(ctx.db, session.id)) status = 'pending_approval';

      const isAddon = !openedSession && sessionHasBillableOrActive(ctx.db, session.id);
      const day = ensureBusinessDay(ctx, null);
      const order = insertOrder(ctx, {
        sessionId: session.id,
        tableId: table.id,
        businessDayId: day.id,
        source: 'qr',
        type: 'dine_in',
        status,
        isAddon,
        note: input.note?.trim() ?? '',
        createdBy: null,
        deviceId: a.deviceId,
        clientOrderId: input.client_order_id ?? null,
        lines,
      });
      if (status === 'new') queueKots(ctx, order.id);
      return { order, session };
    });
    const { order, session } = tx.immediate();
    ctx.printer.kick();

    if (openedSession) emitSession(ctx, session.id);
    emitOrder(ctx, order.id, 'order.created');
    emitTable(ctx, table.id);

    const { token, exp } = customerToken(ctx, table.id, session.id);
    const full = toOrders(ctx.db, [getOrderRow(ctx.db, order.id)!])[0];
    a.reply.header('Location', `/api/v1/public/orders`);
    return { order: toPublicOrder(full), session_id: session.id, session_token: token, expires_at: exp };
  },

  publicOrders: (a) => {
    const { ctx } = a;
    const cust = requireCustomer(a);
    const sessionId = cust.session?.id ?? null;
    const rows = sessionId ? (ctx.db.prepare('SELECT * FROM orders WHERE session_id = ? ORDER BY created_at').all(sessionId) as OrderRow[]) : [];
    return { session_id: sessionId, table: { id: cust.table.id, label: cust.table.label }, orders: toOrders(ctx.db, rows).map(toPublicOrder) };
  },

  publicBill: (a) => {
    const { ctx } = a;
    const cust = requireCustomer(a);
    const settings = getSettingsRow(ctx.db);
    const sid = cust.session?.id ?? null;
    const bill = sid ? activeBillForSession(ctx.db, sid) : undefined;
    if (bill) {
      const b = toBill(ctx.db, bill);
      return {
        status: b.status === 'paid' ? 'paid' : 'printed',
        bill_no: b.bill_no,
        lines: b.lines,
        breakdown: {
          subtotal: b.subtotal,
          discount_type: b.discount_type,
          discount_value: b.discount_value,
          discount_amount: b.discount_amount,
          net_subtotal: b.net_subtotal,
          service_charge: b.service_charge,
          tax: b.tax,
          tax_included: b.tax_included,
          tax_added: b.tax_added,
          gross_total: b.gross_total,
          rounding: b.rounding,
          total: b.total,
        },
        paid: b.paid,
        balance: b.balance,
        currency: settings.currency,
        orders: b.order_ids.length,
      };
    }
    // still ordering: what the bill would be now (approved orders, no discount)
    const draft = sid ? draftBill(ctx.db, sid, ratesFrom(settings), null) : null;
    const breakdown = draft?.breakdown ?? calculateBill({ subtotal: 0, discount: null, order_type: 'dine_in', settings: ratesFrom(settings) });
    return {
      status: draft && draft.orders.length > 0 ? 'running' : 'empty',
      bill_no: null,
      lines: draft?.lines ?? [],
      breakdown,
      paid: 0,
      balance: breakdown.total,
      currency: settings.currency,
      orders: draft?.orders.length ?? 0,
    };
  },

  publicCallCreate: (a) => {
    const { ctx, body } = a;
    const cust = requireCustomer(a);
    assertDeviceAllowed(a);
    const now = ctx.clock.now();

    // same request already waiting -> return it instead of a duplicate alert
    const open = ctx.db
      .prepare(`SELECT * FROM call_requests WHERE table_id = ? AND type = ? AND status = 'open' LIMIT 1`)
      .get(cust.table.id, body.type) as CallRow | undefined;
    if (open) return { call: toCall(ctx.db, open) };

    if (ctx.limits.callsPerHour > 0) {
      const n = (ctx.db.prepare('SELECT COUNT(*) n FROM call_requests WHERE device_id = ? AND created_at > ?').get(a.deviceId, now - 3600_000) as { n: number }).n;
      if (n >= ctx.limits.callsPerHour) throw new ApiError('RATE_LIMITED', 'Too many calls from this phone. Please wait.', { retry_after_ms: 3600_000 });
    }

    const row: CallRow = {
      id: ulid(now),
      table_id: cust.table.id,
      session_id: cust.session?.id ?? cust.table.current_session_id,
      type: body.type,
      status: 'open',
      created_at: now,
      done_by: null,
      done_at: null,
      device_id: a.deviceId,
    };
    ctx.db
      .prepare('INSERT INTO call_requests (id, table_id, session_id, type, status, created_at, device_id) VALUES (@id, @table_id, @session_id, @type, @status, @created_at, @device_id)')
      .run(row);
    emitCall(ctx, row, 'call.created');
    emitTable(ctx, cust.table.id);
    return { call: toCall(ctx.db, row) };
  },
};
