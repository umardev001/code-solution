/** Helpers that load fresh data and push WebSocket events after a transaction commits. */
import type { HostStatus } from '@qrmenu/shared';
import type { Ctx } from './context.js';
import { getOrder, toPublicOrder } from './repo/orders.js';
import { getTable, getSessionRow, toSession } from './repo/tables.js';
import { getCallRow, toCall, type CallRow } from './repo/misc.js';
import { getPrinterRow, toPrinter } from './repo/printers.js';
import { getBill } from './repo/bills.js';

export function emitOrder(ctx: Ctx, orderId: string, type: 'order.created' | 'order.updated' | 'order.cancelled'): void {
  const order = getOrder(ctx.db, orderId);
  if (!order) return;
  ctx.hub.emit(type, order, { sessionId: order.session_id, customerData: toPublicOrder(order) });
}

export function emitTable(ctx: Ctx, tableId: string | null | undefined): void {
  if (!tableId) return;
  const table = getTable(ctx.db, tableId);
  if (table) ctx.hub.emit('table.updated', table);
}

export function emitSession(ctx: Ctx, sessionId: string | null | undefined): void {
  if (!sessionId) return;
  const s = getSessionRow(ctx.db, sessionId);
  if (s) ctx.hub.emit('session.updated', toSession(s), { sessionId: s.id });
}

export function emitCall(ctx: Ctx, call: CallRow | string, type: 'call.created' | 'call.updated'): void {
  const row = typeof call === 'string' ? getCallRow(ctx.db, call) : call;
  if (!row) return;
  ctx.hub.emit(type, toCall(ctx.db, row));
}

export function emitMenu(ctx: Ctx, reason: 'availability' | 'menu' | 'settings', extra: { item_id?: string; available?: boolean } = {}): void {
  const v = (ctx.db.prepare('SELECT menu_version FROM settings WHERE id = 1').get() as { menu_version: number }).menu_version;
  ctx.hub.emit('menu.updated', { reason, version: String(v), ...extra });
}

export function emitPrinter(ctx: Ctx, printerId: string): void {
  const row = getPrinterRow(ctx.db, printerId);
  if (row) ctx.hub.emit('printer.status', toPrinter(ctx.db, row));
}

/** Android host: battery / IP of the server phone (spec Section 8). Only real changes are sent. */
export function emitHostStatus(ctx: Ctx, status: HostStatus): void {
  const old = ctx.hostStatus;
  ctx.hostStatus = status;
  const same = (a: HostStatus, b: HostStatus) => JSON.stringify({ ...a, updated_at: 0 }) === JSON.stringify({ ...b, updated_at: 0 });
  if (old && same(old, status)) return;
  ctx.hub.emit('host.status', status);
}

export function emitBill(ctx: Ctx, billId: string): void {
  const bill = getBill(ctx.db, billId);
  if (bill) ctx.hub.emit('bill.updated', bill);
}
