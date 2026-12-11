import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { hashPin, signToken, verifyPin, verifyToken } from './auth.js';
import { Clock } from './clock.js';
import { migrate, openDatabase, schemaVersion } from './db.js';
import { ApiError } from './errors.js';
import { Hub } from './hub.js';
import { LATEST_SCHEMA_VERSION, MIGRATIONS } from './migrations.js';
import { buildKotSlip, buildTestSlip, type SlipDoc } from '@qrmenu/shared';
import { encodeJob, paperStatus, parseJob, rasterCommands } from './print/escpos.js';
import { renderSlip } from './print/render.js';
import { parseLanAddress, PrintError, sendToPrinter } from './print/transport.js';
import { APP_VERSION_FILE, PORT_FILE, createServer } from './app.js';
import { createServer as createNetServer, type AddressInfo } from 'node:net';
import { seedDemo, wipeData } from './seed.js';
import { backupsDir, inspectBackup, listBackupFiles, rotateBackups, runAutoBackup, writeBackupFile } from './backup.js';
import { isServerDevice } from './routes/system.js';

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
    const joined = (await (await fetch(`${base}/public/session/join`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ table: '1', qr_token: fx.tables[0].qr_token }) })).json()) as { session_token: string };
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
      for (const route of ['/', '/t/5?k=abc', '/kitchen', '/admin/menu', '/setup']) {
        const page = await fetch(base + route);
        expect(page.status).toBe(200);
        expect(page.headers.get('content-type')).toContain('text/html');
        expect(page.headers.get('cache-control')).toBe('no-cache');
        expect(await page.text()).toContain('<title>QR</title>');
      }
      const api404 = await fetch(`${base}/api/v1/nope`);
      expect(api404.status).toBe(404);
      expect(((await api404.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND');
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

describe('migration v1 -> v2 (Phase 2 update over a Phase 1 install)', () => {
  it('keeps every row and adds the billing and printing columns with safe defaults', () => {
    const dir = tmp();
    const file = join(dir, 'qrmenu.db');
    const v1 = new Database(file);
    v1.exec(MIGRATIONS[0].sql);
    v1.pragma('user_version = 1');
    v1.prepare(`UPDATE settings SET restaurant_name = 'Phase 1 Cafe', tax_rate_bp = 1600`).run();
    v1.prepare(`INSERT INTO printers (id, name, connection, address, paper_width, use_for) VALUES ('p1', 'Kitchen', 'lan', '192.168.1.50', 80, 'kitchen')`).run();
    v1.prepare(`INSERT INTO categories (id, name_en, name_ur, sort, active, created_at, updated_at) VALUES ('c1', 'BBQ', '', 1, 1, 1, 1)`).run();
    v1.close();

    const db = openDatabase(dir);
    expect(schemaVersion(db)).toBe(LATEST_SCHEMA_VERSION);
    expect(db.prepare('SELECT restaurant_name, tax_rate_bp, slip_lang FROM settings').get()).toEqual({ restaurant_name: 'Phase 1 Cafe', tax_rate_bp: 1600, slip_lang: 'both' });
    expect(db.prepare('SELECT name, address, open_drawer, deleted_at, last_error FROM printers').get()).toEqual({ name: 'Kitchen', address: '192.168.1.50', open_drawer: 0, deleted_at: null, last_error: null });
    expect((db.prepare('SELECT COUNT(*) n FROM categories').get() as { n: number }).n).toBe(1);
    const billCols = (db.prepare(`PRAGMA table_info(bills)`).all() as { name: string }[]).map((c) => c.name);
    for (const c of ['business_day_id', 'lines_json', 'rates_json', 'order_ids_json', 'void_reason', 'discount_by']) expect(billCols).toContain(c);
    const jobCols = (db.prepare(`PRAGMA table_info(print_jobs)`).all() as { name: string }[]).map((c) => c.name);
    for (const c of ['next_attempt_at', 'ref_type', 'ref_id', 'printed_at', 'title']) expect(jobCols).toContain(c);
    db.close();
  });
});

describe('slip raster (Section 12: image printing, 58 mm = 384 dots, 80 mm = 576 dots)', () => {
  const test = (paper: 58 | 80): SlipDoc => buildTestSlip({ paper, printer_name: 'Kitchen', connection: 'lan', address: '192.168.1.50', restaurant_name: 'Lahori Grill', at: 0, utc_offset_minutes: 300 });

  it('renders English and Urdu to a 1-bit bitmap at the paper width', async () => {
    for (const paper of [58, 80] as const) {
      const bmp = await renderSlip(test(paper));
      expect(bmp.width).toBe(paper === 58 ? 384 : 576);
      expect(bmp.height).toBeGreaterThan(200);
      expect(bmp.data.length).toBe(bmp.width * bmp.height);
      const black = bmp.data.reduce((s, v) => s + v, 0);
      expect(black).toBeGreaterThan(1000);
      expect(black).toBeLessThan(bmp.data.length / 2);
    }
  });

  it('Urdu-only text is drawn (Nastaliq font is bundled, no system font needed)', async () => {
    const kot = buildKotSlip({
      paper: 80,
      lang: 'ur',
      order: { day_no: 1, table_label: '1', type: 'dine_in', source: 'qr', created_by_name: null, created_at: 0, note: '', is_addon: false },
      items: [{ id: 'x', item_id: 'i', name_en: 'Kheer', name_ur: 'کھیر', variant: null, addons: [], unit_price: 1, qty: 1, note: 'کم میٹھا', line_total: 1, cancelled: false, cancel_reason: null, station: '', ready_at: null }],
      printer_name: 'K',
      utc_offset_minutes: 0,
    });
    const onlyUrdu: SlipDoc = { ...kot, blocks: kot.blocks.filter((b) => b.t === 'text' && /[؀-ۿ]/.test(b.text) && !/[A-Za-z]/.test(b.text)) };
    expect(onlyUrdu.blocks.length).toBeGreaterThan(0);
    const bmp = await renderSlip(onlyUrdu);
    expect(bmp.data.reduce((s, v) => s + v, 0)).toBeGreaterThan(200);
  });

  it('ESC/POS: init, GS v 0 bands of width/8 bytes, feed + cut, drawer pulse', async () => {
    const bmp = await renderSlip(test(58));
    const raster = rasterCommands(bmp);
    const bands = Math.ceil(bmp.height / 240);
    expect(raster.length).toBe(bands * 8 + (384 / 8) * bmp.height);
    const job = encodeJob(bmp, { cut: true, drawer: true });
    expect([...job.subarray(0, 2)]).toEqual([0x1b, 0x40]);
    expect(parseJob(job)).toEqual({ width: 384, height: bmp.height, cut: true, drawer: true });
    expect(parseJob(encodeJob(bmp, { cut: false, drawer: false }))).toMatchObject({ cut: false, drawer: false });
  });

  it('reads the paper sensor reply', () => {
    expect(paperStatus(0x12)).toBe('ok');
    expect(paperStatus(0x1e)).toBe('near_end');
    expect(paperStatus(0x72)).toBe('out');
  });
});

describe('printer transports', () => {
  it('USB device path gets the raw bytes; Bluetooth on the PC fails for good (not retried)', async () => {
    const dev = join(tmp(), 'lp0');
    writeFileSync(dev, '');
    const data = Buffer.from([0x1b, 0x40, 0x41, 0x42]);
    await sendToPrinter({ connection: 'usb', address: dev }, data);
    await sendToPrinter({ connection: 'usb', address: dev }, data);
    expect(readFileSync(dev).equals(Buffer.concat([data, data]))).toBe(true);
    const bt = await sendToPrinter({ connection: 'bluetooth', address: '00:11:22:AA:BB:CC' }, data).catch((e) => e);
    expect(bt).toBeInstanceOf(PrintError);
    expect((bt as PrintError).permanent).toBe(true);
  });

  it('LAN address defaults to port 9100; a refused connection is a temporary error', async () => {
    expect(parseLanAddress('192.168.1.50')).toEqual({ host: '192.168.1.50', port: 9100 });
    expect(parseLanAddress('printer.local:9101')).toEqual({ host: 'printer.local', port: 9101 });
    expect(() => parseLanAddress('bad address')).toThrow(PrintError);
    const err = await sendToPrinter({ connection: 'lan', address: '127.0.0.1:1' }, Buffer.from([0]), { connectTimeoutMs: 1000 }).catch((e) => e);
    expect(err).toBeInstanceOf(PrintError);
    expect((err as PrintError).permanent).toBe(false);
  });
});

describe('audit log (Section 15: cancel needs a reason and an audit entry)', () => {
  it('order cancel, discount, bill void and payment are written with who, what and why', async () => {
    const s = await createServer({ inMemory: true, port: 0, testApi: false, logger: false, webDir: null });
    try {
      wipeData(s.ctx);
      const fx = seedDemo(s.ctx);
      const login = async (role: string) => {
        const u = fx.users.find((x) => x.role === role)!;
        const r = await s.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { user_id: u.id, pin: u.pin } });
        return { authorization: `Bearer ${r.json().token}`, id: u.id };
      };
      const cashier = await login('cashier');
      const manager = await login('manager');
      const order = (await s.app.inject({ method: 'POST', url: '/api/v1/orders', headers: cashier, payload: { table_id: fx.tables[0].id, items: [{ item_id: fx.items[0].id, qty: 2 }] } })).json().order;
      const second = (await s.app.inject({ method: 'POST', url: '/api/v1/orders', headers: cashier, payload: { table_id: fx.tables[0].id, items: [{ item_id: fx.items[1].id, qty: 1 }] } })).json().order;
      const noReason = await s.app.inject({ method: 'POST', url: `/api/v1/orders/${second.id}/cancel`, headers: cashier, payload: {} });
      expect(noReason.statusCode).toBe(400);
      expect((await s.app.inject({ method: 'POST', url: `/api/v1/orders/${second.id}/cancel`, headers: cashier, payload: { reason: 'customer left' } })).statusCode).toBe(200);
      const b1 = (await s.app.inject({ method: 'POST', url: `/api/v1/sessions/${order.session_id}/bill`, headers: cashier, payload: { print: false } })).json().bill;
      expect((await s.app.inject({ method: 'POST', url: `/api/v1/bills/${b1.id}/void`, headers: manager, payload: { reason: 'wrong table' } })).statusCode).toBe(200);
      const b2 = (await s.app.inject({ method: 'POST', url: `/api/v1/sessions/${order.session_id}/bill`, headers: cashier, payload: { print: false, discount: { type: 'percent', value: 1000 }, discount_reason: 'regular' } })).json().bill;
      expect((await s.app.inject({ method: 'POST', url: `/api/v1/bills/${b2.id}/payments`, headers: cashier, payload: { method: 'cash', amount: b2.total } })).statusCode).toBe(201);

      const rows = s.db.prepare('SELECT user_id, action, entity_id, details_json FROM audit_log ORDER BY at, rowid').all() as { user_id: string; action: string; entity_id: string; details_json: string }[];
      const find = (action: string) => rows.filter((r) => r.action === action).map((r) => ({ user_id: r.user_id, entity_id: r.entity_id, ...JSON.parse(r.details_json) }));
      expect(find('order.cancel')).toEqual([expect.objectContaining({ user_id: cashier.id, entity_id: second.id, reason: 'customer left' })]);
      expect(find('bill.void')).toEqual([expect.objectContaining({ user_id: manager.id, entity_id: b1.id, reason: 'wrong table' })]);
      expect(find('bill.discount')).toEqual([expect.objectContaining({ user_id: cashier.id, entity_id: b2.id })]);
      expect(find('bill.discount')[0]).toMatchObject({ reason: 'regular' });
      expect(find('payment.add')).toEqual([expect.objectContaining({ method: 'cash', amount: b2.total })]);
      expect(find('bill.paid')).toHaveLength(1);
    } finally {
      await s.close();
    }
  });
});

describe('backups (Phase 3, spec Section 9)', () => {
  it('an update over an old install backs up the data before migrating, and marks the wizard as done', async () => {
    const dir = tmp();
    const v2 = new Database(join(dir, 'qrmenu.db'));
    for (const m of MIGRATIONS.filter((x) => x.version <= 2)) v2.exec(m.sql);
    v2.pragma('user_version = 2');
    v2.prepare(`UPDATE settings SET restaurant_name = 'Phase 2 Cafe'`).run();
    v2.prepare(`INSERT INTO tables (id, label, area, seats, qr_token, status, sort, created_at) VALUES ('t1', '1', '', 4, 'tok', 'free', 1, 1)`).run();
    v2.close();
    mkdirSync(join(dir, 'uploads', 'items'), { recursive: true });
    writeFileSync(join(dir, 'uploads', 'items', 'x.webp'), Buffer.alloc(500, 7));

    const s = await createServer({ dataDir: dir, inMemory: false, logger: false, webDir: null, port: 0 });
    try {
      const files = listBackupFiles(backupsDir(dir));
      expect(files.map((f) => f.reason)).toEqual(['before-update']);
      const b = inspectBackup(readFileSync(join(backupsDir(dir), files[0].name)));
      expect(b.manifest).toMatchObject({ schema_version: 2, restaurant_name: 'Phase 2 Cafe', reason: 'before-update' });
      expect(b.uploads.get('items/x.webp')?.length).toBe(500);
      expect(schemaVersion(s.db)).toBe(LATEST_SCHEMA_VERSION);
      expect(s.db.prepare('SELECT setup_done, restaurant_name FROM settings').get()).toEqual({ setup_done: 1, restaurant_name: 'Phase 2 Cafe' });
    } finally {
      await s.close();
    }
    // starting again: nothing to migrate, no new backup
    const again = await createServer({ dataDir: dir, logger: false, webDir: null, port: 0 });
    await again.close();
    expect(listBackupFiles(backupsDir(dir))).toHaveLength(1);
  });

  it('a new app version over the same database (installer update) also backs up first, once', async () => {
    const dir = tmp();
    const first = await createServer({ dataDir: dir, logger: false, webDir: null, port: 0, version: '1.0.0' });
    await first.close();
    expect(readFileSync(join(dir, APP_VERSION_FILE), 'utf8').trim()).toBe('1.0.0');
    expect(listBackupFiles(backupsDir(dir))).toHaveLength(0); // a brand-new install has nothing to protect

    const same = await createServer({ dataDir: dir, logger: false, webDir: null, port: 0, version: '1.0.0' });
    await same.close();
    expect(listBackupFiles(backupsDir(dir))).toHaveLength(0);

    const updated = await createServer({ dataDir: dir, logger: false, webDir: null, port: 0, version: '1.1.0' });
    await updated.close();
    const files = listBackupFiles(backupsDir(dir));
    expect(files.map((f) => f.reason)).toEqual(['before-update']);
    expect(inspectBackup(readFileSync(join(backupsDir(dir), files[0].name))).manifest.app_version).toBe('1.0.0');
    expect(readFileSync(join(dir, APP_VERSION_FILE), 'utf8').trim()).toBe('1.1.0');

    const again = await createServer({ dataDir: dir, logger: false, webDir: null, port: 0, version: '1.1.0' });
    await again.close();
    expect(listBackupFiles(backupsDir(dir))).toHaveLength(1);
  });

  it("'auto' port keeps the port the QR cards were printed with", async () => {
    const dir = tmp();
    const probe = createNetServer();
    await new Promise<void>((r) => probe.listen(0, '127.0.0.1', () => r()));
    const free = (probe.address() as AddressInfo).port;
    await new Promise<void>((r) => probe.close(() => r()));
    writeFileSync(join(dir, PORT_FILE), `${free}\n`);
    const s = await createServer({ dataDir: dir, logger: false, webDir: null, port: 'auto', host: '127.0.0.1' });
    try {
      expect(await s.listen()).toBe(free);
      expect(readFileSync(join(dir, PORT_FILE), 'utf8').trim()).toBe(String(free));
    } finally {
      await s.close();
    }
  });

  it('refuses to open a database from a newer version (no silent downgrade)', async () => {
    const dir = tmp();
    const db = openDatabase(dir);
    db.pragma('user_version = 99');
    db.close();
    await expect(createServer({ dataDir: dir, logger: false, webDir: null, port: 0 })).rejects.toThrow(/newer QR Menu/);
  });

  it('automatic backup every 2 hours, only when something changed; the last 30 are kept', async () => {
    const dir = tmp();
    const s = await createServer({ dataDir: dir, logger: false, webDir: null, port: 0 });
    try {
      const ctx = s.ctx;
      expect(runAutoBackup(ctx)).toBeNull(); // empty install: nothing to keep yet
      seedDemo(ctx);
      const first = runAutoBackup(ctx);
      expect(first?.reason).toBe('auto');
      expect(runAutoBackup(ctx)).toBeNull(); // too soon
      ctx.clock.advance(2 * 60 * 60 * 1000 + 1000);
      expect(runAutoBackup(ctx)).toBeNull(); // 2 hours, but nothing changed
      ctx.db.prepare(`UPDATE settings SET phone = '0300-0000000'`).run();
      expect(runAutoBackup(ctx)?.reason).toBe('auto');

      for (let i = 0; i < 35; i++) writeBackupFile({ db: ctx.db, dataDir: dir, uploadsDir: ctx.uploadsDir, now: ctx.clock.now(), appVersion: 'test' }, 'manual');
      const kept = listBackupFiles(backupsDir(dir));
      expect(kept).toHaveLength(30);
      expect(new Set(kept.map((k) => k.name)).size).toBe(30);
      // only our own files are ever deleted
      writeFileSync(join(backupsDir(dir), 'my-notes.txt'), 'keep');
      rotateBackups(backupsDir(dir), 5);
      expect(listBackupFiles(backupsDir(dir))).toHaveLength(5);
      expect(existsSync(join(backupsDir(dir), 'my-notes.txt'))).toBe(true);
      expect(readdirSync(backupsDir(dir)).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    } finally {
      await s.close();
    }
  });

  it('the setup wizard only answers the server device itself', () => {
    expect(isServerDevice('127.0.0.1')).toBe(true);
    expect(isServerDevice('::1')).toBe(true);
    expect(isServerDevice('::ffff:127.0.0.1')).toBe(true);
    expect(isServerDevice('203.0.113.77')).toBe(false);
  });

  it('restore works on an in-memory server too (same code path as the Android-style memory DB)', async () => {
    const dir = tmp();
    const s = await createServer({ dataDir: dir, inMemory: true, logger: false, webDir: null, port: 0 });
    try {
      seedDemo(s.ctx);
      const login = await s.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { user_id: (s.db.prepare(`SELECT id FROM users WHERE role='owner'`).get() as { id: string }).id, pin: '1234' } });
      const token = (login.json() as { token: string }).token;
      const dl = await s.app.inject({ method: 'GET', url: '/api/v1/admin/backup', headers: { authorization: `Bearer ${token}` } });
      expect(dl.statusCode).toBe(200);
      s.db.exec('DELETE FROM item_addons; DELETE FROM item_variants; DELETE FROM items;');
      expect((s.db.prepare('SELECT COUNT(*) n FROM items').get() as { n: number }).n).toBe(0);
      const r = await s.app.inject({ method: 'POST', url: '/api/v1/admin/restore', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/octet-stream' }, payload: dl.rawPayload });
      expect(r.statusCode, r.body).toBe(200);
      expect((s.db.prepare('SELECT COUNT(*) n FROM items').get() as { n: number }).n).toBeGreaterThan(5);
    } finally {
      await s.close();
    }
  });
});

describe('error log (Phase 6 support page)', () => {
  it('keeps errors across a restart in <data>/logs/errors.jsonl and rotates at 1 MB', async () => {
    const { ErrorLog } = await import('./errorlog.js');
    const dir = tmp();
    const a = new ErrorLog(dir);
    a.add('GET /api/v1/orders', new TypeError('boom'), 'error', 1000);
    a.add('print', 'paper out', 'warn', 2000);
    const b = new ErrorLog(dir);
    expect(b.newest(5).map((e) => [e.where, e.level, e.message.split(' (at')[0]])).toEqual([
      ['print', 'warn', 'paper out'],
      ['GET /api/v1/orders', 'error', 'TypeError: boom'],
    ]);
    // the place in our code is kept, without the PC's folder names
    expect(b.newest(5)[1].message).toMatch(/\(at src\/server\.test\.ts:\d+\)$/);
    // a long message is cut; the file is moved aside at 1 MB
    const big = 'x'.repeat(5000);
    for (let i = 0; i < 260; i++) b.add('test', big, 'error', 3000 + i);
    expect(b.entries.length).toBe(200);
    expect(b.entries[0].message.length).toBe(500);
    for (let i = 0; i < 2100; i++) b.add('test', big);
    const files = b.files().map((f) => f.name).sort();
    expect(files).toEqual(['errors.1.jsonl', 'errors.jsonl']);
    for (const f of b.files()) expect(f.data.length).toBeLessThan(1.1 * 1024 * 1024);
    // a broken file never stops the server
    writeFileSync(join(dir, 'logs', 'errors.jsonl'), 'not json\n');
    expect(new ErrorLog(dir).entries).toEqual([]);
  });

  it('an in-memory server (tests) writes no file', async () => {
    const { ErrorLog } = await import('./errorlog.js');
    const log = new ErrorLog(null);
    log.add('x', 'y');
    expect(log.files()).toEqual([]);
    expect(log.newest(1)[0].message).toBe('y');
  });
});
