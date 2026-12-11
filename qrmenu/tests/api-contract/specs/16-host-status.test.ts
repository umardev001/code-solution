/**
 * Phase 4 (spec Section 8, rules 7 + 8): the Android host tells every staff screen when its
 * battery is low or its IP address changed. The PC server never sends host.status; the test
 * API pretends to be the Android service so both servers can be checked the same way.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostStatusSchema, SystemInfoResponseSchema } from '@qrmenu/shared';
import { expectError, expectOk, expectSchema, Fixture, get, openWs, post, reset, type WsClient } from '../lib/api';

let fx: Fixture;
const sockets: WsClient[] = [];
const ws = async (q: Record<string, string> = {}) => {
  const c = await openWs(q);
  sockets.push(c);
  await c.waitFor((m) => m.type === 'hello');
  return c;
};
beforeEach(async () => {
  fx = await reset();
});
afterEach(() => {
  while (sockets.length) sockets.pop()!.close();
});

const lowBattery = {
  platform: 'android',
  battery_pct: 15,
  charging: false,
  battery_low: true,
  ip_addresses: ['192.168.1.50'],
  ip_changed: false,
  previous_ip: null,
  wifi_connected: true,
};

describe('host.status (Android host battery / IP warnings)', () => {
  it('no host status on a fresh server: system info says null, staff get no frame', async () => {
    const info = await get('/system/info', { token: await fx.token('owner') });
    expectOk(info);
    const body = expectSchema(SystemInfoResponseSchema, info.body);
    expect(body.host ?? null).toBeNull();
    const k = await ws({ token: await fx.token('kitchen') });
    await new Promise((r) => setTimeout(r, 150));
    expect(k.messages.some((m) => m.type === 'host.status')).toBe(false);
  });

  it('battery below 20% reaches every staff role live, never a customer phone', async () => {
    const roles = ['owner', 'manager', 'cashier', 'waiter', 'kitchen'] as const;
    const staff = await Promise.all(roles.map(async (r) => ws({ token: await fx.token(r) })));
    const customer = await fx.join('1');
    const pub = await ws({ session_token: customer.token, device_id: customer.deviceId });

    const res = await post('/__test__/host-status', lowBattery);
    expectOk(res);
    const status = expectSchema(HostStatusSchema, res.body);
    expect(status).toMatchObject({ battery_pct: 15, battery_low: true });

    for (const s of staff) {
      const ev = await s.waitFor((m) => m.type === 'host.status', 1000);
      expect(expectSchema(HostStatusSchema, ev.data)).toMatchObject({ battery_low: true, battery_pct: 15 });
    }
    await new Promise((r) => setTimeout(r, 150));
    expect(pub.messages.some((m) => m.type === 'host.status')).toBe(false);
  });

  it('a staff screen that connects later gets the current status right after hello', async () => {
    expectOk(await post('/__test__/host-status', { ...lowBattery, battery_low: false, battery_pct: 80, ip_changed: true, previous_ip: '192.168.1.20' }));
    const c = await openWs({ token: await fx.token('cashier') });
    sockets.push(c);
    const ev = await c.waitFor((m) => m.type === 'host.status', 1000);
    expect(ev.data).toMatchObject({ ip_changed: true, previous_ip: '192.168.1.20', ip_addresses: ['192.168.1.50'] });
    const types = c.messages.map((m) => m.type);
    expect(types.indexOf('hello')).toBeLessThan(types.indexOf('host.status'));
    const info = await get('/system/info', { token: await fx.token('owner') });
    expect(expectSchema(SystemInfoResponseSchema, info.body).host).toMatchObject({ ip_changed: true });
  });

  it('the same status again is not sent twice (only real changes)', async () => {
    const k = await ws({ token: await fx.token('kitchen') });
    expectOk(await post('/__test__/host-status', lowBattery));
    await k.waitFor((m) => m.type === 'host.status', 1000);
    expectOk(await post('/__test__/host-status', lowBattery));
    expectOk(await post('/__test__/host-status', { ...lowBattery, battery_pct: 14 }));
    await k.waitFor((m) => m.type === 'host.status' && m.data?.battery_pct === 14, 1000);
    expect(k.messages.filter((m) => m.type === 'host.status')).toHaveLength(2);
  });

  it('the test endpoint checks its body like every other endpoint', async () => {
    expectError(await post('/__test__/host-status', { ...lowBattery, battery_pct: 140 }), 'VALIDATION_ERROR');
    expectError(await post('/__test__/host-status', { ...lowBattery, extra: 1 }), 'VALIDATION_ERROR');
  });
});
