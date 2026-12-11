import {
  lineTotal,
  lineUnitPrice,
  ulid,
  type Order,
  type OrderItem,
  type OrderLineInput,
  type PublicOrder,
} from '@qrmenu/shared';
import type { Ctx } from '../context.js';
import { bool, type DB } from '../db.js';
import { ApiError } from '../errors.js';
import type { AddonRow, ItemRow, VariantRow } from './menu.js';

export type OrderStatus = Order['status'];

export interface OrderRow {
  id: string;
  session_id: string | null;
  table_id: string | null;
  business_day_id: string;
  day_no: number;
  source: Order['source'];
  type: Order['type'];
  status: OrderStatus;
  is_addon: number;
  note: string;
  created_by: string | null;
  device_id: string | null;
  client_order_id: string | null;
  created_at: number;
  accepted_at: number | null;
  ready_at: number | null;
  served_at: number | null;
  updated_at: number;
  cancel_reason: string | null;
  cancelled_by: string | null;
  accepted_by?: string | null;
  served_by?: string | null;
}

export interface OrderItemRow {
  id: string;
  order_id: string;
  item_id: string;
  name_snapshot: string;
  name_ur_snapshot: string;
  variant_snapshot: string | null;
  unit_price: number;
  addons_json: string;
  qty: number;
  note: string;
  line_total: number;
  cancelled: number;
  cancel_reason: string | null;
  sort: number;
  station: string;
  ready_at: number | null;
  cancelled_by: string | null;
  cancelled_at: number | null;
}

function toOrderItem(r: OrderItemRow): OrderItem {
  return {
    id: r.id,
    item_id: r.item_id,
    name_en: r.name_snapshot,
    name_ur: r.name_ur_snapshot,
    variant: r.variant_snapshot ? (JSON.parse(r.variant_snapshot) as OrderItem['variant']) : null,
    addons: JSON.parse(r.addons_json) as OrderItem['addons'],
    unit_price: r.unit_price,
    qty: r.qty,
    note: r.note,
    line_total: r.line_total,
    cancelled: bool(r.cancelled),
    cancel_reason: r.cancel_reason,
    station: r.station,
    ready_at: r.ready_at,
  };
}

export function getOrderRow(db: DB, id: string): OrderRow | undefined {
  return db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as OrderRow | undefined;
}

/** Convert order rows to API orders, loading items, table labels and staff names in bulk. */
export function toOrders(db: DB, rows: OrderRow[]): Order[] {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const items = new Map<string, OrderItem[]>();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const itemRows = db
      .prepare(`SELECT * FROM order_items WHERE order_id IN (${chunk.map(() => '?').join(',')}) ORDER BY sort`)
      .all(...chunk) as OrderItemRow[];
    for (const ir of itemRows) {
      const list = items.get(ir.order_id) ?? [];
      list.push(toOrderItem(ir));
      items.set(ir.order_id, list);
    }
  }
  const labels = new Map((db.prepare('SELECT id, label FROM tables').all() as { id: string; label: string }[]).map((t) => [t.id, t.label]));
  const names = new Map((db.prepare('SELECT id, name FROM users').all() as { id: string; name: string }[]).map((u) => [u.id, u.name]));
  const customers = new Map<string, string | null>();
  const custStmt = db.prepare(`SELECT customer_name FROM table_sessions WHERE id = ?`);
  const customerOf = (r: OrderRow): string | null => {
    if (r.type === 'dine_in' || !r.session_id) return null;
    if (!customers.has(r.session_id)) customers.set(r.session_id, (custStmt.get(r.session_id) as { customer_name: string } | undefined)?.customer_name || null);
    return customers.get(r.session_id) ?? null;
  };
  return rows.map((r) => {
    const its = items.get(r.id) ?? [];
    return {
      id: r.id,
      session_id: r.session_id,
      table_id: r.table_id,
      table_label: r.table_id ? (labels.get(r.table_id) ?? null) : null,
      business_day_id: r.business_day_id,
      day_no: r.day_no,
      source: r.source,
      type: r.type,
      status: r.status,
      is_addon: bool(r.is_addon),
      note: r.note,
      created_by: r.created_by,
      created_by_name: r.created_by ? (names.get(r.created_by) ?? null) : null,
      device_id: r.device_id,
      created_at: r.created_at,
      accepted_at: r.accepted_at,
      ready_at: r.ready_at,
      served_at: r.served_at,
      updated_at: r.updated_at,
      cancel_reason: r.cancel_reason,
      cancelled_by: r.cancelled_by,
      customer_name: customerOf(r),
      items: its,
      total: its.reduce((s, it) => s + (it.cancelled ? 0 : it.line_total), 0),
    };
  });
}

export function getOrder(db: DB, id: string): Order | undefined {
  const r = getOrderRow(db, id);
  return r ? toOrders(db, [r])[0] : undefined;
}

export function toPublicOrder(o: Order): PublicOrder {
  return {
    id: o.id,
    day_no: o.day_no,
    status: o.status,
    is_addon: o.is_addon,
    note: o.note,
    created_at: o.created_at,
    accepted_at: o.accepted_at,
    ready_at: o.ready_at,
    served_at: o.served_at,
    updated_at: o.updated_at,
    cancel_reason: o.cancel_reason,
    items: o.items,
    total: o.total,
  };
}

export interface PricedLine {
  item: ItemRow;
  variant: VariantRow | null;
  addons: { row: AddonRow; qty: number }[];
  qty: number;
  note: string;
  unit_price: number;
  line_total: number;
}

/**
 * Validate order lines against the database and price them. Prices ALWAYS come from
 * the database, never from the phone (spec Section 11). Out-of-stock items are rejected
 * with ITEM_UNAVAILABLE (spec Section 5).
 */
export function priceLines(db: DB, lines: OrderLineInput[], opts: { maxTotalQty?: number } = {}): PricedLine[] {
  const totalQty = lines.reduce((s, l) => s + l.qty, 0);
  if (opts.maxTotalQty !== undefined && totalQty > opts.maxTotalQty) {
    throw new ApiError('TOO_MANY_ITEMS', `An order can have at most ${opts.maxTotalQty} items`, { max: opts.maxTotalQty, got: totalQty });
  }
  const itemStmt = db.prepare(
    `SELECT i.*, c.active AS category_active FROM items i JOIN categories c ON c.id = i.category_id WHERE i.id = ?`,
  );
  const variantsStmt = db.prepare('SELECT * FROM item_variants WHERE item_id = ?');
  const addonsStmt = db.prepare('SELECT * FROM item_addons WHERE item_id = ?');

  const unavailable: { item_id: string; name: string | null; addon_id?: string }[] = [];
  const priced: PricedLine[] = [];
  for (const [idx, line] of lines.entries()) {
    const item = itemStmt.get(line.item_id) as (ItemRow & { category_active: number }) | undefined;
    if (!item) {
      unavailable.push({ item_id: line.item_id, name: null });
      continue;
    }
    if (!item.available || !item.category_active) {
      unavailable.push({ item_id: item.id, name: item.name_en });
      continue;
    }
    const variants = variantsStmt.all(item.id) as VariantRow[];
    let variant: VariantRow | null = null;
    if (variants.length > 0) {
      if (!line.variant_id) throw new ApiError('VALIDATION_ERROR', `Choose a size for ${item.name_en}`, { line: idx, item_id: item.id, field: 'variant_id' });
      variant = variants.find((v) => v.id === line.variant_id) ?? null;
      if (!variant) throw new ApiError('VALIDATION_ERROR', `Size does not belong to ${item.name_en}`, { line: idx, field: 'variant_id' });
    } else if (line.variant_id) {
      throw new ApiError('VALIDATION_ERROR', `${item.name_en} has no sizes`, { line: idx, field: 'variant_id' });
    }
    const addonRows = addonsStmt.all(item.id) as AddonRow[];
    const addons: PricedLine['addons'] = [];
    const seen = new Set<string>();
    for (const a of line.addons ?? []) {
      const row = addonRows.find((r) => r.id === a.addon_id);
      if (!row) throw new ApiError('VALIDATION_ERROR', `Add-on does not belong to ${item.name_en}`, { line: idx, addon_id: a.addon_id });
      if (seen.has(row.id)) throw new ApiError('VALIDATION_ERROR', 'Add-on listed twice', { line: idx, addon_id: row.id });
      seen.add(row.id);
      if (!row.available) {
        unavailable.push({ item_id: item.id, name: `${item.name_en} + ${row.name_en}`, addon_id: row.id });
        continue;
      }
      if (a.qty > row.max_qty) throw new ApiError('VALIDATION_ERROR', `${row.name_en}: at most ${row.max_qty}`, { line: idx, addon_id: row.id });
      addons.push({ row, qty: a.qty });
    }
    const unit = lineUnitPrice(
      item.base_price,
      variant?.price ?? null,
      addons.map((a) => ({ price: a.row.price, qty: a.qty })),
    );
    priced.push({ item, variant, addons, qty: line.qty, note: line.note?.trim() ?? '', unit_price: unit, line_total: lineTotal(unit, line.qty) });
  }
  if (unavailable.length > 0) {
    throw new ApiError('ITEM_UNAVAILABLE', 'Some items are out of stock', { items: unavailable });
  }
  return priced;
}

export interface InsertOrderParams {
  sessionId: string | null;
  tableId: string | null;
  businessDayId: string;
  source: Order['source'];
  type: Order['type'];
  status: OrderStatus;
  isAddon: boolean;
  note: string;
  createdBy: string | null;
  deviceId: string | null;
  clientOrderId: string | null;
  lines: PricedLine[];
}

/** Insert an order and its lines (with price snapshots). Caller must be inside a transaction. */
export function insertOrder(ctx: Ctx, p: InsertOrderParams): OrderRow {
  const now = ctx.clock.now();
  const dayNo =
    ((ctx.db.prepare('SELECT MAX(day_no) AS n FROM orders WHERE business_day_id = ?').get(p.businessDayId) as { n: number | null }).n ?? 0) + 1;
  const row: OrderRow = {
    id: ulid(now),
    session_id: p.sessionId,
    table_id: p.tableId,
    business_day_id: p.businessDayId,
    day_no: dayNo,
    source: p.source,
    type: p.type,
    status: p.status,
    is_addon: p.isAddon ? 1 : 0,
    note: p.note,
    created_by: p.createdBy,
    device_id: p.deviceId,
    client_order_id: p.clientOrderId,
    created_at: now,
    accepted_at: p.status === 'new' ? now : null,
    ready_at: null,
    served_at: null,
    updated_at: now,
    cancel_reason: null,
    cancelled_by: null,
  };
  ctx.db
    .prepare(
      `INSERT INTO orders (id, session_id, table_id, business_day_id, day_no, source, type, status, is_addon, note, created_by,
        device_id, client_order_id, created_at, accepted_at, ready_at, served_at, updated_at, cancel_reason, cancelled_by)
       VALUES (@id, @session_id, @table_id, @business_day_id, @day_no, @source, @type, @status, @is_addon, @note, @created_by,
        @device_id, @client_order_id, @created_at, @accepted_at, @ready_at, @served_at, @updated_at, @cancel_reason, @cancelled_by)`,
    )
    .run(row);
  const ins = ctx.db.prepare(
    `INSERT INTO order_items (id, order_id, item_id, name_snapshot, name_ur_snapshot, variant_snapshot, unit_price, addons_json, qty, note, line_total, sort, station)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const stationOf = ctx.db.prepare('SELECT station FROM categories WHERE id = ?');
  p.lines.forEach((l, i) => {
    ins.run(
      ulid(now),
      row.id,
      l.item.id,
      l.item.name_en,
      l.item.name_ur,
      l.variant ? JSON.stringify({ id: l.variant.id, name_en: l.variant.name_en, name_ur: l.variant.name_ur, price: l.variant.price }) : null,
      l.unit_price,
      JSON.stringify(l.addons.map((a) => ({ id: a.row.id, name_en: a.row.name_en, name_ur: a.row.name_ur, price: a.row.price, qty: a.qty }))),
      l.qty,
      l.note,
      l.line_total,
      i,
      (stationOf.get(l.item.category_id) as { station: string } | undefined)?.station ?? '',
    );
  });
  return row;
}

export function getOrderItemRow(db: DB, orderId: string, itemId: string): OrderItemRow | undefined {
  return db.prepare('SELECT * FROM order_items WHERE order_id = ? AND id = ?').get(orderId, itemId) as OrderItemRow | undefined;
}

/**
 * Item-level KDS: after a tick the order follows its items. First tick on a "new" order makes it
 * "preparing"; all (not cancelled) items ready makes it "ready"; an un-tick on a ready order takes
 * it back to "preparing". Returns the new status. Caller must be inside a transaction.
 */
export function syncOrderWithItems(ctx: Ctx, order: OrderRow): OrderStatus {
  const st = ctx.db
    .prepare(`SELECT COUNT(*) total, SUM(CASE WHEN ready_at IS NOT NULL THEN 1 ELSE 0 END) ready FROM order_items WHERE order_id = ? AND cancelled = 0`)
    .get(order.id) as { total: number; ready: number | null };
  const ready = st.ready ?? 0;
  const now = ctx.clock.now();
  let next: OrderStatus = order.status;
  if (st.total > 0 && ready === st.total) next = 'ready';
  else if (ready > 0 || order.status === 'ready') next = 'preparing';
  if (next === order.status) {
    ctx.db.prepare('UPDATE orders SET updated_at = ? WHERE id = ?').run(now, order.id);
    return next;
  }
  if (next === 'ready') ctx.db.prepare(`UPDATE orders SET status = 'ready', ready_at = ?, updated_at = ? WHERE id = ?`).run(now, now, order.id);
  else ctx.db.prepare(`UPDATE orders SET status = 'preparing', ready_at = NULL, updated_at = ? WHERE id = ?`).run(now, order.id);
  return next;
}

/** Does this session already have an order that went (or is going) to the kitchen? */
export function sessionHasAcceptedOrder(db: DB, sessionId: string): boolean {
  return !!db.prepare(`SELECT 1 FROM orders WHERE session_id = ? AND status IN ('new','preparing','ready','served') LIMIT 1`).get(sessionId);
}

export function sessionHasBillableOrActive(db: DB, sessionId: string): boolean {
  return !!db
    .prepare(`SELECT 1 FROM orders WHERE session_id = ? AND status IN ('pending_approval','new','preparing','ready','served') LIMIT 1`)
    .get(sessionId);
}

export function sessionActiveOrderCount(db: DB, sessionId: string): number {
  return (db.prepare(`SELECT COUNT(*) n FROM orders WHERE session_id = ? AND status IN ('pending_approval','new','preparing','ready')`).get(sessionId) as { n: number }).n;
}

/** The API shape of one order line (also for a CANCEL KOT of a single item). */
export const toOrderItemDto = toOrderItem;
