import { beforeAll, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import {
  AddonResponseSchema,
  AdminTableResponseSchema,
  AdminTablesResponseSchema,
  CategoriesResponseSchema,
  CategoryResponseSchema,
  ImageResponseSchema,
  ItemResponseSchema,
  ItemsResponseSchema,
  QrCardsResponseSchema,
  SettingsResponseSchema,
  SystemInfoResponseSchema,
  UserResponseSchema,
  UsersResponseSchema,
  VariantResponseSchema,
} from '@qrmenu/shared';
import { api, BASE, del, expectError, expectOk, expectSchema, Fixture, get, line, patch, post, put, reset } from '../lib/api';

let fx: Fixture;
let manager: string;
let owner: string;
beforeAll(async () => {
  fx = await reset();
  manager = await fx.token('manager');
  owner = await fx.token('owner');
});

describe('menu CRUD: categories', () => {
  it('create, list, update, delete; delete refused while items exist', async () => {
    const created = await post('/admin/categories', { name_en: 'Soups', name_ur: 'سوپ' }, { token: manager });
    expectOk(created, 201);
    const cat = expectSchema(CategoryResponseSchema, created.body).category;
    expect(cat).toMatchObject({ name_en: 'Soups', name_ur: 'سوپ', active: true, printer_id: null });
    const list = expectSchema(CategoriesResponseSchema, (await get('/admin/categories', { token: manager })).body);
    expect(list.categories.at(-1)!.id).toBe(cat.id);
    const upd = await patch(`/admin/categories/${cat.id}`, { sort: 1, active: false }, { token: manager });
    expect(upd.body.category).toMatchObject({ sort: 1, active: false });
    expectError(await patch(`/admin/categories/${cat.id}`, { colour: 'red' }, { token: manager }), 'VALIDATION_ERROR');
    expectError(await patch(`/admin/categories/${cat.id}`, { printer_id: 'nope' }, { token: manager }), 'NOT_FOUND');
    expectError(await del(`/admin/categories/${fx.data.categories[0].id}`, { token: manager }), 'CONFLICT');
    expectOk(await del(`/admin/categories/${cat.id}`, { token: manager }));
    expectError(await del(`/admin/categories/${cat.id}`, { token: manager }), 'NOT_FOUND');
    expectError(await post('/admin/categories', { name_en: '' }, { token: manager }), 'VALIDATION_ERROR');
    expectError(await post('/admin/categories', { name_en: 'X' }, { token: await fx.token('cashier') }), 'FORBIDDEN');
  });
});

describe('menu CRUD: items, variants, add-ons', () => {
  it('item create / get / list / update / delete', async () => {
    const catId = fx.data.categories[0].id;
    const res = await post('/admin/items', { category_id: catId, name_en: 'Chicken Wings', name_ur: 'چکن ونگز', desc_en: '6 pcs', base_price: 69000, tags: ['spicy', 'new'] }, { token: manager });
    expectOk(res, 201);
    const item = expectSchema(ItemResponseSchema, res.body).item;
    expect(item).toMatchObject({ name_en: 'Chicken Wings', base_price: 69000, tags: ['spicy', 'new'], available: true, image_url: null, variants: [], addons: [] });
    expectSchema(ItemResponseSchema, (await get(`/admin/items/${item.id}`, { token: manager })).body);
    const list = expectSchema(ItemsResponseSchema, (await get('/admin/items', { token: manager })).body);
    expect(list.items.some((i) => i.id === item.id)).toBe(true);
    const upd = await patch(`/admin/items/${item.id}`, { base_price: 72000, tags: ['popular'] }, { token: manager });
    expect(upd.body.item).toMatchObject({ base_price: 72000, tags: ['popular'] });
    expectError(await patch(`/admin/items/${item.id}`, { base_price: 720.5 }, { token: manager }), 'VALIDATION_ERROR');
    expectError(await patch(`/admin/items/${item.id}`, { base_price: -1 }, { token: manager }), 'VALIDATION_ERROR');
    expectError(await patch(`/admin/items/${item.id}`, { tags: ['tasty'] }, { token: manager }), 'VALIDATION_ERROR');
    expectError(await post('/admin/items', { category_id: 'nope', name_en: 'X', base_price: 1 }, { token: manager }), 'NOT_FOUND');
    expectOk(await del(`/admin/items/${item.id}`, { token: manager }));
    expectError(await get(`/admin/items/${item.id}`, { token: manager }), 'NOT_FOUND');
  });

  it('variants and add-ons CRUD; the menu shows the new prices', async () => {
    const zinger = fx.item('Zinger');
    const v = await post('/admin/variants', { item_id: zinger.id, name_en: 'Double', name_ur: 'ڈبل', price: 79000 }, { token: manager });
    expectOk(v, 201);
    const variant = expectSchema(VariantResponseSchema, v.body).variant;
    const v2 = await patch(`/admin/variants/${variant.id}`, { price: 81000 }, { token: manager });
    expect(v2.body.variant.price).toBe(81000);
    const a = await post('/admin/addons', { item_id: zinger.id, name_en: 'Fries', name_ur: 'فرائز', price: 15000, max_qty: 3 }, { token: manager });
    expectOk(a, 201);
    const addon = expectSchema(AddonResponseSchema, a.body).addon;
    expect(addon).toMatchObject({ max_qty: 3, available: true });
    expectOk(await patch(`/admin/addons/${addon.id}`, { price: 16000 }, { token: manager }));

    const menu = (await get('/public/menu')).body;
    const z = menu.items.find((i: { id: string }) => i.id === zinger.id);
    expect(z.variants.map((x: { price: number }) => x.price)).toEqual([81000]);
    expect(z.addons.find((x: { id: string }) => x.id === addon.id).price).toBe(16000);

    // order uses the variant price (not base price) + add-on from the DB
    const p = await fx.join('8');
    const ord = await post('/public/orders', { items: [{ item_id: zinger.id, variant_id: variant.id, addons: [{ addon_id: addon.id, qty: 2 }], qty: 1 }] }, { token: p.token, deviceId: p.deviceId });
    expect(ord.body.order.total).toBe(81000 + 32000);

    expectOk(await del(`/admin/variants/${variant.id}`, { token: manager }));
    expectOk(await del(`/admin/addons/${addon.id}`, { token: manager }));
    expectError(await del(`/admin/variants/${variant.id}`, { token: manager }), 'NOT_FOUND');
    expectError(await del(`/admin/addons/${addon.id}`, { token: manager }), 'NOT_FOUND');
    expectError(await post('/admin/variants', { item_id: 'nope', name_en: 'X', price: 1 }, { token: manager }), 'NOT_FOUND');
    expectError(await post('/admin/addons', { item_id: zinger.id, name_en: 'X', price: 1, max_qty: 0 }, { token: manager }), 'VALIDATION_ERROR');
  });
});

describe('item photos: POST/DELETE /admin/items/:id/image', () => {
  it('big photo is re-encoded to max 800px and about 150 KB, served with ETag', async () => {
    const big = await sharp({ create: { width: 2000, height: 1400, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).jpeg({ quality: 60 }).toBuffer();
    expect(big.length).toBeLessThan(1024 * 1024);
    const item = fx.item('Malai Boti');
    const res = await api('POST', `/admin/items/${item.id}/image`, { token: manager, raw: big, contentType: 'image/jpeg' });
    expectOk(res);
    const img = expectSchema(ImageResponseSchema, res.body);
    expect(Math.max(img.width, img.height)).toBeLessThanOrEqual(800);
    expect(img.bytes).toBeLessThanOrEqual(160 * 1024);
    const file = await fetch(BASE + img.image_url);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-type')).toContain('image/jpeg');
    const etag = file.headers.get('etag');
    expect(etag).toBeTruthy();
    // (fetch adds Cache-Control: no-cache to conditional requests unless one is given; phones' browsers revalidate like this)
    expect((await fetch(BASE + img.image_url, { headers: { 'if-none-match': etag!, 'cache-control': 'max-age=0' } })).status).toBe(304);
    const menuItem = (await get('/public/menu')).body.items.find((i: { id: string }) => i.id === item.id);
    expect(menuItem.image_url).toBe(img.image_url);
    expectOk(await del(`/admin/items/${item.id}/image`, { token: manager }));
    expect((await get(`/admin/items/${item.id}`, { token: manager })).body.item.image_url).toBeNull();
  });

  it('PNG and WebP accepted; text, fake images and files over 1 MB refused', async () => {
    const item = fx.item('Kheer');
    const png = await sharp({ create: { width: 300, height: 200, channels: 4, background: '#ff8800' } }).png().toBuffer();
    expectOk(await api('POST', `/admin/items/${item.id}/image`, { token: manager, raw: png, contentType: 'image/png' }));
    const webp = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#008800' } }).webp().toBuffer();
    expectOk(await api('POST', `/admin/items/${item.id}/image`, { token: manager, raw: webp, contentType: 'image/webp' }));
    expectError(await api('POST', `/admin/items/${item.id}/image`, { token: manager, raw: Buffer.from('hello'), contentType: 'text/plain' }), 'UNSUPPORTED_MEDIA_TYPE');
    expectError(await api('POST', `/admin/items/${item.id}/image`, { token: manager, raw: Buffer.from('<svg></svg>'), contentType: 'image/png' }), 'UNSUPPORTED_MEDIA_TYPE');
    const huge = Buffer.alloc(1024 * 1024 + 10, 1);
    expectError(await api('POST', `/admin/items/${item.id}/image`, { token: manager, raw: huge, contentType: 'image/jpeg' }), 'PAYLOAD_TOO_LARGE');
    expectError(await api('POST', `/admin/items/nope/image`, { token: manager, raw: png, contentType: 'image/png' }), 'NOT_FOUND');
  });
});

describe('tables + QR cards', () => {
  it('create / update / delete tables; labels unique; qr_token is 16 characters', async () => {
    const res = await post('/admin/tables', { label: 'Roof 1', area: 'Roof', seats: 6 }, { token: manager });
    expectOk(res, 201);
    const t = expectSchema(AdminTableResponseSchema, res.body).table;
    expect(t.qr_token).toMatch(/^[A-Za-z0-9]{16}$/);
    expect(t.menu_url).toMatch(/\/t\/Roof%201\?k=[A-Za-z0-9]{16}$/);
    expectError(await post('/admin/tables', { label: 'roof 1' }, { token: manager }), 'CONFLICT');
    expectError(await post('/admin/tables', { label: 'a/b' }, { token: manager }), 'VALIDATION_ERROR');
    const upd = await patch(`/admin/tables/${t.id}`, { seats: 8, label: 'Roof 2' }, { token: manager });
    expect(upd.body.table).toMatchObject({ seats: 8, label: 'Roof 2' });
    expectError(await patch(`/admin/tables/${t.id}`, { label: '1' }, { token: manager }), 'CONFLICT');
    const list = expectSchema(AdminTablesResponseSchema, (await get('/admin/tables', { token: manager })).body);
    expect(list.tables.map((x) => x.label)).toContain('Roof 2');
    expectOk(await del(`/admin/tables/${t.id}`, { token: manager }));
    expect((await get('/admin/tables', { token: manager })).body.tables.map((x: { label: string }) => x.label)).not.toContain('Roof 2');
    // label can be reused after delete
    expectOk(await post('/admin/tables', { label: 'Roof 2' }, { token: manager }), 201);
  });

  it('table with an open session cannot be deleted', async () => {
    const p = await fx.join('7');
    await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: p.token, deviceId: p.deviceId });
    expectError(await del(`/admin/tables/${fx.table('7').id}`, { token: manager }), 'CONFLICT');
  });

  it('regenerate token: the old printed QR stops working', async () => {
    const old = fx.table('6').qr_token;
    const res = await post(`/admin/tables/${fx.table('6').id}/regenerate-token`, undefined, { token: manager });
    expectOk(res);
    expect(res.body.table.qr_token).not.toBe(old);
    expectError(await post('/public/session/join', { table: '6', qr_token: old }), 'INVALID_QR');
    expectOk(await post('/public/session/join', { table: '6', qr_token: res.body.table.qr_token }));
  });

  it('GET /admin/qr-cards: WiFi QR + menu QR per table (uses server_url when set)', async () => {
    expectOk(await put('/admin/settings', { server_url: 'http://192.168.1.10' }, { token: owner }));
    const res = await get('/admin/qr-cards', { token: manager });
    expectOk(res);
    const cards = expectSchema(QrCardsResponseSchema, res.body);
    expect(cards.wifi_ssid).toBe('CityCafe-Guest');
    const c1 = cards.cards.find((c) => c.label === '1')!;
    expect(c1.menu_url).toMatch(/^http:\/\/192\.168\.1\.10\/t\/1\?k=[A-Za-z0-9]{16}$/);
    expect(c1.wifi_string).toBe('WIFI:T:WPA;S:CityCafe-Guest;P:chai1234;;');
    expect(c1.menu_qr_svg).toContain('<svg');
    expect(c1.wifi_qr_svg).toContain('<svg');
    expectError(await get('/admin/qr-cards', { token: await fx.token('cashier') }), 'FORBIDDEN');
  });
});

describe('staff users (Owner only)', () => {
  it('create / list / update / delete; PIN never returned', async () => {
    const res = await post('/admin/users', { name: 'Hamza', role: 'waiter', pin: '6543' }, { token: owner });
    expectOk(res, 201);
    const user = expectSchema(UserResponseSchema, res.body).user;
    expect(JSON.stringify(res.body)).not.toContain('6543');
    expectOk(await post('/auth/login', { user_id: user.id, pin: '6543' }));
    const list = expectSchema(UsersResponseSchema, (await get('/admin/users', { token: owner })).body);
    expect(list.users.map((u) => u.name)).toContain('Hamza');
    expect(JSON.stringify(list)).not.toMatch(/pin_hash|scrypt/);
    const upd = await patch(`/admin/users/${user.id}`, { role: 'cashier', name: 'Hamza K' }, { token: owner });
    expect(upd.body.user).toMatchObject({ role: 'cashier', name: 'Hamza K' });
    expectOk(await del(`/admin/users/${user.id}`, { token: owner }));
    expect((await get('/admin/users', { token: owner })).body.users.map((u: { name: string }) => u.name)).not.toContain('Hamza K');
    expectError(await post('/admin/users', { name: 'X', role: 'chef', pin: '1111' }, { token: owner }), 'VALIDATION_ERROR');
    expectError(await post('/admin/users', { name: 'X', role: 'waiter', pin: '1111' }, { token: manager }), 'FORBIDDEN');
  });

  it('the last owner cannot be removed, demoted or deactivated; owner cannot delete self', async () => {
    const ownerId = fx.user('owner').id;
    expectError(await patch(`/admin/users/${ownerId}`, { role: 'manager' }, { token: owner }), 'CONFLICT');
    expectError(await patch(`/admin/users/${ownerId}`, { active: false }, { token: owner }), 'CONFLICT');
    expectError(await del(`/admin/users/${ownerId}`, { token: owner }), 'CONFLICT');
    expectError(await del('/admin/users/nope', { token: owner }), 'NOT_FOUND');
  });
});

describe('settings (Owner only)', () => {
  it('get + partial update; money settings validated', async () => {
    const res = await get('/admin/settings', { token: owner });
    expectOk(res);
    const s = expectSchema(SettingsResponseSchema, res.body).settings;
    expect(s.tax_rate_bp).toBe(1600);
    const upd = await put('/admin/settings', { restaurant_name: 'Lahore Grill', service_charge_bp: 500, rounding: 500, order_approval: 'first', languages: ['en', 'ur'], default_lang: 'ur', discount_limits: { cashier_bp: 1000, manager_bp: 2500 } }, { token: owner });
    expectOk(upd);
    expect(upd.body.settings).toMatchObject({ restaurant_name: 'Lahore Grill', service_charge_bp: 500, rounding: 500, order_approval: 'first', default_lang: 'ur' });
    expect((await get('/public/menu')).body).toMatchObject({ lang: 'ur', restaurant: { name: 'Lahore Grill' } });
    expectError(await put('/admin/settings', { rounding: 300 }, { token: owner }), 'VALIDATION_ERROR');
    expectError(await put('/admin/settings', { tax_rate_bp: 16.5 }, { token: owner }), 'VALIDATION_ERROR');
    expectError(await put('/admin/settings', { languages: ['en'], default_lang: 'ur' }, { token: owner }), 'VALIDATION_ERROR');
    expectError(await put('/admin/settings', { hacker: 1 }, { token: owner }), 'VALIDATION_ERROR');
    expectError(await get('/admin/settings', { token: manager }), 'FORBIDDEN');
    expectOk(await put('/admin/settings', { order_approval: 'off', default_lang: 'en' }, { token: owner }));
  });

  it('logo upload', async () => {
    const png = await sharp({ create: { width: 900, height: 900, channels: 4, background: { r: 200, g: 30, b: 30, alpha: 0.5 } } }).png().toBuffer();
    const res = await api('POST', '/admin/settings/logo', { token: owner, raw: png, contentType: 'image/png' });
    expectOk(res);
    const img = expectSchema(ImageResponseSchema, res.body);
    expect(img.width).toBeLessThanOrEqual(400);
    expect((await get('/public/menu')).body.restaurant.logo_url).toBe(img.image_url);
    expect((await fetch(BASE + img.image_url)).status).toBe(200);
  });
});

describe('GET /system/info (Owner only)', () => {
  it('shows version, port, addresses, devices', async () => {
    const res = await get('/system/info', { token: owner });
    expectOk(res);
    const info = expectSchema(SystemInfoResponseSchema, res.body);
    expect(info.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(info.port).toBeGreaterThan(0);
    expectError(await get('/system/info', { token: manager }), 'FORBIDDEN');
  });
});
