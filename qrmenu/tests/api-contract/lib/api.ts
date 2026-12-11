/** Tiny HTTP + WebSocket client for the contract tests. Talks only HTTP, so it works against any server. */
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, inject } from 'vitest';
import WebSocket from 'ws';
import type { z } from 'zod';
import { ENDPOINTS, ERROR_HTTP_STATUS, ErrorResponseSchema, LoginResponseSchema, TestResetResponseSchema, type ErrorCode, type Role, type TestFixture } from '@qrmenu/shared';

export const BASE = inject('baseUrl');
export const API = `${BASE}/api/v1`;
const HITS = join(inject('hitsDir'), 'hits.txt');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export interface Res<T = any> {
  status: number;
  body: T;
  headers: Headers;
}

const patterns = ENDPOINTS.map((e) => ({ id: e.id, method: e.method, re: new RegExp('^' + e.path.replace(/:[a-zA-Z_]+/g, '[^/]+') + '$') }));

function recordHit(method: string, path: string): void {
  const p = path.split('?')[0];
  const ep = patterns.find((x) => x.method === method && x.re.test(p));
  if (ep) appendFileSync(HITS, ep.id + '\n');
}

export interface ApiOptions {
  body?: unknown;
  token?: string | null;
  headers?: Record<string, string>;
  /** raw request body (e.g. image bytes) */
  raw?: Buffer;
  contentType?: string;
  deviceId?: string;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function api<T = any>(method: string, path: string, opts: ApiOptions = {}): Promise<Res<T>> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.token) headers.authorization = `Bearer ${opts.token}`;
  if (opts.deviceId) headers['x-device-id'] = opts.deviceId;
  let body: BodyInit | undefined;
  if (opts.raw) {
    body = new Uint8Array(opts.raw);
    headers['content-type'] = opts.contentType ?? 'application/octet-stream';
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers['content-type'] = 'application/json';
  }
  const res = await fetch(API + path, { method, headers, body });
  // coverage counts only successful calls: a 403 from the roles test does not prove an endpoint works
  if (res.status < 300 || res.status === 304) recordHit(method, path);
  const isText = /json|text|csv/.test(res.headers.get('content-type') ?? '') || !res.headers.get('content-type');
  if (!isText) {
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, body: buf as T, headers: res.headers };
  }
  // decode by hand: res.text() would drop a UTF-8 BOM, and the CSV reports must keep one for Excel
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await res.arrayBuffer());
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = text;
  }
  return { status: res.status, body: parsed as T, headers: res.headers };
}

/* eslint-disable @typescript-eslint/no-explicit-any */
export const get = <T = any>(path: string, o?: ApiOptions) => api<T>('GET', path, o);
export const post = <T = any>(path: string, body?: unknown, o: ApiOptions = {}) => api<T>('POST', path, { ...o, body: body ?? o.body });
export const patch = <T = any>(path: string, body?: unknown, o: ApiOptions = {}) => api<T>('PATCH', path, { ...o, body });
export const put = <T = any>(path: string, body?: unknown, o: ApiOptions = {}) => api<T>('PUT', path, { ...o, body });
export const del = <T = any>(path: string, o?: ApiOptions) => api<T>('DELETE', path, o);
/* eslint-enable @typescript-eslint/no-explicit-any */

/** Assert a response matches a contract schema and return the parsed value. */
export function expectSchema<S extends z.ZodType>(schema: S, value: unknown, label = 'response'): z.infer<S> {
  const r = schema.safeParse(value);
  if (!r.success) {
    throw new Error(`${label} does not match the contract:\n${JSON.stringify(r.error.issues.slice(0, 5), null, 2)}\nvalue: ${JSON.stringify(value).slice(0, 800)}`);
  }
  return r.data;
}

/** Assert an error response: right HTTP status for the code and {"error":{code,message}} body. */
export function expectError(res: Res, code: ErrorCode): void {
  expect(res.body?.error?.code, `expected ${code}, got ${res.status} ${JSON.stringify(res.body)}`).toBe(code);
  expect(res.status).toBe(ERROR_HTTP_STATUS[code]);
  expectSchema(ErrorResponseSchema, res.body, 'error');
}

export function expectOk(res: Res, status = 200): void {
  expect(res.status, JSON.stringify(res.body)).toBe(status);
}

export interface ResetOptions {
  seed?: 'demo' | 'empty' | 'fresh';
  limits?: { order_interval_ms?: number; calls_per_hour?: number; print_retry_ms?: number };
}

/** Wipe the server and load the fixed demo fixture. Rate limits are off unless given. */
export async function reset(opts: ResetOptions = {}): Promise<Fixture> {
  const res = await post('/__test__/reset', { seed: opts.seed ?? 'demo', limits: { order_interval_ms: 0, calls_per_hour: 0, ...(opts.limits ?? {}) } });
  expectOk(res);
  return new Fixture(expectSchema(TestResetResponseSchema, res.body));
}

export async function advanceClock(ms: number): Promise<void> {
  expectOk(await post('/__test__/clock', { advance_ms: ms }));
}

let deviceCounter = 0;
export const newDeviceId = () => `phone-${Date.now().toString(36)}-${(++deviceCounter).toString().padStart(4, '0')}`;

export class Fixture {
  private tokens = new Map<Role, string>();
  constructor(readonly data: TestFixture) {}

  user(role: Role) {
    const u = this.data.users.find((x) => x.role === role);
    if (!u) throw new Error(`no ${role} in fixture`);
    return u;
  }

  async token(role: Role): Promise<string> {
    const cached = this.tokens.get(role);
    if (cached) return cached;
    const u = this.user(role);
    const res = await post('/auth/login', { user_id: u.id, pin: u.pin });
    expectOk(res);
    const t = expectSchema(LoginResponseSchema, res.body).token;
    this.tokens.set(role, t);
    return t;
  }

  table(label: string) {
    const t = this.data.tables.find((x) => x.label === label);
    if (!t) throw new Error(`no table ${label}`);
    return t;
  }

  item(nameStart: string) {
    const i = this.data.items.find((x) => x.name_en.startsWith(nameStart));
    if (!i) throw new Error(`no item ${nameStart}`);
    return i;
  }

  /** Customer phone scans table QR: returns session token + device id. */
  async join(label: string, deviceId = newDeviceId()): Promise<{ token: string; deviceId: string; sessionId: string | null }> {
    const t = this.table(label);
    const res = await post('/public/session/join', { table: label, qr_token: t.qr_token }, { deviceId });
    expectOk(res);
    return { token: res.body.session_token, deviceId, sessionId: res.body.session_id };
  }
}

/** Simple order line for a plain item (no variants). */
export const line = (itemId: string, qty = 1, extra: Record<string, unknown> = {}) => ({ item_id: itemId, qty, ...extra });

// ---------------- WebSocket ----------------
export interface WsClient {
  messages: { type: string; data?: unknown; [k: string]: unknown }[];
  waitFor(pred: (m: { type: string; data?: any }) => boolean, timeoutMs?: number): Promise<{ type: string; data?: any; at?: number; receivedAt?: number }>;
  send(o: unknown): void;
  close(): void;
  closed: Promise<{ code: number; reason: string }>;
}

export function openWs(query: Record<string, string> = {}): Promise<WsClient> {
  const url = BASE.replace(/^http/, 'ws') + '/ws' + (Object.keys(query).length ? '?' + new URLSearchParams(query).toString() : '');
  const ws = new WebSocket(url);
  const messages: WsClient['messages'] = [];
  const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw));
    // when this client got it (for delivery-time checks); not part of the server message
    Object.defineProperty(m, 'receivedAt', { value: Date.now(), enumerable: false });
    messages.push(m);
    for (const w of [...waiters]) {
      if (w.pred(m)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(m);
      }
    }
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => ws.on('close', (code, reason) => resolve({ code, reason: String(reason) })));
  const client: WsClient = {
    messages,
    waitFor(pred, timeoutMs = 2000) {
      const found = messages.find(pred);
      if (found) return Promise.resolve(found as never);
      return new Promise((resolve, reject) => {
        const w = { pred, resolve };
        waiters.push(w);
        setTimeout(() => {
          const i = waiters.indexOf(w);
          if (i >= 0) {
            waiters.splice(i, 1);
            reject(new Error(`WebSocket: no matching message within ${timeoutMs} ms. Got: ${messages.map((m) => m.type).join(', ')}`));
          }
        }, timeoutMs);
      });
    },
    send: (o) => ws.send(JSON.stringify(o)),
    close: () => ws.close(),
    closed,
  };
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve(client));
    ws.once('error', reject);
  });
}

/** Phase 2: a session closes when its bill is paid. Make the bill (no print) and pay it in cash. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function settle(sessionId: string, token: string): Promise<any> {
  const b = await post(`/sessions/${sessionId}/bill`, { print: false }, { token });
  expectOk(b);
  const p = await post(`/bills/${b.body.bill.id}/payments`, { method: 'cash', amount: b.body.bill.total }, { token });
  expectOk(p, 201);
  expect(p.body.completed).toBe(true);
  return p.body;
}
