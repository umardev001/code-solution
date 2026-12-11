import { beforeEach, describe, expect, it } from 'vitest';
import { LoginResponseSchema, MeResponseSchema, StaffListResponseSchema } from '@qrmenu/shared';
import { advanceClock, expectError, expectOk, expectSchema, Fixture, get, patch, post, reset } from '../lib/api';

let fx: Fixture;
beforeEach(async () => {
  fx = await reset();
});

describe('GET /auth/staff', () => {
  it('lists names and roles for the PIN screen, never PIN hashes', async () => {
    const res = await get('/auth/staff');
    expectOk(res);
    const body = expectSchema(StaffListResponseSchema, res.body);
    expect(body.staff.map((s) => s.role)).toEqual(['owner', 'manager', 'cashier', 'waiter', 'kitchen']);
    expect(JSON.stringify(res.body)).not.toMatch(/pin|hash/i);
  });

  it('hides inactive staff', async () => {
    const owner = await fx.token('owner');
    expectOk(await patch(`/admin/users/${fx.user('waiter').id}`, { active: false }, { token: owner }));
    const body = (await get('/auth/staff')).body;
    expect(body.staff.map((s: { role: string }) => s.role)).not.toContain('waiter');
  });
});

describe('POST /auth/login', () => {
  it('right PIN -> token valid for 12 hours + permissions', async () => {
    const u = fx.user('cashier');
    const res = await post('/auth/login', { user_id: u.id, pin: u.pin });
    expectOk(res);
    const body = expectSchema(LoginResponseSchema, res.body);
    expect(body.user).toEqual({ id: u.id, name: u.name, role: 'cashier' });
    expect(body.expires_at - Date.now()).toBeGreaterThan(11.9 * 3600_000);
    expect(body.expires_at - Date.now()).toBeLessThan(12.1 * 3600_000);
    expect(body.permissions).toContain('orders.cancel');
    expect(body.permissions).not.toContain('menu.edit');
  });

  it('wrong PIN -> INVALID_PIN with attempts left', async () => {
    const res = await post('/auth/login', { user_id: fx.user('waiter').id, pin: '0000' });
    expectError(res, 'INVALID_PIN');
    expect(res.body.error.details.attempts_left).toBe(4);
  });

  it('5 wrong PINs lock the user for 5 minutes (even the right PIN fails), then it works again', async () => {
    const u = fx.user('waiter');
    for (let i = 0; i < 4; i++) expectError(await post('/auth/login', { user_id: u.id, pin: '9999' }), 'INVALID_PIN');
    expectError(await post('/auth/login', { user_id: u.id, pin: '9999' }), 'USER_LOCKED');
    expectError(await post('/auth/login', { user_id: u.id, pin: u.pin }), 'USER_LOCKED');
    // other users are not affected
    expectOk(await post('/auth/login', { user_id: fx.user('kitchen').id, pin: fx.user('kitchen').pin }));
    await advanceClock(5 * 60_000 + 1000);
    expectOk(await post('/auth/login', { user_id: u.id, pin: u.pin }));
  });

  it('validates input: PIN must be 4-6 digits, unknown user -> NOT_FOUND', async () => {
    expectError(await post('/auth/login', { user_id: fx.user('owner').id, pin: '12' }), 'VALIDATION_ERROR');
    expectError(await post('/auth/login', { user_id: fx.user('owner').id, pin: 'abcd' }), 'VALIDATION_ERROR');
    expectError(await post('/auth/login', { user_id: 'nobody', pin: '1234' }), 'NOT_FOUND');
    expectError(await post('/auth/login', {}), 'VALIDATION_ERROR');
  });
});

describe('GET /auth/me and token rules', () => {
  it('returns the logged-in user', async () => {
    const res = await get('/auth/me', { token: await fx.token('kitchen') });
    expectOk(res);
    const body = expectSchema(MeResponseSchema, res.body);
    expect(body.user.role).toBe('kitchen');
    expect(body.permissions).toContain('orders.kitchen_status');
  });

  it('no token / bad token -> UNAUTHORIZED', async () => {
    expectError(await get('/auth/me'), 'UNAUTHORIZED');
    expectError(await get('/auth/me', { token: 'v1.abc.def' }), 'UNAUTHORIZED');
    const t = await fx.token('owner');
    expectError(await get('/auth/me', { token: t.slice(0, -3) + 'xyz' }), 'UNAUTHORIZED');
  });

  it('a customer session token is not a staff token', async () => {
    const { token } = await fx.join('1');
    expectError(await get('/tables', { token }), 'UNAUTHORIZED');
  });

  it('token expires after 12 hours', async () => {
    const t = await fx.token('waiter');
    expectOk(await get('/auth/me', { token: t }));
    await advanceClock(12 * 3600_000 + 1000);
    expectError(await get('/auth/me', { token: t }), 'TOKEN_EXPIRED');
  });

  it('changing the PIN or deactivating a user ends their login', async () => {
    const owner = await fx.token('owner');
    const waiter = await fx.token('waiter');
    const cashier = await fx.token('cashier');
    expectOk(await patch(`/admin/users/${fx.user('waiter').id}`, { pin: '8765' }, { token: owner }));
    expectError(await get('/auth/me', { token: waiter }), 'UNAUTHORIZED');
    expectOk(await post('/auth/login', { user_id: fx.user('waiter').id, pin: '8765' }));
    expectOk(await patch(`/admin/users/${fx.user('cashier').id}`, { active: false }, { token: owner }));
    expectError(await get('/auth/me', { token: cashier }), 'UNAUTHORIZED');
    expectError(await post('/auth/login', { user_id: fx.user('cashier').id, pin: '3333' }), 'NOT_FOUND');
  });
});
