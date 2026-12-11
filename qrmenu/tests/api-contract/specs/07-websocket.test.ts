import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OrderSchema, PublicOrderSchema } from '@qrmenu/shared';
import { expectOk, expectSchema, Fixture, line, newDeviceId, openWs, patch, post, settle, type WsClient } from '../lib/api';
import { reset } from '../lib/api';

let fx: Fixture;
const sockets: WsClient[] = [];
const ws = async (q: Record<string, string> = {}) => {
  const c = await openWs(q);
  sockets.push(c);
  return c;
};
beforeEach(async () => {
  fx = await reset();
});
afterEach(() => {
  while (sockets.length) sockets.pop()!.close();
});

describe('WebSocket /ws', () => {
  it('hello frame tells the client who it is', async () => {
    const k = await ws({ token: await fx.token('kitchen'), device_id: 'kitchen-tablet-01' });
    const hello = await k.waitFor((m) => m.type === 'hello');
    expect(hello).toMatchObject({ kind: 'staff', role: 'kitchen' });
    expect((hello as unknown as { channels: string[] }).channels).toContain('role:kitchen');
    const pub = await ws();
    expect(await pub.waitFor((m) => m.type === 'hello')).toMatchObject({ kind: 'public', role: null });
  });

  it('ping -> pong', async () => {
    const c = await ws();
    c.send({ type: 'ping' });
    const pong = await c.waitFor((m) => m.type === 'pong');
    expect(pong).toHaveProperty('server_time');
  });

  it('bad token -> error frame and the socket is closed', async () => {
    const c = await ws({ token: 'v1.bad.token' });
    const err = await c.waitFor((m) => m.type === 'error');
    expect(err).toMatchObject({ code: 'UNAUTHORIZED' });
    const closed = await c.closed;
    expect(closed.code).toBeGreaterThanOrEqual(4000);
  });

  it('GATE (Phase 1): 5 phones order at once, every order is on the kitchen board within 1 second', async () => {
    const kitchen = await ws({ token: await fx.token('kitchen') });
    await kitchen.waitFor((m) => m.type === 'hello');
    const phones = await Promise.all(['1', '2', '3', '4', '5'].map((t) => fx.join(t)));
    const started = Date.now();
    const results = await Promise.all(phones.map((p) => post('/public/orders', { items: [line(fx.item('Seekh').id, 2)] }, { token: p.token, deviceId: p.deviceId })));
    for (const r of results) expectOk(r, 201);
    const ids = results.map((r) => r.body.order.id as string);
    for (const id of ids) {
      const ev = await kitchen.waitFor((m) => m.type === 'order.created' && m.data?.id === id, 1000);
      expectSchema(OrderSchema, ev.data, 'order.created data');
    }
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('customer sees status changes live; another table does not', async () => {
    const a = await fx.join('1');
    const b = await fx.join('2');
    const oa = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: a.token, deviceId: a.deviceId });
    const ob = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: b.token, deviceId: b.deviceId });
    const custA = await ws({ session_token: oa.body.session_token });
    const custB = await ws({ session_token: ob.body.session_token });
    expect(await custA.waitFor((m) => m.type === 'hello')).toMatchObject({ kind: 'customer', session_id: oa.body.session_id });
    await custB.waitFor((m) => m.type === 'hello');
    const kitchen = await fx.token('kitchen');
    for (const status of ['preparing', 'ready'] as const) {
      expectOk(await patch(`/orders/${oa.body.order.id}/status`, { status }, { token: kitchen }));
      const ev = await custA.waitFor((m) => m.type === 'order.updated' && m.data?.status === status, 1000);
      const data = expectSchema(PublicOrderSchema, ev.data);
      // customers never get staff-only fields
      expect(ev.data).not.toHaveProperty('device_id');
      expect(data.id).toBe(oa.body.order.id);
    }
    expectOk(await patch(`/orders/${oa.body.order.id}/status`, { status: 'served' }, { token: await fx.token('waiter') }));
    await custA.waitFor((m) => m.type === 'order.updated' && m.data?.status === 'served', 1000);
    expect(custB.messages.filter((m) => m.type.startsWith('order.'))).toHaveLength(0);
  });

  it('waiter call reaches waiter + cashier screens within 1 second, not the kitchen', async () => {
    const waiter = await ws({ token: await fx.token('waiter') });
    const cashier = await ws({ token: await fx.token('cashier') });
    const kitchen = await ws({ token: await fx.token('kitchen') });
    await Promise.all([waiter, cashier, kitchen].map((c) => c.waitFor((m) => m.type === 'hello')));
    const p = await fx.join('4');
    const t0 = Date.now();
    await post('/public/calls', { type: 'waiter' }, { token: p.token, deviceId: p.deviceId });
    const ev = await waiter.waitFor((m) => m.type === 'call.created', 1000);
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(ev.data).toMatchObject({ type: 'waiter', table_label: '4' });
    await cashier.waitFor((m) => m.type === 'call.created', 1000);
    await waiter.waitFor((m) => m.type === 'table.updated' && m.data?.label === '4' && m.data?.attention === true, 1000);
    await new Promise((r) => setTimeout(r, 150));
    expect(kitchen.messages.some((m) => m.type === 'call.created')).toBe(false);
  });

  it('out of stock -> menu.updated reaches every screen, customer menus included', async () => {
    const pub = await ws();
    const cust = await ws({ session_token: (await fx.join('1', newDeviceId())).token });
    const kitchenSock = await ws({ token: await fx.token('kitchen') });
    await Promise.all([pub, cust, kitchenSock].map((c) => c.waitFor((m) => m.type === 'hello')));
    const item = fx.item('Malai');
    expectOk(await patch(`/items/${item.id}/availability`, { available: false }, { token: await fx.token('kitchen') }));
    for (const c of [pub, cust, kitchenSock]) {
      const ev = await c.waitFor((m) => m.type === 'menu.updated', 1000);
      expect(ev.data).toMatchObject({ reason: 'availability', item_id: item.id, available: false });
    }
  });

  it('closing the session tells the customer phone', async () => {
    const a = await fx.join('6');
    const o = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: a.token, deviceId: a.deviceId });
    const cust = await ws({ session_token: o.body.session_token });
    await cust.waitFor((m) => m.type === 'hello');
    await patch(`/orders/${o.body.order.id}/status`, { status: 'ready' }, { token: await fx.token('kitchen') });
    await patch(`/orders/${o.body.order.id}/status`, { status: 'served' }, { token: await fx.token('waiter') });
    await settle(o.body.session_id, await fx.token('cashier')); // paying the bill closes the session
    const ev = await cust.waitFor((m) => m.type === 'session.updated' && m.data.status === 'closed', 1000);
    expect(ev.data).toMatchObject({ id: o.body.session_id, status: 'closed' });
    // and a closed session token cannot open a socket any more
    const again = await ws({ session_token: o.body.session_token });
    expect(await again.waitFor((m) => m.type === 'error')).toMatchObject({ code: 'SESSION_CLOSED' });
  });

  it('reconnect catch-up: orders missed while offline come from GET /orders?since=', async () => {
    const kitchen = await fx.token('kitchen');
    const sock = await ws({ token: kitchen });
    const hello = (await sock.waitFor((m) => m.type === 'hello')) as unknown as { server_time: number };
    sock.close(); // WiFi drops
    const p = await fx.join('2');
    const o = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: p.token, deviceId: p.deviceId });
    const { get } = await import('../lib/api');
    const missed = await get(`/orders?since=${hello.server_time}`, { token: kitchen });
    expect(missed.body.orders.map((x: { id: string }) => x.id)).toContain(o.body.order.id);
  });
});
