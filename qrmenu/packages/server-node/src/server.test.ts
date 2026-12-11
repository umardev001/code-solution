import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { hashPin, signToken, verifyPin, verifyToken } from './auth.js';
import { Clock } from './clock.js';
import { migrate, openDatabase, schemaVersion } from './db.js';
import { ApiError } from './errors.js';
import { Hub } from './hub.js';
import { LATEST_SCHEMA_VERSION } from './migrations.js';
import { createServer } from './app.js';
import { seedDemo, wipeData } from './seed.js';

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), 'qrmenu-unit-'));
  dirs.push(d);
  return d;
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('database', () => {
  it('migrates a fresh database to the latest version with every Section 6 table', () => {
    const db = openDatabase(':memory:');
    expect(schemaVersion(db)).toBe(LATEST_SCHEMA_VERSION);
    const tables = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map((t) => t.name);
    for (const t of ['settings', 'users', 'tables', 'table_sessions', 'categories', 'items', 'item_variants', 'item_addons', 'orders', 'order_items', 'bills', 'payments', 'call_requests', 'printers', 'business_days', 'audit_log', 'devices', 'print_jobs']) {
      expect(tables).toContain(t);
    }
    const idx = (db.prepare(`SELECT name FROM sqlite_master WHERE type = 'index'`).all() as { name: string }[]).map((t) => t.name);
    for (const i of ['orders_session', 'orders_status', 'orders_business_day', 'order_items_order', 'items_category', 'payments_bill']) expect(idx).toContain(i);
    db.close();
  });

  it('running migrations again is a no-op (update keeps data)', () => {
    const dir = tmp();
    const db = openDatabase(dir);
    db.prepare(`UPDATE settings SET restaurant_name = 'Keep me'`).run();
    db.close();
    const db2 = new Database(join(dir, 'qrmenu.db'));
    expect(migrate(db2)).toBe(LATEST_SCHEMA_VERSION);
    expect((db2.prepare('SELECT restaurant_name FROM settings').get() as { restaurant_name: string }).restaurant_name).toBe('Keep me');
    expect(db2.pragma('journal_mode', { simple: true })).toBe('wal');
    db2.close();
  });

  it('settings has exactly one row', () => {
    const db = openDatabase(':memory:');
    expect(() => db.prepare('INSERT INTO settings (id) VALUES (2)').run()).toThrow();
    db.close();
  });
});

describe('auth', () => {
  it('PIN hash is salted scrypt and verifies', () => {
    const h1 = hashPin('1234');
    const h2 = hashPin('1234');
    expect(h1).not.toBe(h2);
    expect(h1).not.toContain('1234$');
    expect(h1.startsWith('scrypt$')).toBe(true);
    expect(verifyPin('1234', h1)).toBe(true);
    expect(verifyPin('1235', h1)).toBe(false);
    expect(verifyPin('1234', 'garbage')).toBe(false);
  });

  it('tokens are signed, tamper-proof and expire', () => {
    const secret = Buffer.alloc(32, 7);
    const now = 1_000_000;
    const t = signToken(secret, { typ: 'staff', uid: 'u1', role: 'waiter', tv: 1, iat: now, exp: now + 1000 });
    expect(verifyToken(secret, t, now + 10)).toMatchObject({ uid: 'u1', role: 'waiter' });
    const [v, body, sig] = t.split('.');
    const forged = Buffer.from(JSON.stringify({ typ: 'staff', uid: 'u1', role: 'owner', tv: 1, iat: now, exp: now + 1000 })).toString('base64url');
    expect(() => verifyToken(secret, `${v}.${forged}.${sig}`, now)).toThrow(ApiError);
    expect(() => verifyToken(Buffer.alloc(32, 8), t, now)).toThrow(ApiError);
    try {
      verifyToken(secret, t, now + 2000);
      expect.unreachable();
    } catch (e) {
      expect((e as ApiError).code).toBe('TOKEN_EXPIRED');
    }
    expect(body.length).toBeGreaterThan(10);
  });
});

describe('hub routing', () => {
  function fakeWs() {
    const sent: string[] = [];
    return { sent, ws: { readyState: 1, send: (s: string) => sent.push(s), ping() {}, terminate() {} } };
  }
  it('sends order events to staff roles and the right customer session only', () => {
    const hub = new Hub(new Clock());
    const k = fakeWs();
    const c1 = fakeWs();
    const c2 = fakeWs();
    const p = fakeWs();
    const add = (f: ReturnType<typeof fakeWs>, kind: 'staff' | 'customer' | 'public', role: 'kitchen' | null, sid: string | null) =>
      hub.add({ ws: f.ws as never, kind, role, userId: null, sessionId: sid, deviceId: null, channels: Hub.channelsFor(kind, role, sid), alive: true, exp: null });
    add(k, 'staff', 'kitchen', null);
    add(c1, 'customer', null, 'S1');
    add(c2, 'customer', null, 'S2');
    add(p, 'public', null, null);
    hub.emit('order.created', { secret: 'staff' }, { sessionId: 'S1', customerData: { public: true } });
    expect(k.sent).toHaveLength(1);
    expect(JSON.parse(k.sent[0]).data).toEqual({ secret: 'staff' });
    expect(c1.sent).toHaveLength(1);
    expect(JSON.parse(c1.sent[0]).data).toEqual({ public: true });
    expect(c2.sent).toHaveLength(0);
    expect(p.sent).toHaveLength(0);
    hub.emit('call.created', {});
    expect(k.sent).toHaveLength(1); // kitchen does not get call alerts
    hub.emit('menu.updated', { reason: 'availability' });
    expect([k.sent.length, c1.sent.length, c2.sent.length, p.sent.length]).toEqual([2, 2, 1, 1]);
  });
});

describe('server data survives a hard stop (power-cut style)', () => {
  it('committed orders are on disk after reopening', async () => {
    const dir = tmp();
    const s = await createServer({ dataDir: dir, port: 0, testApi: true, logger: false, webDir: null });
    wipeData(s.ctx);
    const fx = seedDemo(s.ctx);
    const port = await s.listen();
    const base = `http://127.0.0.1:${port}/api/v1`;
    const joined = await (await fetch(`${base}/public/session/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ table: '1', qr_token: fx.tables[0].qr_token }) })).json();
    const res = await fetch(`${base}/public/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${joined.session_token}` },
      body: JSON.stringify({ items: [{ item_id: fx.items[0].id, qty: 2 }] }),
    });
    expect(res.status).toBe(201);
    // simulate a crash: no checkpoint, no clean close of the DB file
    await s.app.close();
    const db = new Database(join(dir, 'qrmenu.db'), { readonly: true });
    const n = (db.prepare('SELECT COUNT(*) n FROM orders').get() as { n: number }).n;
    expect(n).toBe(1);
    db.close();
    s.db.close();
  });
});

describe('web UI serving (offline, from the built packages/web/dist)', () => {
  it('serves hashed assets as immutable, index.html as no-cache, and falls back to index.html for app routes', async () => {
    const dir = tmp();
    const web = tmp();
    mkdirSync(join(web, 'assets'));
    writeFileSync(join(web, 'index.html'), '<!doctype html><title>QR</title>');
    writeFileSync(join(web, 'assets', 'index-abc123.js'), 'console.log(1)');
    writeFileSync(join(web, 'assets', 'poppins-latin-400-normal-x.woff2'), 'font');
    const s = await createServer({ dataDir: dir, port: 0, logger: false, webDir: web });
    const port = await s.listen();
    const base = `http://127.0.0.1:${port}`;
    try {
      const js = await fetch(`${base}/assets/index-abc123.js`);
      expect(js.status).toBe(200);
      expect(js.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
      const font = await fetch(`${base}/assets/poppins-latin-400-normal-x.woff2`);
      expect(font.status).toBe(200);
      for (const route of ['/t/5?k=abc', '/kitchen', '/admin/menu']) {
        const page = await fetch(base + route);
        expect(page.status).toBe(200);
        expect(page.headers.get('content-type')).toContain('text/html');
        expect(page.headers.get('cache-control')).toBe('no-cache');
        expect(await page.text()).toContain('<title>QR</title>');
      }
      const api404 = await fetch(`${base}/api/v1/nope`);
      expect(api404.status).toBe(404);
      expect((await api404.json()).error.code).toBe('NOT_FOUND');
      // no directory listing / path escape
      for (const evil of ['/assets/..%2f..%2fetc%2fpasswd', '/..%2f..%2f..%2fetc%2fpasswd', '/assets/%2e%2e/%2e%2e/etc/passwd']) {
        const body = await (await fetch(base + evil)).text();
        expect(body).not.toContain('root:');
      }
    } finally {
      await s.close();
    }
  });
});
