/**
 * Backups (spec Section 9, Version B): one .qrbackup file = zip of manifest.json + qrmenu.db
 * (a consistent SQLite copy made with VACUUM INTO) + uploads/ (item photos, logo).
 * The same file restores on another PC or on the Android host (Version A), which uses the
 * same database schema.
 *
 * Made automatically every 2 hours (when something changed), at every day close and before
 * a database update or a restore. The last 30 are kept, in <data>/backups and optionally in
 * a second folder (USB drive, Google Drive desktop folder).
 */
import Database from 'better-sqlite3';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { isAbsolute, join, relative, sep } from 'node:path';
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import {
  BACKUP_APP_NAME,
  BACKUP_AUTO_EVERY_MS,
  BACKUP_EXT,
  BACKUP_FORMAT,
  BACKUP_KEEP,
  BACKUP_NAME_RE,
  BackupManifestSchema,
  type Backup,
  type BackupManifest,
  type BackupReason,
  type BackupsResponse,
  type RestoreResponse,
} from '@qrmenu/shared';
import type { Ctx } from './context.js';
import { DB_FILE, migrate, openDatabase, schemaVersion, type DB } from './db.js';
import { ApiError } from './errors.js';
import { logError } from './errorlog.js';
import { LATEST_SCHEMA_VERSION } from './migrations.js';

const DB_ENTRY = 'qrmenu.db';
const MANIFEST_ENTRY = 'manifest.json';
const UPLOADS_PREFIX = 'uploads/';
/** a restore never unpacks more than this (protects against zip bombs) */
const MAX_UNPACKED_BYTES = 2 * 1024 * 1024 * 1024;

/** In-memory backup bookkeeping of one running server. */
export interface BackupState {
  /** time of the newest backup (any reason), from the folder at start */
  lastAt: number | null;
  /** SQLite total_changes() at the last backup: no automatic backup when nothing changed */
  lastChanges: number;
  extraError: string | null;
}

export const newBackupState = (): BackupState => ({ lastAt: null, lastChanges: -1, extraError: null });

export const backupsDir = (dataDir: string) => join(dataDir, 'backups');

const pad = (n: number, w = 2) => String(n).padStart(w, '0');

/** qrmenu-YYYYMMDD-HHMMSS-<reason>.qrbackup in server local time (spec: Pakistan restaurants read it) */
function backupName(dir: string, now: number, reason: BackupReason): string {
  const d = new Date(now);
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  let name = `qrmenu-${stamp}-${reason}${BACKUP_EXT}`;
  for (let n = 2; existsSync(join(dir, name)); n++) name = `qrmenu-${stamp}-${n}-${reason}${BACKUP_EXT}`;
  return name;
}

export function parseBackupName(name: string): { created_at: number; reason: BackupReason } | null {
  const m = BACKUP_NAME_RE.exec(name);
  if (!m) return null;
  const [date, time] = [m[1], m[2]];
  const t = new Date(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8), +time.slice(0, 2), +time.slice(2, 4), +time.slice(4, 6)).getTime();
  return { created_at: t + (m[3] ? Number(m[3]) : 0), reason: m[4] as BackupReason };
}

/** Backups in a folder, newest first. */
export function listBackupFiles(dir: string): Backup[] {
  if (!existsSync(dir)) return [];
  const out: Backup[] = [];
  for (const name of readdirSync(dir)) {
    const p = parseBackupName(name);
    if (!p) continue;
    try {
      out.push({ name, size: statSync(join(dir, name)).size, ...p });
    } catch {
      /* removed meanwhile */
    }
  }
  return out.sort((a, b) => b.created_at - a.created_at || b.name.localeCompare(a.name));
}

/** Keep the newest `keep` backups in a folder; only files with our name pattern are touched. */
export function rotateBackups(dir: string, keep = BACKUP_KEEP): string[] {
  const removed: string[] = [];
  for (const b of listBackupFiles(dir).slice(keep)) {
    rmSync(join(dir, b.name), { force: true });
    removed.push(b.name);
  }
  return removed;
}

function walk(dir: string, base = dir, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else if (e.isFile()) out.push(relative(base, p).split(sep).join('/'));
  }
  return out;
}

const count = (db: DB, table: string): number => {
  try {
    return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
  } catch {
    return 0;
  }
};

function manifestFor(db: DB, now: number, reason: BackupReason, appVersion: string): BackupManifest {
  let restaurant = '';
  try {
    restaurant = (db.prepare('SELECT restaurant_name FROM settings WHERE id = 1').get() as { restaurant_name: string } | undefined)?.restaurant_name ?? '';
  } catch {
    /* very old or empty database */
  }
  return {
    app: BACKUP_APP_NAME,
    format: BACKUP_FORMAT,
    schema_version: schemaVersion(db),
    created_at: now,
    reason,
    host: 'node',
    app_version: appVersion,
    restaurant_name: restaurant,
    counts: { orders: count(db, 'orders'), bills: count(db, 'bills'), items: count(db, 'items'), users: count(db, 'users') },
  };
}

/** A consistent copy of the live database (works in WAL mode while orders keep coming). */
function snapshotDb(db: DB, tmpDir: string): Buffer {
  if (db.memory) return db.serialize();
  mkdirSync(tmpDir, { recursive: true });
  const tmp = join(tmpDir, `.snapshot-${randomBytes(6).toString('hex')}.db`);
  try {
    db.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
    return readFileSync(tmp);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export interface BackupSource {
  db: DB;
  dataDir: string;
  uploadsDir: string;
  now: number;
  appVersion: string;
}

/** Build the .qrbackup bytes. */
export function buildBackup(src: BackupSource, reason: BackupReason): { bytes: Uint8Array; manifest: BackupManifest } {
  const manifest = manifestFor(src.db, src.now, reason, src.appVersion);
  const files: Zippable = {
    [MANIFEST_ENTRY]: strToU8(JSON.stringify(manifest, null, 2)),
    [DB_ENTRY]: [new Uint8Array(snapshotDb(src.db, backupsDir(src.dataDir))), { level: 6 }],
  };
  // photos are already compressed (WebP/JPEG): store them as they are
  for (const rel of walk(src.uploadsDir)) files[UPLOADS_PREFIX + rel] = [new Uint8Array(readFileSync(join(src.uploadsDir, rel))), { level: 0 }];
  return { bytes: zipSync(files, { mtime: new Date(src.now) }), manifest };
}

/** Write a backup into <data>/backups (atomic: temp file + rename) and rotate. */
export function writeBackupFile(src: BackupSource, reason: BackupReason): Backup {
  const dir = backupsDir(src.dataDir);
  mkdirSync(dir, { recursive: true });
  const { bytes } = buildBackup(src, reason);
  const name = backupName(dir, src.now, reason);
  const tmp = join(dir, `.${name}.tmp`);
  writeFileSync(tmp, bytes);
  renameSync(tmp, join(dir, name));
  rotateBackups(dir);
  return { name, size: bytes.length, ...parseBackupName(name)! };
}

function extraFolderOf(ctx: Ctx): string {
  try {
    return (ctx.db.prepare('SELECT backup_extra_dir FROM settings WHERE id = 1').get() as { backup_extra_dir: string } | undefined)?.backup_extra_dir ?? '';
  } catch {
    return '';
  }
}

function copyToExtra(ctx: Ctx, name: string): void {
  const extra = extraFolderOf(ctx);
  if (!extra) {
    ctx.backup.extraError = null;
    return;
  }
  try {
    mkdirSync(extra, { recursive: true });
    copyFileSync(join(backupsDir(ctx.config.dataDir), name), join(extra, name));
    rotateBackups(extra);
    ctx.backup.extraError = null;
  } catch (e) {
    ctx.backup.extraError = `Could not copy to ${extra}: ${(e as Error).message}`;
    if (ctx.config.logger) console.error('[backup]', ctx.backup.extraError);
    logError(ctx, 'backup', ctx.backup.extraError, 'warn');
  }
}

const source = (ctx: Ctx): BackupSource => ({ db: ctx.db, dataDir: ctx.config.dataDir, uploadsDir: ctx.uploadsDir, now: ctx.clock.now(), appVersion: ctx.config.version });

const totalChanges = (db: DB): number => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;

/** Make a backup now: backups folder + extra folder. */
export function createBackup(ctx: Ctx, reason: BackupReason): Backup {
  const changes = totalChanges(ctx.db);
  const b = writeBackupFile(source(ctx), reason);
  ctx.backup.lastAt = b.created_at;
  ctx.backup.lastChanges = changes;
  copyToExtra(ctx, b.name);
  return b;
}

/** Like createBackup, but never throws (day close must not fail because a disk is full). */
export function tryBackup(ctx: Ctx, reason: BackupReason): Backup | null {
  try {
    return createBackup(ctx, reason);
  } catch (e) {
    if (ctx.config.logger) console.error(`[backup] ${reason} backup failed:`, e);
    logError(ctx, `backup (${reason})`, e);
    return null;
  }
}

/** Called every minute: a backup when the last one is 2 hours old and something changed since. */
export function runAutoBackup(ctx: Ctx): Backup | null {
  const now = ctx.clock.now();
  if (ctx.backup.lastAt === null) ctx.backup.lastAt = listBackupFiles(backupsDir(ctx.config.dataDir))[0]?.created_at ?? null;
  if (ctx.backup.lastAt !== null && now - ctx.backup.lastAt < BACKUP_AUTO_EVERY_MS) return null;
  if (ctx.backup.lastChanges >= 0 && totalChanges(ctx.db) === ctx.backup.lastChanges) return null;
  if (ctx.backup.lastAt === null && count(ctx.db, 'orders') === 0 && count(ctx.db, 'items') === 0) return null; // nothing to keep yet
  return tryBackup(ctx, 'auto');
}

export function backupsResponse(ctx: Ctx): BackupsResponse {
  const dir = backupsDir(ctx.config.dataDir);
  const backups = listBackupFiles(dir);
  return {
    backups,
    folder: dir,
    extra_folder: extraFolderOf(ctx),
    extra_error: ctx.backup.extraError,
    keep: BACKUP_KEEP,
    auto_every_ms: BACKUP_AUTO_EVERY_MS,
    last_backup_at: backups[0]?.created_at ?? null,
  };
}

export function readBackupFile(ctx: Ctx, name: string): Buffer {
  if (!parseBackupName(name)) throw new ApiError('NOT_FOUND', 'Backup not found');
  const p = join(backupsDir(ctx.config.dataDir), name);
  if (!existsSync(p)) throw new ApiError('NOT_FOUND', 'Backup not found');
  return readFileSync(p);
}

/** Owner sets the second backup folder. It must be a full path we can write to. */
export function setExtraFolder(ctx: Ctx, folder: string): void {
  if (folder) {
    if (!isAbsolute(folder)) throw new ApiError('BACKUP_FOLDER', 'Give the full folder path, e.g. E:\\QRMenuBackups');
    try {
      mkdirSync(folder, { recursive: true });
      const probe = join(folder, `.qrmenu-write-test-${randomBytes(4).toString('hex')}`);
      writeFileSync(probe, 'ok');
      unlinkSync(probe);
    } catch (e) {
      throw new ApiError('BACKUP_FOLDER', `Cannot write to this folder: ${(e as Error).message}`);
    }
  }
  ctx.db.prepare('UPDATE settings SET backup_extra_dir = ? WHERE id = 1').run(folder);
  ctx.backup.extraError = null;
  const newest = listBackupFiles(backupsDir(ctx.config.dataDir))[0];
  if (folder && newest) copyToExtra(ctx, newest.name);
}

// ---------------- restore ----------------

export interface InspectedBackup {
  manifest: BackupManifest;
  db: Uint8Array;
  uploads: Map<string, Uint8Array>;
}

const SAFE_UPLOAD = /^uploads\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/;

/** Check a backup file without touching the live data. */
export function inspectBackup(bytes: Uint8Array): InspectedBackup {
  let files: Record<string, Uint8Array>;
  let unpacked = 0;
  try {
    files = unzipSync(bytes, {
      filter(f) {
        unpacked += f.originalSize;
        if (unpacked > MAX_UNPACKED_BYTES) throw new Error('backup unpacks too large');
        return f.name === MANIFEST_ENTRY || f.name === DB_ENTRY || (f.name.startsWith(UPLOADS_PREFIX) && !f.name.endsWith('/'));
      },
    });
  } catch {
    throw new ApiError('BACKUP_INVALID', 'This is not a QR Menu backup file (or the file is damaged)');
  }
  const rawManifest = files[MANIFEST_ENTRY];
  if (!rawManifest || !files[DB_ENTRY]) throw new ApiError('BACKUP_INVALID', 'This is not a QR Menu backup file');
  let manifest: BackupManifest;
  try {
    manifest = BackupManifestSchema.parse(JSON.parse(strFromU8(rawManifest)));
  } catch {
    throw new ApiError('BACKUP_INVALID', 'The backup file has no valid manifest');
  }
  if (manifest.schema_version > LATEST_SCHEMA_VERSION) {
    throw new ApiError('BACKUP_TOO_NEW', 'This backup was made by a newer version of QR Menu. Update this app first.', { schema_version: manifest.schema_version, supported: LATEST_SCHEMA_VERSION });
  }
  const uploads = new Map<string, Uint8Array>();
  for (const [name, data] of Object.entries(files)) {
    if (!name.startsWith(UPLOADS_PREFIX)) continue;
    if (!SAFE_UPLOAD.test(name) || name.split('/').some((s) => s === '..' || s === '.')) throw new ApiError('BACKUP_INVALID', `Unsafe file name in backup: ${name}`);
    uploads.set(name.slice(UPLOADS_PREFIX.length), data);
  }
  return { manifest, db: files[DB_ENTRY], uploads };
}

/** Open the backed-up database and check it is a healthy QR Menu database with an Owner. */
function checkDatabase(db: DB): void {
  const ok = db.pragma('integrity_check', { simple: true });
  if (ok !== 'ok') throw new ApiError('BACKUP_INVALID', 'The database inside the backup is damaged');
  const v = schemaVersion(db);
  if (v < 1) throw new ApiError('BACKUP_INVALID', 'The backup has no QR Menu database');
  if (v > LATEST_SCHEMA_VERSION) throw new ApiError('BACKUP_TOO_NEW', 'This backup was made by a newer version of QR Menu. Update this app first.');
  let owners = 0;
  try {
    db.prepare('SELECT id FROM settings WHERE id = 1').get();
    owners = (db.prepare(`SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND active = 1 AND deleted_at IS NULL`).get() as { n: number }).n;
  } catch {
    throw new ApiError('BACKUP_INVALID', 'The backup has no QR Menu database');
  }
  if (owners === 0) throw new ApiError('BACKUP_INVALID', 'The backup has no active Owner, nobody could log in after a restore');
}

/**
 * Replace all data with the backup. The current data is backed up first ("before-restore").
 * The swap itself is synchronous, so no request ever sees half-restored data.
 */
export async function restoreBackup(ctx: Ctx, bytes: Uint8Array): Promise<RestoreResponse> {
  const b = inspectBackup(bytes);
  const memory = ctx.db.memory;
  const dataDir = ctx.config.dataDir;
  const tmpDb = join(dataDir, `.restore-${randomBytes(6).toString('hex')}.db`);
  if (memory) {
    const probe = new Database(Buffer.from(b.db));
    try {
      checkDatabase(probe);
    } finally {
      probe.close();
    }
  } else {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(tmpDb, b.db);
    let probe: DB | null = null;
    try {
      probe = new Database(tmpDb, { fileMustExist: true });
      checkDatabase(probe);
      probe.pragma('journal_mode = DELETE');
    } catch (e) {
      probe?.close();
      probe = null;
      rmSync(tmpDb, { force: true });
      if (e instanceof ApiError) throw e;
      throw new ApiError('BACKUP_INVALID', 'The database inside the backup cannot be opened');
    } finally {
      probe?.close();
    }
  }

  const safety = createBackup(ctx, 'before-restore');
  await ctx.printer.stop();

  // ---- synchronous swap ----
  const uploadsDir = ctx.uploadsDir;
  const fresh = `${uploadsDir}.restore-${randomBytes(4).toString('hex')}`;
  for (const [rel, data] of b.uploads) {
    const p = join(fresh, ...rel.split('/'));
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, data);
  }
  mkdirSync(fresh, { recursive: true });

  if (memory) {
    ctx.db.close();
    ctx.db = new Database(Buffer.from(b.db));
    ctx.db.pragma('foreign_keys = ON');
    migrate(ctx.db);
  } else {
    try {
      ctx.db.pragma('wal_checkpoint(TRUNCATE)');
    } catch {
      /* closing anyway */
    }
    ctx.db.close();
    for (const ext of ['', '-wal', '-shm']) rmSync(join(dataDir, DB_FILE + ext), { force: true });
    renameSync(tmpDb, join(dataDir, DB_FILE));
    ctx.db = openDatabase(dataDir);
  }
  const old = `${uploadsDir}.old-${randomBytes(4).toString('hex')}`;
  try {
    if (existsSync(uploadsDir)) renameSync(uploadsDir, old);
    renameSync(fresh, uploadsDir);
  } catch {
    // Windows: a photo being sent to a phone right now keeps the folder busy, so copy instead
    if (!existsSync(uploadsDir) && existsSync(old)) renameSync(old, uploadsDir);
    for (const name of readdirSync(uploadsDir)) rmSync(join(uploadsDir, name), { recursive: true, force: true, maxRetries: 5 });
    cpSync(fresh, uploadsDir, { recursive: true, force: true });
    rmSync(fresh, { recursive: true, force: true });
  }
  rmSync(old, { recursive: true, force: true, maxRetries: 5 });

  ctx.backup.lastChanges = -1;
  ctx.hub.closeAll(); // screens reconnect and load the restored data
  ctx.printer.resume();
  return { ok: true, restored: b.manifest, safety_backup: safety.name };
}
