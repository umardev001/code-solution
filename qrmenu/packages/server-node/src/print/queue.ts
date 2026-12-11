/**
 * Print queue worker (spec Section 12): jobs wait in print_jobs; each printer prints its
 * jobs in order. If a printer is off or out of paper the job stays queued, the cashier
 * gets a printer.status alert, and the job prints by itself when the printer is back.
 */
import { logError } from '../errorlog.js';
import { join } from 'node:path';
import type { SlipDoc } from '@qrmenu/shared';
import type { Ctx } from '../context.js';
import { emitPrinter } from '../emit.js';
import { getJobRow, getPrinterRow, listPrinterRows, printerStatus, type PrintJobRow, type PrinterRow } from '../repo/printers.js';
import { getSettingsRow } from '../repo/settings.js';
import { encodeJob } from './escpos.js';
import { bitmapToPng, ensureFonts, renderSlip } from './render.js';
import { PrintError, sendToPrinter, type SendOptions } from './transport.js';

export const DEFAULT_PRINT_RETRY_MS = 3000;
const MAX_RETRY_MS = 30_000;

export class PrintQueue {
  /** first retry delay; doubles per failed attempt up to 30 s */
  retryBaseMs = DEFAULT_PRINT_RETRY_MS;
  sendOptions: SendOptions = {};
  private running = false;
  private again = false;
  private stopped = false;
  private timer: NodeJS.Timeout | null = null;
  private idle: Promise<void> = Promise.resolve();
  private readonly bytes = new Map<string, Buffer>();

  constructor(private readonly ctx: Ctx) {}

  start(): void {
    // a job that was printing when the server stopped is tried again
    this.ctx.db.prepare(`UPDATE print_jobs SET status = 'queued' WHERE status = 'printing'`).run();
    this.timer = setInterval(() => this.kick(), 1000);
    this.timer.unref();
    void ensureFonts().catch(() => undefined);
    this.kick();
  }

  stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    return this.idle;
  }

  /** Start again after stop() (used by a restore, which swaps the database underneath). */
  resume(): void {
    this.stopped = false;
    this.start();
  }

  /** Wake the worker (call after queuing jobs). */
  kick(): void {
    if (this.stopped) return;
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    this.idle = (async () => {
      try {
        do {
          this.again = false;
          await this.processAll();
        } while (this.again && !this.stopped);
      } catch (e) {
        if (this.ctx.config.logger) console.error('[print]', e);
        logError(this.ctx, 'print', e);
      } finally {
        this.running = false;
      }
    })();
  }

  /** Forget cached bytes (test reset). */
  clear(): void {
    this.bytes.clear();
  }

  /** Retry every waiting job of a printer now. */
  retryPrinter(printerId: string): number {
    const r = this.ctx.db.prepare(`UPDATE print_jobs SET next_attempt_at = 0 WHERE printer_id = ? AND status = 'queued'`).run(printerId);
    this.kick();
    return r.changes;
  }

  /** Try a job now and wait until that attempt is over (or timeout). */
  async attemptNow(jobId: string, timeoutMs = 6000): Promise<void> {
    const before = getJobRow(this.ctx.db, jobId);
    if (!before) return;
    this.ctx.db.prepare(`UPDATE print_jobs SET next_attempt_at = 0 WHERE printer_id = ? AND status = 'queued'`).run(before.printer_id);
    this.kick();
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const j = getJobRow(this.ctx.db, jobId);
      if (!j || (j.status !== 'queued' && j.status !== 'printing') || j.attempts > before.attempts) return;
      await new Promise((r) => setTimeout(r, 40));
    }
  }

  private logoPath(): string | null {
    const s = getSettingsRow(this.ctx.db);
    return s.logo_path ? join(this.ctx.uploadsDir, s.logo_path) : null;
  }

  /** The exact bytes sent to the printer. */
  async encode(slip: SlipDoc): Promise<Buffer> {
    const bmp = await renderSlip(slip, { logoPath: this.logoPath() });
    return encodeJob(bmp, { cut: slip.cut, drawer: slip.drawer });
  }

  /** Black/white PNG of a slip (admin preview). */
  async preview(slip: SlipDoc): Promise<Buffer> {
    return bitmapToPng(await renderSlip(slip, { logoPath: this.logoPath() }));
  }

  private async processAll(): Promise<void> {
    const printers = listPrinterRows(this.ctx.db);
    // jobs of deleted / inactive printers never print
    this.ctx.db
      .prepare(
        `UPDATE print_jobs SET status = 'failed', last_error = 'Printer removed or turned off', updated_at = ?
         WHERE status = 'queued' AND (printer_id IS NULL OR printer_id NOT IN (SELECT id FROM printers WHERE deleted_at IS NULL AND active = 1))`,
      )
      .run(this.ctx.clock.now());
    await Promise.all(printers.filter((p) => p.active).map((p) => this.processPrinter(p.id)));
  }

  private async processPrinter(printerId: string): Promise<void> {
    for (;;) {
      if (this.stopped) return;
      const job = this.ctx.db
        .prepare(`SELECT * FROM print_jobs WHERE printer_id = ? AND status = 'queued' ORDER BY created_at, id LIMIT 1`)
        .get(printerId) as PrintJobRow | undefined;
      if (!job) return;
      // keep the order: a waiting job blocks the ones behind it
      if (job.next_attempt_at > this.ctx.clock.now()) return;
      const printer = getPrinterRow(this.ctx.db, printerId);
      if (!printer || !printer.active) return;
      const ok = await this.printOne(printer, job);
      if (!ok) return;
    }
  }

  private async printOne(printer: PrinterRow, job: PrintJobRow): Promise<boolean> {
    const db = this.ctx.db;
    const claimed = db.prepare(`UPDATE print_jobs SET status = 'printing', updated_at = ? WHERE id = ? AND status = 'queued'`).run(this.ctx.clock.now(), job.id);
    if (claimed.changes === 0) return true;
    const wasStatus = printerStatus(printer);
    try {
      let data = this.bytes.get(job.id);
      if (!data) {
        data = await this.encode(JSON.parse(job.payload) as SlipDoc);
        this.bytes.set(job.id, data);
      }
      await sendToPrinter(printer, data, this.sendOptions);
      const now = this.ctx.clock.now();
      db.prepare(`UPDATE print_jobs SET status = 'done', attempts = attempts + 1, last_error = NULL, printed_at = ?, updated_at = ? WHERE id = ? AND status = 'printing'`).run(now, now, job.id);
      db.prepare('UPDATE printers SET last_ok_at = ?, last_error = NULL WHERE id = ?').run(Math.max(now, (printer.last_fail_at ?? 0) + 1), printer.id);
      this.bytes.delete(job.id);
      emitPrinter(this.ctx, printer.id);
      return true;
    } catch (e) {
      const now = this.ctx.clock.now();
      const msg = e instanceof Error ? e.message : String(e);
      const permanent = e instanceof PrintError && e.permanent;
      const attempts = job.attempts + 1;
      if (permanent) {
        db.prepare(`UPDATE print_jobs SET status = 'failed', attempts = ?, last_error = ?, updated_at = ? WHERE id = ? AND status = 'printing'`).run(attempts, msg, now, job.id);
        logError(this.ctx, `print: ${printer.name}`, `${job.kind} slip failed: ${msg}`, 'warn');
        this.bytes.delete(job.id);
      } else {
        const delay = Math.min(this.retryBaseMs * 2 ** Math.min(attempts - 1, 10), Math.max(MAX_RETRY_MS, this.retryBaseMs));
        db.prepare(`UPDATE print_jobs SET status = 'queued', attempts = ?, last_error = ?, next_attempt_at = ?, updated_at = ? WHERE id = ? AND status = 'printing'`).run(
          attempts,
          msg,
          now + delay,
          now,
          job.id,
        );
      }
      db.prepare('UPDATE printers SET last_fail_at = ?, last_error = ? WHERE id = ?').run(Math.max(now, (printer.last_ok_at ?? 0) + 1), msg, printer.id);
      if (this.ctx.config.logger && wasStatus !== 'offline') console.warn(`[print] ${printer.name}: ${msg}`);
      // the moment a printer stops answering goes in the Support page's log (not every retry)
      if (wasStatus !== 'offline' && !permanent) logError(this.ctx, `print: ${printer.name}`, `printer not answering: ${msg}`, 'warn');
      emitPrinter(this.ctx, printer.id);
      return permanent; // a permanent error does not block the next job; a temporary one does
    }
  }
}
