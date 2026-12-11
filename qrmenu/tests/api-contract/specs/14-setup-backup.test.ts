/**
 * Phase 3: first-start setup wizard, backups and restore ("Backup aur doosre device par restore").
 * A backup made here is a plain .qrbackup file: the same bytes restore on any server that
 * passes these tests (Version B PC or Version A Android host).
 */
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { strToU8, unzipSync, zipSync } from 'fflate';
import sharp from 'sharp';
import {
  BACKUP_KEEP,
  BACKUP_NAME_RE,
  BackupManifestSchema,
  BackupResponseSchema,
  BackupsResponseSchema,
  ImageResponseSchema,
  LoginResponseSchema,
  MeResponseSchema,
  PrintersResponseSchema,
  RestoreResponseSchema,
  SetupResponseSchema,
  SetupStatusResponseSchema,
  SettingsResponseSchema,
} from '@qrmenu/shared';
import { api, BASE, del, expectError, expectOk, expectSchema, Fixture, get, line, post, put, reset } from '../lib/api';

const localServer = !process.env.API_BASE_URL;

const setupBody = {
  restaurant_name: 'Bismillah Tikka House',
  restaurant_name_ur: 'بسم اللہ تکہ ہاؤس',
  address: 'GT Road, Gujranwala',
  phone: '0300-7654321',
  tables: 6,
  owner_name: 'Malik Sahib',
  owner_pin: '4321',
  wifi_ssid: 'Bismillah-Guest',
  wifi_password: 'tikka2026',
  wifi_type: 'WPA',
  default_lang: 'ur',
  printers: [
    { name: 'Kitchen', connection: 'lan', address: '192.168.1.60', paper_width: 80, use_for: 'kitchen' },
    { name: 'Counter', connection: 'lan', address: '192.168.1.61', paper_width: 80, use_for: 'bill' },
  ],
};

describe('first-start setup wizard: GET/POST /setup', () => {
  it('fresh install: wizard needed; finishing it sets the restaurant, tables 1..N, Owner PIN, WiFi and printers', async () => {
    const fresh = await reset({ seed: 'fresh' });
    const status = expectSchema(SetupStatusResponseSchema, (await get('/setup')).body);
    expect(status).toEqual({ needed: true, allowed: true });

    // the default PIN is not accepted as the new Owner PIN
    expectError(await post('/setup', { ...setupBody, owner_pin: '1234' }), 'VALIDATION_ERROR');
    expectError(await post('/setup', { ...setupBody, tables: 0 }), 'VALIDATION_ERROR');
    expectError(await post('/setup', { ...setupBody, printers: [{ name: 'X', connection: 'lan', address: 'not an ip' }] }), 'VALIDATION_ERROR');

    const res = await post('/setup', setupBody);
    expectOk(res, 201);
    const done = expectSchema(SetupResponseSchema, res.body);
    expect(done.tables_created).toBe(6);
    expect(done.user).toMatchObject({ id: fresh.user('owner').id, name: 'Malik Sahib', role: 'owner' });

    // the returned token works and the PIN is no longer the default
    const me = await get('/auth/me', { token: done.token });
    expectOk(me);
    expect(expectSchema(MeResponseSchema, me.body)).toMatchObject({ pin_is_default: false });
    expectError(await post('/auth/login', { user_id: done.user.id, pin: '1234' }), 'INVALID_PIN');
    expectSchema(LoginResponseSchema, (await post('/auth/login', { user_id: done.user.id, pin: '4321' })).body);

    const tables = (await get('/tables', { token: done.token })).body.tables as { label: string }[];
    expect(tables.map((t) => t.label)).toEqual(['1', '2', '3', '4', '5', '6']);
    const settings = expectSchema(SettingsResponseSchema, (await get('/admin/settings', { token: done.token })).body).settings;
    expect(settings).toMatchObject({ restaurant_name: 'Bismillah Tikka House', restaurant_name_ur: 'بسم اللہ تکہ ہاؤس', wifi_ssid: 'Bismillah-Guest', wifi_password: 'tikka2026', default_lang: 'ur' });
    const printers = expectSchema(PrintersResponseSchema, (await get('/admin/printers', { token: done.token })).body).printers;
    expect(printers.map((p) => `${p.name}:${p.use_for}`).sort()).toEqual(['Counter:bill', 'Kitchen:kitchen']);
    expect((await get('/public/menu')).body.restaurant.name).toBe('Bismillah Tikka House');
    expect((await get('/public/menu')).body.categories).toEqual([]); // no sample menu asked

    // only once
    expect(expectSchema(SetupStatusResponseSchema, (await get('/setup')).body).needed).toBe(false);
    expectError(await post('/setup', setupBody), 'SETUP_DONE');
  });

  it('sample menu: a new restaurant can take its first order right after the wizard', async () => {
    await reset({ seed: 'fresh' });
    const done = expectSchema(SetupResponseSchema, (await post('/setup', { ...setupBody, printers: [], sample_menu: true })).body);
    const menu = (await get('/public/menu')).body;
    expect(menu.categories.length).toBeGreaterThanOrEqual(5);
    const tables = (await get('/admin/tables', { token: done.token })).body.tables as { id: string; label: string; qr_token: string }[];
    const t1 = tables.find((t) => t.label === '1')!;
    const join = await post('/public/session/join', { table: t1.label, qr_token: t1.qr_token });
    expectOk(join);
    const order = await post('/public/orders', { client_order_id: 'first-order-1', items: [line(menu.items[0].id, 1)] }, { token: join.body.session_token });
    expectOk(order, 201);
  });

  it('an install that is already in use (demo data) does not ask for the wizard', async () => {
    await reset();
    expect((await get('/setup')).body).toEqual({ needed: false, allowed: true });
    expectError(await post('/setup', setupBody), 'SETUP_DONE');
  });
});

/** a small real photo, so the backup carries uploads/ */
async function addPhoto(fx: Fixture): Promise<string> {
  const jpg = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#c0392b' } }).jpeg().toBuffer();
  const res = await api('POST', `/admin/items/${fx.item('Chicken Tikka').id}/image`, { token: await fx.token('manager'), raw: jpg, contentType: 'image/jpeg' });
  expectOk(res);
  return expectSchema(ImageResponseSchema, res.body).image_url;
}

async function placeOrder(fx: Fixture, table: string, item: string, qty = 1) {
  const o = await post('/orders', { table_id: fx.table(table).id, items: [line(fx.item(item).id, qty)] }, { token: await fx.token('waiter') });
  expectOk(o, 201);
  return o.body.order as { id: string };
}

const ordersCount = async (fx: Fixture) => ((await get('/orders?day=all', { token: await fx.token('owner') })).body.orders as unknown[]).length;

describe('backups: /admin/backups, /admin/backup', () => {
  let fx: Fixture;
  beforeEach(async () => {
    fx = await reset();
  });

  it('list, make now, download: a .qrbackup zip with manifest, database and photos', async () => {
    const owner = await fx.token('owner');
    const empty = expectSchema(BackupsResponseSchema, (await get('/admin/backups', { token: owner })).body);
    expect(empty).toMatchObject({ backups: [], keep: BACKUP_KEEP, auto_every_ms: 2 * 60 * 60 * 1000, last_backup_at: null, extra_folder: '' });
    expect(empty.folder.length).toBeGreaterThan(0);

    const photo = await addPhoto(fx);
    await placeOrder(fx, '1', 'Chicken Tikka', 2);

    const made = await post('/admin/backups', undefined, { token: owner });
    expectOk(made, 201);
    const b = expectSchema(BackupResponseSchema, made.body).backup;
    expect(b.name).toMatch(BACKUP_NAME_RE);
    expect(b.reason).toBe('manual');

    const dl = await get('/admin/backup', { token: owner });
    expectOk(dl);
    expect(Buffer.isBuffer(dl.body)).toBe(true);
    const name = /filename="([^"]+)"/.exec(dl.headers.get('content-disposition') ?? '')?.[1] ?? '';
    expect(name).toMatch(BACKUP_NAME_RE);
    const files = unzipSync(new Uint8Array(dl.body));
    const manifest = expectSchema(BackupManifestSchema, JSON.parse(Buffer.from(files['manifest.json']).toString('utf8')));
    expect(manifest).toMatchObject({ app: 'IronicXsoft QR Menu', format: 1, reason: 'manual', restaurant_name: 'City Cafe & Grill' });
    expect(manifest.counts.orders).toBe(1);
    expect(Buffer.from(files['qrmenu.db'].subarray(0, 15)).toString()).toBe('SQLite format 3');
    const photoPath = 'uploads/' + photo.split('?')[0].replace(/^\/uploads\//, '');
    expect(files[photoPath]?.length).toBeGreaterThan(100);

    const list = expectSchema(BackupsResponseSchema, (await get('/admin/backups', { token: owner })).body);
    expect(list.backups.map((x) => x.name).sort()).toEqual([b.name, name].sort());
    expect(list.last_backup_at).toBe(Math.max(...list.backups.map((x) => x.created_at)));

    const again = await get(`/admin/backups/${encodeURIComponent(b.name)}`, { token: owner });
    expectOk(again);
    expect(again.body.length).toBe(list.backups.find((x) => x.name === b.name)!.size);
    expectError(await get('/admin/backups/qrmenu-20260101-000000-manual.qrbackup', { token: owner }), 'NOT_FOUND');
    expectError(await get(`/admin/backups/${encodeURIComponent('../qrmenu.db')}`, { token: owner }), 'NOT_FOUND');
  });

  it('day close makes a backup', async () => {
    const cashier = await fx.token('cashier');
    expectOk(await post('/days/open', { opening_cash: 500000 }, { token: cashier }), 201);
    expectOk(await post('/days/close', { closing_cash: 500000, print: false }, { token: cashier }));
    const list = expectSchema(BackupsResponseSchema, (await get('/admin/backups', { token: await fx.token('owner') })).body);
    expect(list.backups.map((x) => x.reason)).toContain('day-close');
  });

  it('extra folder: must be a full path we can write to; every backup is copied there', async () => {
    const owner = await fx.token('owner');
    expectError(await put('/admin/backups/folder', { extra_folder: 'relative/folder' }, { token: owner }), 'BACKUP_FOLDER');
    const cleared = await put('/admin/backups/folder', { extra_folder: '' }, { token: owner });
    expectOk(cleared);
    expect(expectSchema(BackupsResponseSchema, cleared.body).extra_folder).toBe('');
    if (!localServer) return; // a folder on this test machine means nothing to a remote server
    const dir = mkdtempSync(join(tmpdir(), 'qrmenu-usb-'));
    try {
      const set = expectSchema(BackupsResponseSchema, (await put('/admin/backups/folder', { extra_folder: dir }, { token: owner })).body);
      expect(set).toMatchObject({ extra_folder: dir, extra_error: null });
      const b = expectSchema(BackupResponseSchema, (await post('/admin/backups', undefined, { token: owner })).body).backup;
      expect(readdirSync(dir)).toContain(b.name);
      expectOk(await put('/admin/backups/folder', { extra_folder: '' }, { token: owner }));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('restore: POST /admin/restore, POST /admin/backups/:name/restore', () => {
  it('restore brings back orders, settings and photos; the replaced data is kept as a backup and can be restored too', async () => {
    const fx = await reset();
    const owner = await fx.token('owner');
    const photo = await addPhoto(fx);
    await placeOrder(fx, '1', 'Chicken Tikka', 2);
    await placeOrder(fx, '2', 'Zinger Burger');
    const backup = (await get('/admin/backup', { token: owner })).body as Buffer;

    // life goes on: more orders, a new name, the photo is removed
    await placeOrder(fx, '3', 'Kheer', 3);
    expectOk(await put('/admin/settings', { restaurant_name: 'Changed Name' }, { token: owner }));
    expectOk(await del(`/admin/items/${fx.item('Chicken Tikka').id}/image`, { token: await fx.token('manager') }));
    expect(await ordersCount(fx)).toBe(3);

    const res = await api('POST', '/admin/restore', { token: owner, raw: backup, contentType: 'application/octet-stream' });
    expectOk(res);
    const r = expectSchema(RestoreResponseSchema, res.body);
    expect(r.restored.counts.orders).toBe(2);
    expect(r.safety_backup).toMatch(/-before-restore\.qrbackup$/);

    // same users as before, so the Owner stays logged in
    expect(await ordersCount(fx)).toBe(2);
    expect(expectSchema(SettingsResponseSchema, (await get('/admin/settings', { token: owner })).body).settings.restaurant_name).toBe('City Cafe & Grill');
    const photoRes = await fetch(BASE + photo);
    expect(photoRes.status).toBe(200);
    expect((await photoRes.arrayBuffer()).byteLength).toBeGreaterThan(100);
    const list = expectSchema(BackupsResponseSchema, (await get('/admin/backups', { token: owner })).body);
    expect(list.backups.map((b) => b.name)).toContain(r.safety_backup);

    // undo: restore the safety backup by name
    const undo = await post(`/admin/backups/${encodeURIComponent(r.safety_backup)}/restore`, undefined, { token: owner });
    expectOk(undo);
    expect(expectSchema(RestoreResponseSchema, undo.body).restored.counts.orders).toBe(3);
    expect(await ordersCount(fx)).toBe(3);
    expect(expectSchema(SettingsResponseSchema, (await get('/admin/settings', { token: owner })).body).settings.restaurant_name).toBe('Changed Name');

    // the restored server keeps taking orders
    await placeOrder(fx, '4', 'Doodh Patti Chai');
    expect(await ordersCount(fx)).toBe(4);
  });

  it('restore on "another device": a wiped server gets everything back, staff log in with their old PINs', async () => {
    let fx = await reset();
    await placeOrder(fx, '5', 'Chicken Tikka');
    const backup = (await get('/admin/backup', { token: await fx.token('owner') })).body as Buffer;
    const oldOwner = fx.user('owner');

    // a brand-new install: only the default Owner, wizard not done
    fx = await reset({ seed: 'fresh' });
    const login = expectSchema(LoginResponseSchema, (await post('/auth/login', { user_id: fx.user('owner').id, pin: '1234' })).body);
    const res = await api('POST', '/admin/restore', { token: login.token, raw: backup });
    expectOk(res);
    // the new install's users are gone: its token no longer works
    expectError(await get('/admin/backups', { token: login.token }), 'UNAUTHORIZED');
    const back = expectSchema(LoginResponseSchema, (await post('/auth/login', { user_id: oldOwner.id, pin: oldOwner.pin })).body);
    expect(((await get('/orders?day=all', { token: back.token })).body.orders as unknown[]).length).toBe(1);
    expect((await get('/setup')).body.needed).toBe(false);
  });

  it('refuses files that are not a good backup, and keeps the data as it was', async () => {
    const fx = await reset();
    const owner = await fx.token('owner');
    await placeOrder(fx, '1', 'Kheer');
    const good = new Uint8Array((await get('/admin/backup', { token: owner })).body as Buffer);
    const files = unzipSync(good);
    const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'));
    const restore = (bytes: Uint8Array) => api('POST', '/admin/restore', { token: owner, raw: Buffer.from(bytes) });

    expectError(await restore(strToU8('hello, not a zip')), 'BACKUP_INVALID');
    expectError(await restore(good.subarray(0, Math.floor(good.length / 2))), 'BACKUP_INVALID');
    expectError(await restore(zipSync({ 'notes.txt': strToU8('x') })), 'BACKUP_INVALID');
    expectError(await restore(zipSync({ 'manifest.json': files['manifest.json'], 'qrmenu.db': strToU8('not sqlite') })), 'BACKUP_INVALID');
    expectError(await restore(zipSync({ ...files, 'manifest.json': strToU8(JSON.stringify({ ...manifest, schema_version: 999 })) })), 'BACKUP_TOO_NEW');
    expectError(await restore(zipSync({ ...files, 'uploads/../../evil.txt': strToU8('x') })), 'BACKUP_INVALID');
    expectError(await api('POST', '/admin/restore', { token: owner, body: { file: 'x' } }), 'UNSUPPORTED_MEDIA_TYPE');
    expectError(await post('/admin/backups/qrmenu-20260101-000000-manual.qrbackup/restore', undefined, { token: owner }), 'NOT_FOUND');

    expect(await ordersCount(fx)).toBe(1);
    expectOk(await get('/admin/settings', { token: owner }));
  });
});
