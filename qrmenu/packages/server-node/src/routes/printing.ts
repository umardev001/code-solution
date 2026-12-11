/** Phase 2: printers (admin), print queue, reprint, preview, retry. */
import { printerAddressProblem, ulid, type PrintJob } from '@qrmenu/shared';
import type { Ctx } from '../context.js';
import { emitPrinter } from '../emit.js';
import { ApiError, notFound } from '../errors.js';
import { queueBill, queueTest } from '../print/jobs.js';
import { getBillRow, toBill } from '../repo/bills.js';
import { audit } from '../repo/misc.js';
import { getJobRow, getPrinterRow, insertJob, listPrinters, toPrintJob, toPrinter, type PrintJobRow, type PrinterRow } from '../repo/printers.js';
import { bumpMenuVersion } from '../repo/settings.js';
import { requireStaff, type HandlerMap } from './types.js';

function loadPrinter(ctx: Ctx, id: string): PrinterRow {
  const p = getPrinterRow(ctx.db, id);
  if (!p) throw notFound('Printer');
  return p;
}

function loadJob(ctx: Ctx, id: string): PrintJobRow {
  const j = getJobRow(ctx.db, id);
  if (!j) throw notFound('Print job');
  return j;
}

const jobDto = (ctx: Ctx, id: string) => toPrintJob(ctx.db, getJobRow(ctx.db, id)!);

export const printingHandlers: HandlerMap = {
  // ---------------- print queue (cashier) ----------------
  printJobsList: ({ ctx, query }) => {
    const where: string[] = [];
    const args: unknown[] = [];
    if (query.status) {
      const st = String(query.status).split(',');
      where.push(`status IN (${st.map(() => '?').join(',')})`);
      args.push(...st);
    }
    if (query.printer_id) {
      where.push('printer_id = ?');
      args.push(query.printer_id);
    }
    if (query.kind) {
      where.push('kind = ?');
      args.push(query.kind);
    }
    const rows = ctx.db
      .prepare(`SELECT * FROM print_jobs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(...args, query.limit ?? 100) as PrintJobRow[];
    const names = new Map((ctx.db.prepare('SELECT id, name FROM printers').all() as { id: string; name: string }[]).map((p) => [p.id, p.name]));
    return { jobs: rows.map((r) => toPrintJob(ctx.db, r, names)), printers: listPrinters(ctx.db) };
  },

  printJobReprint: (a) => {
    const { ctx, params } = a;
    const staff = requireStaff(a);
    const job = loadJob(ctx, params.id);
    const printer = job.printer_id ? getPrinterRow(ctx.db, job.printer_id) : undefined;
    if (!printer || !printer.active) throw new ApiError('CONFLICT', 'The printer of this job was removed or turned off');
    const newId = ctx.db.transaction(() => {
      // a bill reprint always says COPY and counts as a reprint
      if (job.kind === 'bill' && job.ref_type === 'bill' && job.ref_id) {
        const bill = getBillRow(ctx.db, job.ref_id);
        if (bill) {
          ctx.db.prepare('UPDATE bills SET printed_count = printed_count + 1 WHERE id = ?').run(bill.id);
          audit(ctx, staff.id, 'bill.reprint', 'bill', bill.id, { bill_no: bill.bill_no, printed_count: bill.printed_count + 1 });
          const j = queueBill(ctx, toBill(ctx.db, getBillRow(ctx.db, bill.id)!), { copy: true, userId: staff.id });
          if (j) return j.id;
        }
      }
      const slip = JSON.parse(job.payload) as PrintJob['slip'];
      const row = insertJob(ctx, { printer, slip: { ...slip, title: slip.title.endsWith('(reprint)') ? slip.title : `${slip.title} (reprint)` }, refType: job.ref_type, refId: job.ref_id, createdBy: staff.id });
      audit(ctx, staff.id, 'print.reprint', 'print_job', job.id, { kind: job.kind, title: job.title, new_job: row.id });
      return row.id;
    })();
    ctx.printer.kick();
    emitPrinter(ctx, printer.id);
    return { job: jobDto(ctx, newId) };
  },

  printJobCancel: (a) => {
    const { ctx, params } = a;
    const staff = requireStaff(a);
    const job = loadJob(ctx, params.id);
    if (job.status === 'done') throw new ApiError('CONFLICT', 'This slip is already printed');
    if (job.status === 'printing') throw new ApiError('CONFLICT', 'This slip is printing right now');
    if (job.status !== 'cancelled') {
      ctx.db.prepare(`UPDATE print_jobs SET status = 'cancelled', updated_at = ? WHERE id = ?`).run(ctx.clock.now(), job.id);
      audit(ctx, staff.id, 'print.cancel', 'print_job', job.id, { kind: job.kind, title: job.title });
      if (job.printer_id) emitPrinter(ctx, job.printer_id);
    }
    return { job: jobDto(ctx, job.id) };
  },

  printJobPreview: async ({ ctx, params, reply }) => {
    const job = loadJob(ctx, params.id);
    const png = await ctx.printer.preview(JSON.parse(job.payload) as PrintJob['slip']);
    reply.type('image/png').header('cache-control', 'no-store');
    return png;
  },

  printerRetry: ({ ctx, params }) => {
    const p = loadPrinter(ctx, params.id);
    const retried = ctx.printer.retryPrinter(p.id);
    return { printer: toPrinter(ctx.db, p), retried };
  },

  // ---------------- printers (owner) ----------------
  adminPrintersList: ({ ctx }) => ({ printers: listPrinters(ctx.db) }),

  adminPrinterCreate: (a) => {
    const { ctx, body } = a;
    const staff = requireStaff(a);
    const now = ctx.clock.now();
    const id = ulid(now);
    ctx.db
      .prepare(
        `INSERT INTO printers (id, name, connection, address, paper_width, use_for, active, open_drawer, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, body.name, body.connection, body.address.trim(), body.paper_width ?? 80, body.use_for ?? 'kitchen', body.active === false ? 0 : 1, body.open_drawer ? 1 : 0, now);
    audit(ctx, staff.id, 'printer.create', 'printer', id, { name: body.name, connection: body.connection, address: body.address });
    return { printer: toPrinter(ctx.db, getPrinterRow(ctx.db, id)!) };
  },

  adminPrinterUpdate: (a) => {
    const { ctx, params, body } = a;
    const staff = requireStaff(a);
    const p = loadPrinter(ctx, params.id);
    const merged = { ...p, ...body } as PrinterRow & { active: number | boolean; open_drawer: number | boolean };
    const problem = printerAddressProblem(merged.connection, merged.address);
    if (problem) throw new ApiError('VALIDATION_ERROR', problem, { field: 'address' });
    const sets: string[] = [];
    const vals: unknown[] = [];
    for (const k of ['name', 'connection', 'address', 'paper_width', 'use_for', 'active', 'open_drawer'] as const) {
      if (body[k] === undefined) continue;
      sets.push(`${k} = ?`);
      vals.push(typeof body[k] === 'boolean' ? (body[k] ? 1 : 0) : k === 'address' ? String(body[k]).trim() : body[k]);
    }
    if (body.connection !== undefined || body.address !== undefined) sets.push('last_ok_at = NULL', 'last_fail_at = NULL', 'last_error = NULL');
    if (sets.length) {
      ctx.db.prepare(`UPDATE printers SET ${sets.join(', ')} WHERE id = ?`).run(...vals, p.id);
      audit(ctx, staff.id, 'printer.update', 'printer', p.id, body);
    }
    if (body.active === true) ctx.printer.kick();
    emitPrinter(ctx, p.id);
    return { printer: toPrinter(ctx.db, getPrinterRow(ctx.db, p.id)!) };
  },

  adminPrinterDelete: (a) => {
    const { ctx, params } = a;
    const staff = requireStaff(a);
    const p = loadPrinter(ctx, params.id);
    const now = ctx.clock.now();
    ctx.db.transaction(() => {
      ctx.db.prepare('UPDATE printers SET deleted_at = ?, active = 0 WHERE id = ?').run(now, p.id);
      const cats = ctx.db.prepare('UPDATE categories SET printer_id = NULL, updated_at = ? WHERE printer_id = ?').run(now, p.id);
      if (cats.changes > 0) bumpMenuVersion(ctx.db);
      ctx.db.prepare(`UPDATE print_jobs SET status = 'failed', last_error = 'Printer deleted', updated_at = ? WHERE printer_id = ? AND status = 'queued'`).run(now, p.id);
      audit(ctx, staff.id, 'printer.delete', 'printer', p.id, { name: p.name });
    })();
    return { ok: true as const };
  },

  adminPrinterTest: async (a) => {
    const { ctx, params } = a;
    const staff = requireStaff(a);
    const p = loadPrinter(ctx, params.id);
    if (!p.active) throw new ApiError('CONFLICT', 'This printer is turned off. Turn it on first.');
    const job = queueTest(ctx, p, staff.id);
    await ctx.printer.attemptNow(job.id, 6000);
    return { job: jobDto(ctx, job.id) };
  },
};
