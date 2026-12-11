/**
 * Phase 6 (spec Section 14, "Pilot"): what the pilot restaurants and support need.
 * - Admin → Support: version, license, device code, server IP, last errors (spec "Selling → Support")
 * - "Export logs": a zip to send on WhatsApp, with no PINs, tokens, keys or WiFi password
 * - staff feedback ("Report a problem") from any screen
 * - update check against a JSON feed (spec "Selling → Updates"); never installs anything
 */
import { unzipSync, strFromU8 } from 'fflate';
import { beforeEach, describe, expect, it } from 'vitest';
import { FeedbackResponseSchema, SupportInfoSchema, UpdateInfoSchema, ROLES, type Role } from '@qrmenu/shared';
import { advanceClock, api, expectError, expectOk, expectSchema, Fixture, get, line, post, reset } from '../lib/api';

let fx: Fixture;
beforeEach(async () => {
  fx = await reset();
});

const FEED = {
  version: '9.0.0',
  released: '2027-02-01',
  notes_en: 'Faster kitchen board',
  notes_ur: 'کچن بورڈ تیز',
  url_pc: 'https://example.com/QRMenu-Setup-9.0.0.exe',
  url_android: 'https://example.com/QRMenu-Server-9.0.0.apk',
};

describe('support page', () => {
  it('shows version, license, device code, server address, counts and the newest errors (Owner)', async () => {
    const owner = await fx.token('owner');
    // two errors: a crash inside a handler and a logged warning
    const crash = await post('/__test__/error', { message: 'Pilot test crash 123' });
    expect(crash.status).toBe(500);
    expectError(crash, 'INTERNAL');
    expectOk(await post('/__test__/error', { message: 'Printer cable loose', crash: false }));

    const res = await get('/admin/support', { token: owner });
    expectOk(res);
    const s = expectSchema(SupportInfoSchema, res.body);
    expect(s.version).toMatch(/^\d+\.\d+\.\d+/);
    expect(['pc', 'android']).toContain(s.platform);
    expect(s.device_code).toMatch(/^QRM-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);
    expect(s.license.status).toBe('trial');
    expect(s.server_url).toMatch(/^http:\/\//);
    expect(s.port).toBeGreaterThan(0);
    expect(s.schema_version).toBeGreaterThanOrEqual(5);
    expect(s.db_bytes).toBeGreaterThan(0);
    expect(s.counts.tables).toBe(fx.data.tables.length);
    expect(s.counts.items).toBe(fx.data.items.length);
    expect(s.counts.staff).toBe(fx.data.users.length);
    // newest first: the warning, then the crash (with where it happened)
    expect(s.errors.length).toBe(2);
    expect(s.errors[0]).toMatchObject({ level: 'warn', message: 'Printer cable loose' });
    expect(s.errors[1].level).toBe('error');
    expect(s.errors[1].message).toContain('Pilot test crash 123');
    expect(s.errors[1].where).toBe('POST /api/v1/__test__/error');
    expect(s.update.current).toBe(s.version);
  });

  it('counts today\'s orders', async () => {
    const c = await fx.join('1');
    expectOk(await post('/public/orders', { items: [line(fx.item('Chicken Tikka').id)] }, { token: c.token, deviceId: c.deviceId }), 201);
    const s = expectSchema(SupportInfoSchema, (await get('/admin/support', { token: await fx.token('owner') })).body);
    expect(s.counts.orders_today).toBe(1);
  });

  it('a normal request error (404, validation) is not a server error', async () => {
    const owner = await fx.token('owner');
    expect((await get('/orders/does-not-exist', { token: owner })).status).toBe(404);
    expect((await post('/feedback', { category: 'nope', text: 'x' }, { token: owner })).status).toBe(400);
    const s = expectSchema(SupportInfoSchema, (await get('/admin/support', { token: owner })).body);
    expect(s.errors).toEqual([]);
  });

  it('only the Owner (system.info) sees the Support page and exports logs', async () => {
    for (const role of ROLES.filter((r) => r !== 'owner') as Role[]) {
      const t = await fx.token(role);
      expectError(await get('/admin/support', { token: t }), 'FORBIDDEN');
      expectError(await get('/admin/support/logs', { token: t }), 'FORBIDDEN');
      expectError(await get('/admin/update', { token: t }), 'FORBIDDEN');
    }
    expectError(await get('/admin/support'), 'UNAUTHORIZED');
  });
});

describe('export logs', () => {
  it('is a zip with support.json, errors, feedback, settings, printers and print jobs, and no secrets', async () => {
    const owner = await fx.token('owner');
    await post('/__test__/error', { message: 'Kitchen printer timeout' });
    expectOk(await post('/feedback', { category: 'problem', text: 'Bill printer prints blank paper', screen: '/cashier' }, { token: await fx.token('cashier') }), 201);

    const res = await api('GET', '/admin/support/logs', { token: owner });
    expectOk(res);
    expect(res.headers.get('content-disposition')).toMatch(/attachment; filename="qrmenu-support-\d{8}-\d{4}\.zip"/);
    const files = unzipSync(new Uint8Array(res.body as Buffer));
    expect(Object.keys(files).sort()).toEqual(['README.txt', 'errors.jsonl', 'feedback.json', 'print-jobs.json', 'printers.json', 'settings.json', 'support.json']);

    const support = JSON.parse(strFromU8(files['support.json']));
    expect(support.device_code).toMatch(/^QRM-/);
    expect(support.errors[0].message).toContain('Kitchen printer timeout');
    const errors = strFromU8(files['errors.jsonl']).trim().split('\n').map((l) => JSON.parse(l));
    expect(errors.some((e) => e.message.includes('Kitchen printer timeout'))).toBe(true);
    const feedback = JSON.parse(strFromU8(files['feedback.json']));
    expect(feedback[0]).toMatchObject({ category: 'problem', text: 'Bill printer prints blank paper', user_role: 'cashier', screen: '/cashier' });

    // the demo WiFi password is "chai1234": it must not leave the restaurant in a support zip
    const settings = JSON.parse(strFromU8(files['settings.json']));
    expect(settings.wifi_password).toBe('(removed)');
    const all = Object.values(files).map((f) => strFromU8(f)).join('\n');
    expect(all).not.toContain('chai1234');
    expect(all).not.toMatch(/pin_hash|scrypt|"token"|BEGIN PRIVATE KEY/i);
    expect(all).not.toContain(owner);

    // who exported it is in the audit log
    const audit = await get('/admin/audit?action=support.', { token: owner });
    expect(audit.body.entries[0]).toMatchObject({ action: 'support.export', user_role: 'owner' });
  });
});

describe('staff feedback', () => {
  it('every staff role can report a problem; the Owner sees it on the Support page', async () => {
    for (const [i, role] of (ROLES as readonly Role[]).entries()) {
      const res = await post('/feedback', { category: i % 2 ? 'idea' : 'problem', text: `Message from ${role}`, screen: `/${role}` }, { token: await fx.token(role) });
      expectOk(res, 201);
      const f = expectSchema(FeedbackResponseSchema, res.body).feedback;
      expect(f).toMatchObject({ user_role: role, user_name: fx.user(role).name, text: `Message from ${role}`, screen: `/${role}` });
      expect(f.app_version).toMatch(/^\d+\.\d+\.\d+/);
    }
    const s = expectSchema(SupportInfoSchema, (await get('/admin/support', { token: await fx.token('owner') })).body);
    expect(s.feedback.map((f) => f.text)).toEqual([...ROLES].reverse().map((r) => `Message from ${r}`));
  });

  it('needs a login, checks the text, and stops a flood', async () => {
    expectError(await post('/feedback', { category: 'problem', text: 'no login' }), 'UNAUTHORIZED');
    const waiter = await fx.token('waiter');
    expectError(await post('/feedback', { category: 'problem', text: 'ab' }, { token: waiter }), 'VALIDATION_ERROR');
    expectError(await post('/feedback', { category: 'problem', text: 'x'.repeat(2001) }, { token: waiter }), 'VALIDATION_ERROR');
    expectError(await post('/feedback', { category: 'problem', text: 'fine text', user_id: 'someone' }, { token: waiter }), 'VALIDATION_ERROR');
    for (let i = 0; i < 30; i++) expectOk(await post('/feedback', { category: 'question', text: `question ${i}` }, { token: waiter }), 201);
    expectError(await post('/feedback', { category: 'question', text: 'one too many' }, { token: waiter }), 'RATE_LIMITED');
    // another person is not blocked
    expectOk(await post('/feedback', { category: 'question', text: 'kitchen is fine' }, { token: await fx.token('kitchen') }), 201);
  });
});

describe('update check', () => {
  it('a newer version in the feed shows "available" with this platform\'s download link and the notes', async () => {
    expectOk(await post('/__test__/update-feed', { feed: FEED }));
    const res = await get('/admin/update', { token: await fx.token('owner') });
    expectOk(res);
    const u = expectSchema(UpdateInfoSchema, res.body);
    expect(u).toMatchObject({ configured: true, latest: '9.0.0', available: true, released: '2027-02-01', notes_en: 'Faster kitchen board', notes_ur: 'کچن بورڈ تیز', error: null });
    expect([FEED.url_pc, FEED.url_android]).toContain(u.url);
    expect(u.checked_at).not.toBeNull();
    // the Support page shows the same, without asking the internet again
    const s = expectSchema(SupportInfoSchema, (await get('/admin/support', { token: await fx.token('owner') })).body);
    expect(s.update).toMatchObject({ latest: '9.0.0', available: true });
  });

  it('the same or an older version is not "available"', async () => {
    const owner = await fx.token('owner');
    const current = expectSchema(SupportInfoSchema, (await get('/admin/support', { token: owner })).body).version;
    for (const version of [current, '0.0.1', `${current}-rc.1`, `v${current}`]) {
      expectOk(await post('/__test__/update-feed', { feed: { ...FEED, version } }));
      const u = expectSchema(UpdateInfoSchema, (await get('/admin/update?force=1', { token: owner })).body);
      expect(u.available, version).toBe(false);
      expect(u.error).toBeNull();
    }
  });

  it('no internet is a normal state, not an error; the answer is cached until ?force=1', async () => {
    const owner = await fx.token('owner');
    expectOk(await post('/__test__/update-feed', { feed: null }));
    const u = expectSchema(UpdateInfoSchema, (await get('/admin/update', { token: owner })).body);
    expect(u).toMatchObject({ configured: true, available: false, latest: null });
    expect(u.error).toMatch(/internet/i);
    expect(u.checked_at).not.toBeNull();

    // internet is back: a plain check still answers from the cache (no request on every page load) ...
    expectOk(await post('/__test__/update-feed', { feed: FEED }));
    const cached = expectSchema(UpdateInfoSchema, (await get('/admin/update', { token: owner })).body);
    expect(cached.error).toMatch(/internet/i);
    // ... "Check now" (?force=1) asks again
    const fresh = expectSchema(UpdateInfoSchema, (await get('/admin/update?force=1', { token: owner })).body);
    expect(fresh).toMatchObject({ available: true, latest: '9.0.0', error: null });
    // and a failed check is tried again by itself after 30 minutes
    expectOk(await post('/__test__/update-feed', { feed: null }));
    await advanceClock(29 * 60_000);
    expect(expectSchema(UpdateInfoSchema, (await get('/admin/update', { token: owner })).body).available).toBe(true);
  });

  it('a good answer is kept for 6 hours, then checked again', async () => {
    const owner = await fx.token('owner');
    expectOk(await post('/__test__/update-feed', { feed: FEED }));
    expect(expectSchema(UpdateInfoSchema, (await get('/admin/update', { token: owner })).body).latest).toBe('9.0.0');
    expectOk(await post('/__test__/update-feed', { feed: { ...FEED, version: '9.1.0' } }));
    await advanceClock(5 * 3600_000);
    expect(expectSchema(UpdateInfoSchema, (await get('/admin/update', { token: owner })).body).latest).toBe('9.0.0');
    await advanceClock(3600_000 + 1000);
    expect(expectSchema(UpdateInfoSchema, (await get('/admin/update', { token: owner })).body).latest).toBe('9.1.0');
  });

  it('a broken or unsafe feed file is refused', async () => {
    const owner = await fx.token('owner');
    for (const feed of [{ version: 'latest' }, { ...FEED, url_pc: 'javascript:alert(1)', url_android: 'javascript:alert(1)' }, { ...FEED, url_pc: 'file:///C:/evil.exe' }]) {
      expectOk(await post('/__test__/update-feed', { feed }));
      const u = expectSchema(UpdateInfoSchema, (await get('/admin/update?force=1', { token: owner })).body);
      expect(u.available).toBe(false);
      expect(u.url).toBeNull();
      expect(u.error).toMatch(/not valid/);
    }
  });

  it('a build without a feed address says so and never goes online', async () => {
    expectOk(await post('/__test__/update-feed', { feed: FEED, configured: false }));
    const u = expectSchema(UpdateInfoSchema, (await get('/admin/update?force=1', { token: await fx.token('owner') })).body);
    expect(u).toMatchObject({ configured: false, available: false, latest: null, checked_at: null, error: null });
  });

  it('a reset server has no update state and no feed address in tests', async () => {
    const u = expectSchema(UpdateInfoSchema, (await get('/admin/update', { token: await fx.token('owner') })).body);
    expect(u.available).toBe(false);
    expect(u.latest).toBeNull();
  });
});
