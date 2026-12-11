import { menuUrl, shortCode, ulid, type AdminTable, type Session, type Table } from '@qrmenu/shared';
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
  table_id: string;
  opened_at: number;
  closed_at: number | null;
  status: 'open' | 'bill_printed' | 'closed';
  session_code: string;
  guests: number | null;
  waiter_id: string | null;
  closed_by: string | null;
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

/** Open a new session on a table (first order). Caller must be inside a transaction. */
export function openSession(ctx: Ctx, table: TableRow, waiterId: string | null): SessionRow {
  const now = ctx.clock.now();
  const row: SessionRow = {
    id: ulid(now),
    table_id: table.id,
    opened_at: now,
    closed_at: null,
    status: 'open',
    session_code: shortCode(4),
    guests: null,
    waiter_id: waiterId,
    closed_by: null,
  };
  ctx.db
    .prepare(
      `INSERT INTO table_sessions (id, table_id, opened_at, status, session_code, guests, waiter_id)
       VALUES (@id, @table_id, @opened_at, @status, @session_code, @guests, @waiter_id)`,
    )
    .run(row);
  ctx.db.prepare(`UPDATE tables SET status = 'occupied', current_session_id = ? WHERE id = ?`).run(row.id, table.id);
  return row;
}

/** Close a session and free its table. Caller must be inside a transaction. */
export function closeSessionRow(ctx: Ctx, session: SessionRow, userId: string | null): SessionRow {
  const now = ctx.clock.now();
  ctx.db.prepare(`UPDATE table_sessions SET status = 'closed', closed_at = ?, closed_by = ? WHERE id = ?`).run(now, userId, session.id);
  ctx.db.prepare(`UPDATE tables SET status = 'free', current_session_id = NULL WHERE id = ? AND current_session_id = ?`).run(session.table_id, session.id);
  // calls of a finished session are no longer relevant
  ctx.db.prepare(`UPDATE call_requests SET status = 'expired', done_at = ? WHERE table_id = ? AND status = 'open'`).run(now, session.table_id);
  return getSessionRow(ctx.db, session.id)!;
}

/** True if a session on this table was closed at/after `since` (an old join token is then stale). */
export function sessionClosedSince(db: DB, tableId: string, since: number): boolean {
  return !!db.prepare('SELECT 1 FROM table_sessions WHERE table_id = ? AND closed_at IS NOT NULL AND closed_at >= ? LIMIT 1').get(tableId, since);
}
