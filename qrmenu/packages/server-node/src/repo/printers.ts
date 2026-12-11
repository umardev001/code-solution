/** Printers and the print queue table (spec Sections 6 and 12). */
import { ulid, type PrintJob, type Printer, type SlipDoc } from '@qrmenu/shared';
import type { Ctx } from '../context.js';
import { bool, type DB } from '../db.js';

export interface PrinterRow {
  id: string;
  name: string;
  connection: Printer['connection'];
  address: string;
  paper_width: 58 | 80;
  use_for: Printer['use_for'];
  active: number;
  open_drawer: number;
  created_at: number;
  deleted_at: number | null;
  last_ok_at: number | null;
  last_fail_at: number | null;
  last_error: string | null;
}

export interface PrintJobRow {
  id: string;
  printer_id: string | null;
  kind: PrintJob['kind'];
  title: string;
  payload: string;
  status: PrintJob['status'];
  attempts: number;
  last_error: string | null;
  next_attempt_at: number;
  ref_type: PrintJob['ref_type'];
  ref_id: string | null;
  created_by: string | null;
  created_at: number;
  updated_at: number;
  printed_at: number | null;
}

export function getPrinterRow(db: DB, id: string): PrinterRow | undefined {
  return db.prepare('SELECT * FROM printers WHERE id = ? AND deleted_at IS NULL').get(id) as PrinterRow | undefined;
}

export function listPrinterRows(db: DB): PrinterRow[] {
  return db.prepare('SELECT * FROM printers WHERE deleted_at IS NULL ORDER BY created_at, name').all() as PrinterRow[];
}

export function printerStatus(r: Pick<PrinterRow, 'last_ok_at' | 'last_fail_at'>): Printer['status'] {
  if (r.last_fail_at && (!r.last_ok_at || r.last_fail_at > r.last_ok_at)) return 'offline';
  if (r.last_ok_at) return 'online';
  return 'unknown';
}

export function toPrinter(db: DB, r: PrinterRow): Printer {
  const queued = (db.prepare(`SELECT COUNT(*) n FROM print_jobs WHERE printer_id = ? AND status IN ('queued','printing')`).get(r.id) as { n: number }).n;
  const cats = (db.prepare('SELECT id FROM categories WHERE printer_id = ? ORDER BY sort').all(r.id) as { id: string }[]).map((c) => c.id);
  const status = printerStatus(r);
  return {
    id: r.id,
    name: r.name,
    connection: r.connection,
    address: r.address,
    paper_width: r.paper_width,
    use_for: r.use_for,
    active: bool(r.active),
    open_drawer: bool(r.open_drawer),
    status,
    last_error: status === 'offline' ? r.last_error : null,
    last_ok_at: r.last_ok_at,
    last_fail_at: r.last_fail_at,
    queued,
    category_ids: cats,
  };
}

export function listPrinters(db: DB): Printer[] {
  return listPrinterRows(db).map((r) => toPrinter(db, r));
}

/** Bills, receipts and the day report go here: first active printer used for "bill" or "all". */
export function billPrinter(db: DB): PrinterRow | undefined {
  return db
    .prepare(`SELECT * FROM printers WHERE deleted_at IS NULL AND active = 1 AND use_for IN ('bill','all') ORDER BY created_at, name LIMIT 1`)
    .get() as PrinterRow | undefined;
}

/** Categories without their own printer go to the first active "kitchen" (or "all") printer. */
export function defaultKitchenPrinter(db: DB): PrinterRow | undefined {
  return db
    .prepare(`SELECT * FROM printers WHERE deleted_at IS NULL AND active = 1 AND use_for IN ('kitchen','all') ORDER BY created_at, name LIMIT 1`)
    .get() as PrinterRow | undefined;
}

export function getJobRow(db: DB, id: string): PrintJobRow | undefined {
  return db.prepare('SELECT * FROM print_jobs WHERE id = ?').get(id) as PrintJobRow | undefined;
}

export function toPrintJob(db: DB, r: PrintJobRow, names?: Map<string, string>): PrintJob {
  const printerName = r.printer_id
    ? (names?.get(r.printer_id) ?? (db.prepare('SELECT name FROM printers WHERE id = ?').get(r.printer_id) as { name: string } | undefined)?.name ?? null)
    : null;
  return {
    id: r.id,
    printer_id: r.printer_id,
    printer_name: printerName,
    kind: r.kind,
    title: r.title,
    status: r.status,
    attempts: r.attempts,
    last_error: r.last_error,
    ref_type: r.ref_type,
    ref_id: r.ref_id,
    created_by: r.created_by,
    created_at: r.created_at,
    updated_at: r.updated_at,
    printed_at: r.printed_at,
    slip: JSON.parse(r.payload) as SlipDoc,
  };
}

export interface NewJob {
  printer: PrinterRow;
  slip: SlipDoc;
  refType: PrintJob['ref_type'];
  refId: string | null;
  createdBy: string | null;
}

/** Every print goes through print_jobs first (spec Section 12). Call ctx.printer.kick() after the transaction. */
export function insertJob(ctx: Ctx, j: NewJob): PrintJobRow {
  const now = ctx.clock.now();
  const row: PrintJobRow = {
    id: ulid(now),
    printer_id: j.printer.id,
    kind: j.slip.kind,
    title: j.slip.title,
    payload: JSON.stringify(j.slip),
    status: 'queued',
    attempts: 0,
    last_error: null,
    next_attempt_at: 0,
    ref_type: j.refType,
    ref_id: j.refId,
    created_by: j.createdBy,
    created_at: now,
    updated_at: now,
    printed_at: null,
  };
  ctx.db
    .prepare(
      `INSERT INTO print_jobs (id, printer_id, kind, title, payload, status, attempts, last_error, next_attempt_at, ref_type, ref_id, created_by, created_at, updated_at, printed_at)
       VALUES (@id, @printer_id, @kind, @title, @payload, @status, @attempts, @last_error, @next_attempt_at, @ref_type, @ref_id, @created_by, @created_at, @updated_at, @printed_at)`,
    )
    .run(row);
  return row;
}

/** Server time zone, minutes east of UTC (slips and reports use the PC's local time). */
export function utcOffsetMinutes(at: number): number {
  return -new Date(at).getTimezoneOffset();
}
