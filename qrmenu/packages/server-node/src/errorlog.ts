/**
 * Phase 6 (pilot): the server's own error log for the Support page and "Export logs".
 * Keeps the newest 200 lines in memory and appends every line to <data>/logs/errors.jsonl
 * (moved to errors.1.jsonl at 1 MB, so the folder never grows past ~2 MB).
 * Only messages are kept: never request bodies, PINs or tokens.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { ErrorLogEntry } from '@qrmenu/shared';

const KEEP = 200;
const MAX_FILE = 1024 * 1024;
const MAX_MESSAGE = 500;

export class ErrorLog {
  readonly entries: ErrorLogEntry[] = [];
  /** null: in-memory server (tests) */
  readonly file: string | null;

  constructor(dataDir: string | null) {
    this.file = dataDir ? join(dataDir, 'logs', 'errors.jsonl') : null;
    if (this.file && existsSync(this.file)) {
      try {
        const lines = readFileSync(this.file, 'utf8').split('\n').filter(Boolean).slice(-KEEP);
        for (const l of lines) {
          const e = JSON.parse(l) as ErrorLogEntry;
          if (typeof e.at === 'number' && typeof e.message === 'string') this.entries.push(e);
        }
      } catch {
        /* a broken log must never stop the server */
      }
    }
  }

  add(where: string, err: unknown, level: ErrorLogEntry['level'] = 'error', at = Date.now()): ErrorLogEntry {
    const entry: ErrorLogEntry = { at, level, where: where.slice(0, 120), message: describe(err) };
    this.entries.push(entry);
    if (this.entries.length > KEEP) this.entries.splice(0, this.entries.length - KEEP);
    if (this.file) {
      try {
        mkdirSync(join(this.file, '..'), { recursive: true });
        if (existsSync(this.file) && statSync(this.file).size > MAX_FILE) renameSync(this.file, this.file.replace(/\.jsonl$/, '.1.jsonl'));
        appendFileSync(this.file, JSON.stringify(entry) + '\n');
      } catch {
        /* disk full: the in-memory copy is still shown */
      }
    }
    return entry;
  }

  /** newest first */
  newest(n: number): ErrorLogEntry[] {
    return this.entries.slice(-n).reverse();
  }

  clear(): void {
    this.entries.length = 0;
  }

  /** the log files as they are on disk (for the support zip) */
  files(): { name: string; data: Buffer }[] {
    if (!this.file) return [];
    const out: { name: string; data: Buffer }[] = [];
    for (const f of [this.file.replace(/\.jsonl$/, '.1.jsonl'), this.file]) {
      try {
        if (existsSync(f)) out.push({ name: f.endsWith('.1.jsonl') ? 'errors.1.jsonl' : 'errors.jsonl', data: readFileSync(f) });
      } catch {
        /* skip */
      }
    }
    return out;
  }
}

export function describe(err: unknown): string {
  let s: string;
  if (err instanceof Error) {
    s = err.name && err.name !== 'Error' ? `${err.name}: ${err.message}` : err.message;
    // the first line of the stack that is ours, so support can find the place
    for (const line of err.stack?.split('\n').slice(1) ?? []) {
      if (line.includes('node_modules')) continue;
      const m = /[\\/](src|dist)[\\/]([^\s()]+?:\d+)(?::\d+)?\)?$/.exec(line.trim());
      if (m) {
        s += ` (at ${m[1]}/${m[2].replace(/\\/g, '/')})`;
        break;
      }
    }
  } else s = typeof err === 'string' ? err : JSON.stringify(err) ?? String(err);
  return s.length > MAX_MESSAGE ? s.slice(0, MAX_MESSAGE - 1) + '…' : s;
}

/** record an error with the server's clock (tests move the clock) */
export function logError(ctx: { errors: ErrorLog; clock: { now(): number }; config: { logger: boolean } }, where: string, err: unknown, level: ErrorLogEntry['level'] = 'error'): void {
  ctx.errors.add(where, err, level, ctx.clock.now());
}
