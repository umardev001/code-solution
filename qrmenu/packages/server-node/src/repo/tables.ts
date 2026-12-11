import { menuUrl, shortCode, ulid, type AdminTable, type CustomerInfo, type Session, type SessionSummary, type Table } from '@qrmenu/shared';
import { ApiError } from '../errors.js';
import type { Ctx } from '../context.js';
import type { DB } from '../db.js';

export interface TableRow {
  id: string;
  label: string;
  area: string;
  seats: number;
  qr_token: string;
  status: 'free' | 'occupied' | 'bill_printed';
  current_session_id: string | null;
  sort: number;
  created_at: number;
  deleted_at: number | null;
}

export interface SessionRow {
  id: string;
  /** null for a takeaway / delivery ticket */
  table_id: string | null;
  opened_at: number;
  closed_at: number | null;
  status: 'open' | 'bill_printed' | 'closed';
  session_code: string;
  guests: number | null;
  waiter_id: string | null;
  closed_by: string | null;
  kind: Session['kind'];
  customer_name: string;
  customer_phone: string;
  customer_address: string;
  merged_into: string | null;
}

export function toSession(r: SessionRow): Session {
  return {
    id: r.id,
    table_id: r.table_id,
    opened_at: r.opened_at,
    closed_at: r.closed_at,
    status: r.status,
    session_code: r.session_code,
    guests: r.guests,
    waiter_id: r.waiter_id,
    kind: r.kind,
    customer_name: r.customer_name,
    customer_phone: r.customer_phone,
    customer_address: r.customer_address,
    merged_into: r.merged_into,
  };
}

export function getTableRow(db: DB, id: string): TableRow | undefined {
  return db.prepare('SELECT * FROM tables WHERE id = ? AND deleted_at IS NULL').get(id) as TableRow | undefined;
}

/** Find a table by id or by its label (as printed in /t/<label>). */
export function findTable(db: DB, idOrLabel: string): TableRow | undefined {
  return (
    getTableRow(db, idOrLabel) ??
    (db.prepare('SELECT * FROM tables WHERE label = ? COLLATE NOCASE AND deleted_at IS NULL').get(idOrLabel) as TableRow | undefined)
  );
}

export function getSessionRow(db: DB, id: string): SessionRow | undefined {
  return db.prepare('SELECT * FROM table_sessions WHERE id = ?').get(id) as SessionRow | undefined;
}

interface Counts {
  open_calls: Map<string, number>;
  pending: Map<string, number>;
  active: Map<string, number>;
}

function loadCounts(db: DB, tableId?: string): Counts {
  const filter = tableId ? 'AND table_id = ?' : '';
  const args = tableId ? [tableId] : [];
  const toMap = (rows: { table_id: string; n: number }[]) => new Map(rows.map((r) => [r.table_id, r.n]));
  return {
    open_calls: toMap(db.prepare(`SELECT table_id, COUNT(*) n FROM call_requests WHERE status = 'open' ${filter} GROUP BY table_id`).all(...args) as { table_id: string; n: number }[]),
    pending: toMap(
      db
        .prepare(
          `SELECT o.table_id, COUNT(*) n FROM orders o JOIN tables t ON t.id = o.table_id AND t.current_session_id = o.session_id
           WHERE o.status = 'pending_approval' ${tableId ? 'AND o.table_id = ?' : ''} GROUP BY o.table_id`,
        )
        .all(...args) as { table_id: string; n: number }[],
    ),
    active: toMap(
      db
        .prepare(
          `SELECT o.table_id, COUNT(*) n FROM orders o JOIN tables t ON t.id = o.table_id AND t.current_session_id = o.session_id
           WHERE o.status IN ('pending_approval','new','preparing','ready') ${tableId ? 'AND o.table_id = ?' : ''} GROUP BY o.table_id`,
        )
        .all(...args) as { table_id: string; n: number }[],
    ),
  };
}

function toTable(db: DB, r: TableRow, counts: Counts): Table {
  const session = r.current_session_id ? getSessionRow(db, r.current_session_id) : undefined;
  const openCalls = counts.open_calls.get(r.id) ?? 0;
  const pending = counts.pending.get(r.id) ?? 0;
  return {
    id: r.id,
    label: r.label,
    area: r.area,
    seats: r.seats,
    sort: r.sort,
    status: r.status,
    attention: openCalls > 0 || pending > 0,
    current_session_id: r.current_session_id,
    session: session ? toSession(session) : null,
    open_calls: openCalls,
    pending_approval: pending,
    active_orders: counts.active.get(r.id) ?? 0,
  };
}

/** Natural sort: "2" before "10". */
const naturalCompare = (a: TableRow, b: TableRow) => a.sort - b.sort || a.label.localeCompare(b.label, undefined, { numeric: true });

export function listTables(db: DB): Table[] {
  const rows = (db.prepare('SELECT * FROM tables WHERE deleted_at IS NULL').all() as TableRow[]).sort(naturalCompare);
  const counts = loadCounts(db);
  return rows.map((r) => toTable(db, r, counts));
}

export function getTable(db: DB, id: string): Table | undefined {
  const r = getTableRow(db, id);
  return r ? toTable(db, r, loadCounts(db, id)) : undefined;
}

export function toAdminTable(db: DB, r: TableRow, serverUrl: string): AdminTable {
  return { ...toTable(db, r, loadCounts(db, r.id)), qr_token: r.qr_token, menu_url: menuUrl(serverUrl, r.label, r.qr_token) };
}

export function listAdminTables(db: DB, serverUrl: string): AdminTable[] {
  const rows = (db.prepare('SELECT * FROM tables WHERE deleted_at IS NULL').all() as TableRow[]).sort(naturalCompare);
  const counts = loadCounts(db);
  return rows.map((r) => ({ ...toTable(db, r, counts), qr_token: r.qr_token, menu_url: menuUrl(serverUrl, r.label, r.qr_token) }));
}

/**
 * Open a new session: on a table (first order), or a takeaway / delivery ticket with no table.
 * Caller must be inside a transaction.
 */
export function openSession(
  ctx: Ctx,
  table: TableRow | null,
  waiterId: string | null,
  ticket: { kind: 'takeaway' | 'delivery'; customer?: CustomerInfo } | null = null,
): SessionRow {
  const now = ctx.clock.now();
  const row: SessionRow = {
    id: ulid(now),
    table_id: table?.id ?? null,
    opened_at: now,
    closed_at: null,
    status: 'open',
    session_code: shortCode(4),
    guests: null,
    waiter_id: waiterId,
    closed_by: null,
    kind: ticket?.kind ?? 'dine_in',
    customer_name: ticket?.customer?.name?.trim() ?? '',
    customer_phone: ticket?.customer?.phone?.trim() ?? '',
    customer_address: ticket?.customer?.address?.trim() ?? '',
    merged_into: null,
  };
  ctx.db
    .prepare(
      `INSERT INTO table_sessions (id, table_id, opened_at, status, session_code, guests, waiter_id, kind, customer_name, customer_phone, customer_address)
       VALUES (@id, @table_id, @opened_at, @status, @session_code, @guests, @waiter_id, @kind, @customer_name, @customer_phone, @customer_address)`,
    )
    .run(row);
  if (table) ctx.db.prepare(`UPDATE tables SET status = 'occupied', current_session_id = ? WHERE id = ?`).run(row.id, table.id);
  return row;
}

/** Close a session and free its table. Caller must be inside a transaction. */
export function closeSessionRow(ctx: Ctx, session: SessionRow, userId: string | null): SessionRow {
  const now = ctx.clock.now();
  ctx.db.prepare(`UPDATE table_sessions SET status = 'closed', closed_at = ?, closed_by = ? WHERE id = ?`).run(now, userId, session.id);
  if (session.table_id) {
    ctx.db.prepare(`UPDATE tables SET status = 'free', current_session_id = NULL WHERE id = ? AND current_session_id = ?`).run(session.table_id, session.id);
    // calls of a finished session are no longer relevant
    ctx.db.prepare(`UPDATE call_requests SET status = 'expired', done_at = ? WHERE table_id = ? AND status = 'open'`).run(now, session.table_id);
  }
  return getSessionRow(ctx.db, session.id)!;
}

/** True if a session on this table was closed at/after `since` (an old join token is then stale). */
export function sessionClosedSince(db: DB, tableId: string, since: number): boolean {
  return !!db.prepare('SELECT 1 FROM table_sessions WHERE table_id = ? AND closed_at IS NOT NULL AND closed_at >= ? LIMIT 1').get(tableId, since);
}

// ---------------------------------------------------------------- transfer / merge (Phase 5)
function liveSession(ctx: Ctx, table: TableRow): SessionRow | undefined {
  const s = table.current_session_id ? getSessionRow(ctx.db, table.current_session_id) : undefined;
  return s && s.status !== 'closed' ? s : undefined;
}

/**
 * Move a table's open session (orders, bill, open calls) to a free table. The session id stays
 * the same, so customer phones keep working and follow it. Caller must be inside a transaction.
 */
export function transferSession(ctx: Ctx, from: TableRow, to: TableRow): { session: SessionRow; moved: number } {
  if (from.id === to.id) throw new ApiError('VALIDATION_ERROR', 'Choose another table', { field: 'to_table_id' });
  const s = liveSession(ctx, from);
  if (!s) throw new ApiError('CONFLICT', `Table ${from.label} has no running session to move`);
  if (liveSession(ctx, to)) throw new ApiError('TABLE_OCCUPIED', `Table ${to.label} is occupied. Use "merge" to join the two tables.`);
  ctx.db.prepare('UPDATE table_sessions SET table_id = ? WHERE id = ?').run(to.id, s.id);
  const moved = ctx.db.prepare('UPDATE orders SET table_id = ?, updated_at = ? WHERE session_id = ?').run(to.id, ctx.clock.now(), s.id).changes;
  ctx.db.prepare('UPDATE bills SET table_id = ? WHERE session_id = ?').run(to.id, s.id);
  ctx.db.prepare(`UPDATE call_requests SET table_id = ? WHERE table_id = ? AND status = 'open'`).run(to.id, from.id);
  ctx.db.prepare(`UPDATE tables SET status = ?, current_session_id = ? WHERE id = ?`).run(from.status === 'free' ? 'occupied' : from.status, s.id, to.id);
  ctx.db.prepare(`UPDATE tables SET status = 'free', current_session_id = NULL WHERE id = ?`).run(from.id);
  return { session: getSessionRow(ctx.db, s.id)!, moved };
}

/**
 * Merge table `from` into table `into`: its orders and open calls join the other session, which
 * gets one bill for everything. Not once a bill was made on either (void it first). Caller must
 * be inside a transaction.
 */
export function mergeSessions(ctx: Ctx, from: TableRow, into: TableRow, userId: string): { source: SessionRow; target: SessionRow; moved: number } {
  if (from.id === into.id) throw new ApiError('VALIDATION_ERROR', 'Choose another table', { field: 'into_table_id' });
  const src = liveSession(ctx, from);
  if (!src) throw new ApiError('CONFLICT', `Table ${from.label} has no running session to merge`);
  const dst = liveSession(ctx, into);
  if (!dst) throw new ApiError('CONFLICT', `Table ${into.label} is free. Use "transfer" to move to a free table.`);
  const billed = ctx.db.prepare(`SELECT bill_no FROM bills WHERE session_id IN (?, ?) AND status <> 'void' LIMIT 1`).get(src.id, dst.id) as { bill_no: number } | undefined;
  if (billed) throw new ApiError('BILL_EXISTS', `Bill #${billed.bill_no} is already made. A Manager can void it, then merge.`, { bill_no: billed.bill_no });
  const now = ctx.clock.now();
  const moved = ctx.db.prepare('UPDATE orders SET session_id = ?, table_id = ?, updated_at = ? WHERE session_id = ?').run(dst.id, into.id, now, src.id).changes;
  ctx.db.prepare(`UPDATE call_requests SET table_id = ?, session_id = ? WHERE table_id = ? AND status = 'open'`).run(into.id, dst.id, from.id);
  ctx.db.prepare(`UPDATE table_sessions SET status = 'closed', closed_at = ?, closed_by = ?, merged_into = ? WHERE id = ?`).run(now, userId, dst.id, src.id);
  // a void bill of the old session follows it, so the bill history of the table stays complete
  ctx.db.prepare('UPDATE bills SET session_id = ?, table_id = ? WHERE session_id = ?').run(dst.id, into.id, src.id);
  ctx.db.prepare(`UPDATE tables SET status = 'free', current_session_id = NULL WHERE id = ?`).run(from.id);
  if (dst.status === 'open') ctx.db.prepare(`UPDATE tables SET status = 'occupied' WHERE id = ?`).run(into.id);
  return { source: getSessionRow(ctx.db, src.id)!, target: getSessionRow(ctx.db, dst.id)!, moved };
}

// ---------------------------------------------------------------- takeaway / delivery tickets (Phase 5)
export function listSessionSummaries(db: DB, opts: { kinds: Session['kind'][]; since: number | null }): SessionSummary[] {
  const where = [`kind IN (${opts.kinds.map(() => '?').join(',')})`];
  const args: unknown[] = [...opts.kinds];
  if (opts.since === null) where.push(`status <> 'closed'`);
  else {
    where.push(`(status <> 'closed' OR closed_at >= ?)`);
    args.push(opts.since);
  }
  const rows = db.prepare(`SELECT * FROM table_sessions WHERE ${where.join(' AND ')} ORDER BY opened_at`).all(...args) as SessionRow[];
  const labels = new Map((db.prepare('SELECT id, label FROM tables').all() as { id: string; label: string }[]).map((t) => [t.id, t.label]));
  const orderStats = db.prepare(
    `SELECT MIN(CASE WHEN status NOT IN ('rejected') THEN day_no END) ticket,
            SUM(CASE WHEN status IN ('pending_approval','new','preparing','ready','served') THEN 1 ELSE 0 END) orders,
            SUM(CASE WHEN status IN ('pending_approval','new','preparing') THEN 1 ELSE 0 END) active,
            SUM(CASE WHEN status = 'ready' THEN 1 ELSE 0 END) ready
       FROM orders WHERE session_id = ?`,
  );
  const amountStmt = db.prepare(
    `SELECT COALESCE(SUM(oi.line_total), 0) amount FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.session_id = ? AND oi.cancelled = 0 AND o.status IN ('pending_approval','new','preparing','ready','served')`,
  );
  const billStmt = db.prepare(`SELECT id, bill_no, total, status FROM bills WHERE session_id = ? AND status <> 'void' ORDER BY created_at DESC LIMIT 1`);
  const paidStmt = db.prepare('SELECT COALESCE(SUM(amount), 0) paid FROM payments WHERE bill_id = ?');
  return rows.map((r) => {
    const st = orderStats.get(r.id) as { ticket: number | null; orders: number | null; active: number | null; ready: number | null };
    const b = billStmt.get(r.id) as { id: string; bill_no: number; total: number; status: 'open' | 'paid' | 'void' } | undefined;
    const paid = b ? (paidStmt.get(b.id) as { paid: number }).paid : 0;
    return {
      ...toSession(r),
      table_label: r.table_id ? (labels.get(r.table_id) ?? null) : null,
      ticket_no: st.ticket,
      orders: st.orders ?? 0,
      active_orders: st.active ?? 0,
      ready_orders: st.ready ?? 0,
      amount: (amountStmt.get(r.id) as { amount: number }).amount,
      bill: b ? { id: b.id, bill_no: b.bill_no, total: b.total, status: b.status, paid, balance: Math.max(0, b.total - paid) } : null,
    };
  });
}
