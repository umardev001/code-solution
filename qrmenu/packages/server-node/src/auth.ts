/**
 * Staff PIN hashing and signed tokens (spec Section 11).
 * - PIN is never stored, only an scrypt hash with a random salt.
 * - Tokens are HMAC-SHA256 signed with a per-install secret (data/secret.key).
 */
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Role } from '@qrmenu/shared';
import { ApiError } from './errors.js';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEYLEN = 32;

export function hashPin(pin: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(pin, salt, KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPin(pin: string, stored: string): boolean {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, r, p, saltB64, hashB64] = parts;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = scryptSync(pin, Buffer.from(saltB64, 'base64'), expected.length, { N: Number(n), r: Number(r), p: Number(p) });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Load or create the server secret used to sign tokens. */
export function loadSecret(dataDir: string | ':memory:'): Buffer {
  if (dataDir === ':memory:') return randomBytes(32);
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, 'secret.key');
  if (existsSync(file)) {
    const hex = readFileSync(file, 'utf8').trim();
    if (/^[0-9a-f]{64}$/.test(hex)) return Buffer.from(hex, 'hex');
  }
  const secret = randomBytes(32);
  writeFileSync(file, secret.toString('hex'), { mode: 0o600 });
  return secret;
}

export interface StaffTokenPayload {
  typ: 'staff';
  uid: string;
  role: Role;
  /** users.token_version: bumped on PIN/role change so old tokens die */
  tv: number;
  iat: number;
  exp: number;
}

export interface CustomerTokenPayload {
  typ: 'cust';
  /** table id */
  tid: string;
  /** session id, or null when the table had no open session at join time */
  sid: string | null;
  iat: number;
  exp: number;
}

export type TokenPayload = StaffTokenPayload | CustomerTokenPayload;

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function signToken(secret: Buffer, payload: TokenPayload): string {
  const body = b64url(JSON.stringify(payload));
  const sig = createHmac('sha256', secret).update(`v1.${body}`).digest('base64url');
  return `v1.${body}.${sig}`;
}

export function verifyToken(secret: Buffer, token: string, now: number): TokenPayload {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') throw new ApiError('UNAUTHORIZED', 'Invalid token');
  const expected = createHmac('sha256', secret).update(`v1.${parts[1]}`).digest();
  const given = Buffer.from(parts[2], 'base64url');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) throw new ApiError('UNAUTHORIZED', 'Invalid token');
  let payload: TokenPayload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as TokenPayload;
  } catch {
    throw new ApiError('UNAUTHORIZED', 'Invalid token');
  }
  if (typeof payload.exp !== 'number' || payload.exp <= now) throw new ApiError('TOKEN_EXPIRED', 'Token expired, please log in again');
  return payload;
}

export function bearer(header: string | undefined): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(\S+)$/i.exec(header);
  return m ? m[1] : null;
}
