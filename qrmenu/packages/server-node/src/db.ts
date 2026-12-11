import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { LATEST_SCHEMA_VERSION, MIGRATIONS } from './migrations.js';

export type DB = Database.Database;

export const DB_FILE = 'qrmenu.db';

/**
 * Open (and migrate) the SQLite database. WAL mode + synchronous=FULL so a power cut
 * never corrupts data and a committed order is on disk (spec Section 6).
 */
export function openDatabase(dataDir: string | ':memory:', opts: { migrate?: boolean } = {}): DB {
  let db: DB;
  if (dataDir === ':memory:') {
    db = new Database(':memory:');
  } else {
    mkdirSync(dataDir, { recursive: true });
    db = new Database(join(dataDir, DB_FILE));
    db.pragma('journal_mode = WAL');
  }
  db.pragma('synchronous = FULL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  if (opts.migrate !== false) migrate(db);
  return db;
}

export function schemaVersion(db: DB): number {
  return db.pragma('user_version', { simple: true }) as number;
}

export function migrate(db: DB): number {
  const current = schemaVersion(db);
  if (current > LATEST_SCHEMA_VERSION) {
    throw new Error(`The database (version ${current}) is from a newer QR Menu. Install the newer version, or restore an older backup.`);
  }
  for (const m of MIGRATIONS) {
    if (m.version <= current) continue;
    const run = db.transaction(() => {
      db.exec(m.sql);
      db.pragma(`user_version = ${m.version}`);
    });
    run();
  }
  return schemaVersion(db);
}

/** All data tables in delete order (children first). Used by the test reset. */
export const DATA_TABLES = [
  'feedback',
  'payments',
  'bills',
  'order_items',
  'orders',
  'call_requests',
  'print_jobs',
  'audit_log',
  'devices',
  'item_addons',
  'item_variants',
  'items',
  'categories',
  'printers',
  'business_days',
  'table_sessions',
  'tables',
  'users',
] as const;

export const bool = (v: unknown): boolean => v === 1 || v === true;
export const int = (b: boolean | undefined | null): number => (b ? 1 : 0);
