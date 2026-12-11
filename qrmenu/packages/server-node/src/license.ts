/**
 * Licensing + trial (Phase 5, spec "Selling"). Works without internet:
 *
 *  - The app shows a device code (hash of the Windows MachineGuid / Linux machine-id).
 *  - IronicXsoft signs a license for that code with a private key that never leaves their PC
 *    (packages/license-tool). The app holds only the Ed25519 public key (shared/license-key.ts).
 *  - 14 day trial with every feature. When the trial or the license is over, NEW ORDERS stop;
 *    bills, payments, backups and reports keep working so the restaurant's data is never stuck.
 *  - A clock moved backwards does not give more days: the highest time seen is used.
 */
import { createHash, createPublicKey, randomUUID, verify, type KeyObject } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  LICENSE_KEY_PREFIX,
  LICENSE_PUBLIC_KEY,
  LicensePayloadSchema,
  TRIAL_DAYS,
  type AdminLicense,
  type LicenseEdition,
  type LicensePayload,
  type LicenseStatus,
} from '@qrmenu/shared';
import type { Ctx } from './context.js';
import type { DB } from './db.js';
import { ApiError } from './errors.js';

const DAY_MS = 24 * 60 * 60 * 1000;
/** the PC server is Version B: it needs a Pro license */
const PLATFORM = 'pc' as const;
const ACCEPTED_EDITIONS: LicenseEdition[] = ['pro'];

/** What settings.license_json holds. */
interface LicenseState {
  trial_started_at?: number;
  /** highest server time seen (clock moved back = no extra days) */
  last_seen_at?: number;
  /** the activated key exactly as typed; checked again on every read */
  key?: string;
  activated_at?: number;
}

// ---------------------------------------------------------------- device code
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** "QRM-XXXX-XXXX-XXXX": first 60 bits of SHA-256("qrmenu-device:" + raw id), base32. Same on the Android host. */
export function deviceCodeFrom(raw: string): string {
  const h = createHash('sha256').update(`qrmenu-device:${raw.trim().toLowerCase()}`).digest();
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of h) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5 && out.length < 12) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
    value &= (1 << bits) - 1;
    if (out.length >= 12) break;
  }
  return `QRM-${out.slice(0, 4)}-${out.slice(4, 8)}-${out.slice(8, 12)}`;
}

function machineId(dataDir: string): string {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
      const m = /MachineGuid\s+REG_SZ\s+([0-9a-fA-F-]+)/.exec(out);
      if (m) return `win:${m[1]}`;
    } else {
      for (const f of ['/etc/machine-id', '/var/lib/dbus/machine-id']) {
        if (existsSync(f)) {
          const id = readFileSync(f, 'utf8').trim();
          if (id) return `linux:${id}`;
        }
      }
    }
  } catch {
    // fall through to the stored id
  }
  // last resort: a random id kept next to the database (not inside it, so a restored backup keeps this PC's id)
  const file = join(dataDir, 'device-id.txt');
  if (existsSync(file)) return `file:${readFileSync(file, 'utf8').trim()}`;
  mkdirSync(dataDir, { recursive: true });
  const id = randomUUID();
  writeFileSync(file, id);
  return `file:${id}`;
}

let cachedCode: { dir: string; code: string } | null = null;
export function deviceCode(ctx: Ctx): string {
  if (!cachedCode || cachedCode.dir !== ctx.config.dataDir) cachedCode = { dir: ctx.config.dataDir, code: deviceCodeFrom(machineId(ctx.config.dataDir)) };
  return cachedCode.code;
}

// ---------------------------------------------------------------- keys and signatures
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');

function publicKeyFrom(b64: string): KeyObject | null {
  try {
    const raw = Buffer.from(b64, 'base64');
    if (raw.length !== 32) return null;
    return createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: 'der', type: 'spki' });
  } catch {
    return null;
  }
}

/** Test API only: extra public keys the contract tests sign with. */
export const testLicenseKeys: string[] = [];

function trustedKeys(): KeyObject[] {
  return [LICENSE_PUBLIC_KEY, ...testLicenseKeys].filter(Boolean).map(publicKeyFrom).filter((k): k is KeyObject => k !== null);
}

const b64url = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

/** Parse and check a license key. Throws LICENSE_INVALID with a reason the owner can read. */
export function parseLicenseKey(key: string): LicensePayload {
  const k = key.replace(/\s+/g, '');
  if (!k.startsWith(LICENSE_KEY_PREFIX)) throw new ApiError('LICENSE_INVALID', 'This is not a QR Menu license key (it starts with QRM1.)');
  const parts = k.slice(LICENSE_KEY_PREFIX.length).split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) throw new ApiError('LICENSE_INVALID', 'License key is incomplete. Copy the whole key again.');
  const payloadBytes = b64url(parts[0]);
  const sig = b64url(parts[1]);
  const keys = trustedKeys();
  if (keys.length === 0) throw new ApiError('LICENSE_INVALID', 'This build has no license public key yet (trial only). Run the license tool "keygen" and rebuild.');
  if (sig.length !== 64 || !keys.some((pk) => verify(null, payloadBytes, pk, sig))) {
    throw new ApiError('LICENSE_INVALID', 'License key is not valid (signature check failed). Copy the whole key again.');
  }
  let json: unknown;
  try {
    json = JSON.parse(payloadBytes.toString('utf8'));
  } catch {
    throw new ApiError('LICENSE_INVALID', 'License key is damaged');
  }
  const parsed = LicensePayloadSchema.safeParse(json);
  if (!parsed.success) throw new ApiError('LICENSE_INVALID', 'License key is from a newer or unknown version');
  return parsed.data;
}

// ---------------------------------------------------------------- state
function readState(db: DB): LicenseState {
  const row = db.prepare('SELECT license_json FROM settings WHERE id = 1').get() as { license_json: string } | undefined;
  try {
    return JSON.parse(row?.license_json ?? '{}') as LicenseState;
  } catch {
    return {};
  }
}

function writeState(db: DB, st: LicenseState): void {
  db.prepare('UPDATE settings SET license_json = ? WHERE id = 1').run(JSON.stringify(st));
}

/** Start the trial clock on first use and remember the highest time seen. Cheap: writes at most once a minute. */
export function touchLicense(ctx: Ctx): void {
  const st = readState(ctx.db);
  const now = ctx.clock.now();
  let changed = false;
  if (!st.trial_started_at) {
    st.trial_started_at = now;
    changed = true;
  }
  if (!st.last_seen_at || now > st.last_seen_at + 60_000) {
    st.last_seen_at = Math.max(now, st.last_seen_at ?? 0);
    changed = true;
  }
  if (changed) writeState(ctx.db, st);
}

const endOfUtcDay = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return Date.UTC(y, m - 1, d, 23, 59, 59, 999);
};
const daysLeft = (end: number, now: number) => Math.max(0, Math.ceil((end - now) / DAY_MS));

interface Computed {
  status: LicenseStatus;
  payload: LicensePayload | null;
  state: LicenseState;
}

function compute(ctx: Ctx): Computed {
  const state = readState(ctx.db);
  const now = Math.max(ctx.clock.now(), state.last_seen_at ?? 0);
  let payload: LicensePayload | null = null;
  if (state.key) {
    try {
      const p = parseLicenseKey(state.key);
      // a database restored from another PC does not bring its license along
      if (p.device === deviceCode(ctx) && ACCEPTED_EDITIONS.includes(p.edition)) payload = p;
    } catch {
      payload = null;
    }
  }
  if (payload) {
    const expiresAt = payload.expires ? endOfUtcDay(payload.expires) : null;
    const expired = expiresAt !== null && now > expiresAt;
    return {
      payload,
      state,
      status: {
        status: expired ? 'expired' : 'active',
        can_order: !expired,
        edition: payload.edition,
        days_left: expiresAt === null ? null : daysLeft(expiresAt, now),
        trial_ends_at: null,
        expires_at: expiresAt,
        tables_limit: payload.tables > 0 ? payload.tables : null,
        customer: payload.customer || null,
      },
    };
  }
  const start = state.trial_started_at ?? now;
  const trialEnd = start + TRIAL_DAYS * DAY_MS;
  const over = now >= trialEnd;
  return {
    payload: null,
    state,
    status: {
      status: over ? 'trial_expired' : 'trial',
      can_order: !over,
      edition: null,
      days_left: daysLeft(trialEnd, now),
      trial_ends_at: trialEnd,
      expires_at: null,
      tables_limit: null,
      customer: null,
    },
  };
}

export function licenseStatus(ctx: Ctx): LicenseStatus {
  return compute(ctx).status;
}

export function adminLicense(ctx: Ctx): AdminLicense {
  const c = compute(ctx);
  const tablesUsed = (ctx.db.prepare('SELECT COUNT(*) n FROM tables WHERE deleted_at IS NULL').get() as { n: number }).n;
  return {
    ...c.status,
    device_code: deviceCode(ctx),
    license_id: c.payload?.id ?? null,
    features: c.payload?.features ?? [],
    tables_used: tablesUsed,
    key_configured: trustedKeys().length > 0,
    platform: PLATFORM,
    accepted_editions: ACCEPTED_EDITIONS,
    activated_at: c.payload ? (c.state.activated_at ?? null) : null,
  };
}

/** Check and save a license key. */
export function activateLicense(ctx: Ctx, key: string): LicensePayload {
  const p = parseLicenseKey(key);
  const code = deviceCode(ctx);
  if (p.device !== code) throw new ApiError('LICENSE_INVALID', `This license is for device ${p.device}. This device is ${code}.`, { device_code: code, license_device: p.device });
  if (!ACCEPTED_EDITIONS.includes(p.edition)) {
    throw new ApiError('LICENSE_INVALID', `A ${p.edition === 'lite' ? 'Lite (phone)' : p.edition} license does not run the PC server. A Pro license is needed.`, { edition: p.edition });
  }
  const now = Math.max(ctx.clock.now(), readState(ctx.db).last_seen_at ?? 0);
  if (p.expires && now > endOfUtcDay(p.expires)) throw new ApiError('LICENSE_EXPIRED', `This license ended on ${p.expires}`);
  const st = readState(ctx.db);
  st.key = key.replace(/\s+/g, '');
  st.activated_at = ctx.clock.now();
  if (!st.trial_started_at) st.trial_started_at = ctx.clock.now();
  writeState(ctx.db, st);
  return p;
}

/** New orders stop when the trial / license is over (bills, payments, backups and reports never stop). */
export function assertCanOrder(ctx: Ctx): void {
  const s = licenseStatus(ctx);
  if (s.can_order) return;
  throw new ApiError(
    'LICENSE_EXPIRED',
    s.status === 'trial_expired'
      ? 'The 14 day trial has ended. New orders are stopped until a license is activated (Admin > License). Bills and reports still work.'
      : 'The license has ended. New orders are stopped until a new license is activated (Admin > License). Bills and reports still work.',
    { status: s.status },
  );
}

/** The license's table limit (none during the trial). */
export function assertTablesAllowed(ctx: Ctx, adding: number): void {
  const limit = licenseStatus(ctx).tables_limit;
  if (limit === null) return;
  const used = (ctx.db.prepare('SELECT COUNT(*) n FROM tables WHERE deleted_at IS NULL').get() as { n: number }).n;
  if (used + adding > limit) throw new ApiError('LICENSE_LIMIT', `Your license allows ${limit} tables (${used} in use)`, { limit, used });
}
