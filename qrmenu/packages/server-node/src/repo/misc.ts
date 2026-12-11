/** Calls, devices, audit log, business days and users. */
import { LIMITS, ulid, type Call, type Device, type Role, type User } from '@qrmenu/shared';
import { verifyPin } from '../auth.js';
import type { Ctx } from '../context.js';
import { bool, type DB } from '../db.js';
import { ApiError } from '../errors.js';

// ---------------- audit log ----------------
export function audit(ctx: Ctx, userId: string | null, action: string, entity: string, entityId: string | null, details: unknown = {}): void {
  ctx.db
    .prepare('INSERT INTO audit_log (id, at, user_id, action, entity, entity_id, details_json) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(ulid(ctx.clock.now()), ctx.clock.now(), userId, action, entity, entityId, JSON.stringify(details ?? {}));
}

// ---------------- business days ----------------
export interface BusinessDayRow {
  id: string;
  opened_at: number;
  opened_by: string | null;
  closed_at: number | null;
}

export function currentBusinessDay(db: DB): BusinessDayRow | undefined {
  return db.prepare('SELECT * FROM business_days WHERE closed_at IS NULL ORDER BY opened_at DESC LIMIT 1').get() as BusinessDayRow | undefined;
}

/**
 * The open business day, opening one automatically if needed. Orders after midnight stay
 * in the same day until "Day close". A day opened by an order has no opened_by: "Day open"
 * later fills in who opened it and the opening cash.
 */
export function ensureBusinessDay(ctx: Ctx, userId: string | null): BusinessDayRow {
  const day = currentBusinessDay(ctx.db);
  if (day) return day;
  const row: BusinessDayRow = { id: ulid(ctx.clock.now()), opened_at: ctx.clock.now(), opened_by: userId, closed_at: null };
  ctx.db.prepare('INSERT INTO business_days (id, opened_at, opened_by) VALUES (?, ?, ?)').run(row.id, row.opened_at, row.opened_by);
  return row;
}

// ---------------- calls ----------------
export interface CallRow {
  id: string;
  table_id: string;
  session_id: string | null;
  type: Call['type'];
  status: Call['status'];
  created_at: number;
  done_by: string | null;
  done_at: number | null;
  device_id: string | null;
}

export function toCall(db: DB, r: CallRow): Call {
  const t = db.prepare('SELECT label FROM tables WHERE id = ?').get(r.table_id) as { label: string } | undefined;
  return {
    id: r.id,
    table_id: r.table_id,
    table_label: t?.label ?? '?',
    session_id: r.session_id,
    type: r.type,
    status: r.status,
    created_at: r.created_at,
    done_at: r.done_at,
    done_by: r.done_by,
  };
}

export function getCallRow(db: DB, id: string): CallRow | undefined {
  return db.prepare('SELECT * FROM call_requests WHERE id = ?').get(id) as CallRow | undefined;
}

/** Calls not handled within 10 minutes expire by themselves (spec Section 5). Returns the expired calls. */
export function expireCalls(ctx: Ctx): CallRow[] {
  const cutoff = ctx.clock.now() - LIMITS.callExpireMs;
  const rows = ctx.db.prepare(`SELECT * FROM call_requests WHERE status = 'open' AND created_at <= ?`).all(cutoff) as CallRow[];
  if (rows.length === 0) return [];
  ctx.db.prepare(`UPDATE call_requests SET status = 'expired', done_at = ? WHERE status = 'open' AND created_at <= ?`).run(ctx.clock.now(), cutoff);
  return rows.map((r) => ({ ...r, status: 'expired', done_at: ctx.clock.now() }));
}

// ---------------- devices ----------------
export interface DeviceRow {
  id: string;
  name: string;
  kind: 'staff' | 'customer';
  last_seen: number;
  ip: string;
  blocked: number;
  created_at: number;
}

export function touchDevice(ctx: Ctx, id: string, kind: 'staff' | 'customer', ip: string, name = ''): DeviceRow {
  const now = ctx.clock.now();
  ctx.db
    .prepare(
      `INSERT INTO devices (id, name, kind, last_seen, ip, blocked, created_at) VALUES (?, ?, ?, ?, ?, 0, ?)
       ON CONFLICT(id) DO UPDATE SET last_seen = excluded.last_seen, ip = excluded.ip,
         name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE devices.name END,
         kind = CASE WHEN excluded.kind = 'staff' THEN 'staff' ELSE devices.kind END`,
    )
    .run(id, name.slice(0, 80), kind, now, ip, now);
  return ctx.db.prepare('SELECT * FROM devices WHERE id = ?').get(id) as DeviceRow;
}

export function getDeviceRow(db: DB, id: string): DeviceRow | undefined {
  return db.prepare('SELECT * FROM devices WHERE id = ?').get(id) as DeviceRow | undefined;
}

export function toDevice(r: DeviceRow, online: Set<string>): Device {
  return { id: r.id, name: r.name, kind: r.kind, last_seen: r.last_seen, ip: r.ip, blocked: bool(r.blocked), online: online.has(r.id) };
}

// ---------------- users ----------------
export interface UserRow {
  id: string;
  name: string;
  role: Role;
  pin_hash: string;
  active: number;
  created_at: number;
  failed_attempts: number;
  locked_until: number | null;
  token_version: number;
  pin_is_default: number;
  deleted_at: number | null;
}

export function getUserRow(db: DB, id: string): UserRow | undefined {
  return db.prepare('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL').get(id) as UserRow | undefined;
}

export function toUser(r: UserRow, now: number): User {
  return {
    id: r.id,
    name: r.name,
    role: r.role,
    active: bool(r.active),
    created_at: r.created_at,
    locked_until: r.locked_until && r.locked_until > now ? r.locked_until : null,
  };
}

export const ROLE_ORDER: Record<Role, number> = { owner: 0, manager: 1, cashier: 2, waiter: 3, kitchen: 4 };

export function activeOwnerCount(db: DB): number {
  return (db.prepare(`SELECT COUNT(*) n FROM users WHERE role = 'owner' AND active = 1 AND deleted_at IS NULL`).get() as { n: number }).n;
}

/**
 * Check a staff PIN with the lock rule (spec Section 11: 5 wrong PINs lock the user for
 * 5 minutes). Used by login and by Owner approval of a big discount.
 */
export function checkPinOrLock(ctx: Ctx, user: UserRow, pin: string): void {
  const now = ctx.clock.now();
  if (user.locked_until && user.locked_until > now) {
    throw new ApiError('USER_LOCKED', 'Too many wrong PINs. Try again in 5 minutes.', { locked_until: user.locked_until });
  }
  if (!verifyPin(pin, user.pin_hash)) {
    const attempts = user.failed_attempts + 1;
    if (attempts >= LIMITS.pinMaxAttempts) {
      const until = now + LIMITS.pinLockMs;
      ctx.db.prepare('UPDATE users SET failed_attempts = 0, locked_until = ? WHERE id = ?').run(until, user.id);
      audit(ctx, null, 'auth.locked', 'user', user.id, { attempts });
      throw new ApiError('USER_LOCKED', 'Too many wrong PINs. Try again in 5 minutes.', { locked_until: until });
    }
    ctx.db.prepare('UPDATE users SET failed_attempts = ?, locked_until = NULL WHERE id = ?').run(attempts, user.id);
    throw new ApiError('INVALID_PIN', 'Wrong PIN', { attempts_left: LIMITS.pinMaxAttempts - attempts });
  }
  if (user.failed_attempts > 0 || user.locked_until) ctx.db.prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = ?').run(user.id);
}
