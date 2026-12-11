import { beforeEach, describe, expect, it } from 'vitest';
import { CallResponseSchema, CallsResponseSchema, DevicesResponseSchema, ItemResponseSchema, ItemsResponseSchema, OrderResponseSchema, OrdersResponseSchema, PublicCallResponseSchema, SessionCloseResponseSchema, TablesResponseSchema } from '@qrmenu/shared';
import { advanceClock, expectError, expectOk, expectSchema, Fixture, get, line, newDeviceId, patch, post, reset, settle } from '../lib/api';

let fx: Fixture;
beforeEach(async () => {
  fx = await reset();
});

async function qrOrder(label: string, items = [line(fx.item('Kheer').id)]) {
  const p = await fx.join(label);
  const r = await post('/public/orders', { items }, { token: p.token, deviceId: p.deviceId });
  expectOk(r, 201);
  return { ...r.body, deviceId: p.deviceId } as { order: { id: string }; session_id: string; session_token: string; deviceId: string };
}

describe('GET /tables', () => {
  it('every staff role sees the table map', async () => {
    for (const role of ['owner', 'manager', 'cashier', 'waiter', 'kitchen'] as const) {
      const res = await get('/tables', { token: await fx.token(role) });
      expectOk(res);
      const { tables } = expectSchema(TablesResponseSchema, res.body);
      expect(tables.map((t) => t.label)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
      expect(tables.every((t) => t.status === 'free' && !t.attention)).toBe(true);
      expect(JSON.stringify(res.body)).not.toContain('qr_token');
    }
  });
});

describe('GET /orders, GET /orders/:id', () => {
  it('lists today\'s orders with filters: status, since (reconnect catch-up), session_id, table_id', async () => {
    const kitchen = await fx.token('kitchen');
    const a = await qrOrder('1');
    const b = await qrOrder('2');
    const all = expectSchema(OrdersResponseSchema, (await get('/orders', { token: kitchen })).body);
    expect(all.orders.map((o) => o.id)).toEqual([a.order.id, b.order.id]);
    expect(all.orders[0].table_label).toBe('1');
    expect(all.orders[0].source).toBe('qr');

    const since = all.server_time;
    await new Promise((r) => setTimeout(r, 5));
    expectOk(await patch(`/orders/${a.order.id}/status`, { status: 'preparing' }, { token: kitchen }));
    const changed = (await get(`/orders?since=${since}`, { token: kitchen })).body.orders;
    expect(changed.map((o: { id: string }) => o.id)).toEqual([a.order.id]);

    expect((await get('/orders?status=preparing', { token: kitchen })).body.orders).toHaveLength(1);
    expect((await get('/orders?status=new,preparing', { token: kitchen })).body.orders).toHaveLength(2);
    expect((await get(`/orders?session_id=${b.session_id}`, { token: kitchen })).body.orders[0].id).toBe(b.order.id);
    expect((await get(`/orders?table_id=${fx.table('2').id}`, { token: kitchen })).body.orders).toHaveLength(1);
    expect((await get('/orders?day=all&limit=1', { token: kitchen })).body.orders).toHaveLength(1);
    expectError(await get('/orders?status=NEW;drop', { token: kitchen }), 'VALIDATION_ERROR');

    const one = await get(`/orders/${a.order.id}`, { token: kitchen });
    expectSchema(OrderResponseSchema, one.body);
    expect(one.body.order.status).toBe('preparing');
    expectError(await get('/orders/nope', { token: kitchen }), 'NOT_FOUND');
  });
});

describe('PATCH /orders/:id/status (kitchen board + served)', () => {
  it('kitchen: new -> preparing -> ready; waiter: ready -> served', async () => {
    const kitchen = await fx.token('kitchen');
    const waiter = await fx.token('waiter');
    const { order } = await qrOrder('1');
    const p = await patch(`/orders/${order.id}/status`, { status: 'preparing' }, { token: kitchen });
    expect(p.body.order.status).toBe('preparing');
    const r = await patch(`/orders/${order.id}/status`, { status: 'ready' }, { token: kitchen });
    expect(r.body.order.status).toBe('ready');
    expect(r.body.order.ready_at).toBeGreaterThan(0);
    const s = await patch(`/orders/${order.id}/status`, { status: 'served' }, { token: waiter });
    expect(s.body.order.status).toBe('served');
    expect(s.body.order.served_at).toBeGreaterThan(0);
  });

  it('roles: waiter cannot cook, kitchen cannot serve, cashier cannot cook', async () => {
    const { order } = await qrOrder('1');
    expectError(await patch(`/orders/${order.id}/status`, { status: 'preparing' }, { token: await fx.token('waiter') }), 'FORBIDDEN');
    expectError(await patch(`/orders/${order.id}/status`, { status: 'preparing' }, { token: await fx.token('cashier') }), 'FORBIDDEN');
    expectOk(await patch(`/orders/${order.id}/status`, { status: 'ready' }, { token: await fx.token('kitchen') }));
    expectError(await patch(`/orders/${order.id}/status`, { status: 'served' }, { token: await fx.token('kitchen') }), 'FORBIDDEN');
    expectOk(await patch(`/orders/${order.id}/status`, { status: 'served' }, { token: await fx.token('cashier') }));
  });

  it('invalid transitions are refused', async () => {
    const kitchen = await fx.token('kitchen');
    const { order } = await qrOrder('1');
    expectError(await patch(`/orders/${order.id}/status`, { status: 'served' }, { token: await fx.token('waiter') }), 'INVALID_STATUS_TRANSITION');
    expectError(await patch(`/orders/${order.id}/status`, { status: 'cooking' }, { token: kitchen }), 'VALIDATION_ERROR');
    expectOk(await patch(`/orders/${order.id}/status`, { status: 'ready' }, { token: kitchen }));
    // ready -> preparing is allowed (kitchen undo); served is final
    expectOk(await patch(`/orders/${order.id}/status`, { status: 'preparing' }, { token: kitchen }));
    expectOk(await patch(`/orders/${order.id}/status`, { status: 'ready' }, { token: kitchen }));
    expectOk(await patch(`/orders/${order.id}/status`, { status: 'served' }, { token: await fx.token('waiter') }));
    expectError(await patch(`/orders/${order.id}/status`, { status: 'ready' }, { token: kitchen }), 'INVALID_STATUS_TRANSITION');
  });
});

describe('POST /orders/:id/cancel (Section 5 rules)', () => {
  it('cashier cancels a new order with a reason', async () => {
    const { order } = await qrOrder('1');
    const cashier = await fx.token('cashier');
    expectError(await post(`/orders/${order.id}/cancel`, { reason: '' }, { token: cashier }), 'VALIDATION_ERROR');
    const res = await post(`/orders/${order.id}/cancel`, { reason: 'Customer changed mind' }, { token: cashier });
    expectOk(res);
    expect(res.body.order).toMatchObject({ status: 'cancelled', cancel_reason: 'Customer changed mind', cancelled_by: fx.user('cashier').id });
  });

  it('after preparing only manager/owner can cancel; waiter and kitchen never', async () => {
    const { order } = await qrOrder('1');
    expectError(await post(`/orders/${order.id}/cancel`, { reason: 'x1' }, { token: await fx.token('waiter') }), 'FORBIDDEN');
    expectError(await post(`/orders/${order.id}/cancel`, { reason: 'x1' }, { token: await fx.token('kitchen') }), 'FORBIDDEN');
    expectOk(await patch(`/orders/${order.id}/status`, { status: 'preparing' }, { token: await fx.token('kitchen') }));
    expectError(await post(`/orders/${order.id}/cancel`, { reason: 'too late' }, { token: await fx.token('cashier') }), 'FORBIDDEN');
    expectOk(await post(`/orders/${order.id}/cancel`, { reason: 'Burnt' }, { token: await fx.token('manager') }));
    expectError(await post(`/orders/${order.id}/cancel`, { reason: 'again' }, { token: await fx.token('owner') }), 'INVALID_STATUS_TRANSITION');
  });

  it('a served order cannot be cancelled', async () => {
    const { order } = await qrOrder('1');
    await patch(`/orders/${order.id}/status`, { status: 'ready' }, { token: await fx.token('kitchen') });
    await patch(`/orders/${order.id}/status`, { status: 'served' }, { token: await fx.token('waiter') });
    expectError(await post(`/orders/${order.id}/cancel`, { reason: 'late' }, { token: await fx.token('owner') }), 'INVALID_STATUS_TRANSITION');
  });
});

describe('POST /orders (manual order, customer without phone)', () => {
  it('waiter takes a dine-in order: source waiter, table occupied, no approval needed', async () => {
    const waiter = await fx.token('waiter');
    const pizza = fx.item('Chicken Fajita Pizza');
    const res = await post('/orders', { table_id: fx.table('4').id, items: [{ item_id: pizza.id, variant_id: pizza.variant_ids[0], qty: 1 }], note: 'no onion' }, { token: waiter });
    expectOk(res, 201);
    const { order } = expectSchema(OrderResponseSchema, res.body);
    expect(order).toMatchObject({ source: 'waiter', type: 'dine_in', status: 'new', created_by: fx.user('waiter').id, total: 75000, table_label: '4' });
    expect(order.created_by_name).toBe(fx.user('waiter').name);
    const t4 = (await get('/tables', { token: waiter })).body.tables.find((t: { label: string }) => t.label === '4');
    expect(t4.status).toBe('occupied');
    expect(t4.session.waiter_id).toBe(fx.user('waiter').id);
  });

  it('cashier takes a takeaway order (no table): it opens a takeaway ticket (Phase 5)', async () => {
    const res = await post('/orders', { type: 'takeaway', items: [line(fx.item('Zinger').id, 2)] }, { token: await fx.token('cashier') });
    expectOk(res, 201);
    expect(res.body.order).toMatchObject({ source: 'counter', type: 'takeaway', table_id: null, table_label: null, total: 110000 });
    expect(res.body.order.session_id).toEqual(expect.any(String));
  });

  it('dine-in without table, unknown table, kitchen role -> refused', async () => {
    const waiter = await fx.token('waiter');
    expectError(await post('/orders', { type: 'dine_in', items: [line(fx.item('Kheer').id)] }, { token: waiter }), 'VALIDATION_ERROR');
    expectError(await post('/orders', { table_id: 'nope', items: [line(fx.item('Kheer').id)] }, { token: waiter }), 'NOT_FOUND');
    expectError(await post('/orders', { table_id: fx.table('1').id, items: [line(fx.item('Kheer').id)] }, { token: await fx.token('kitchen') }), 'FORBIDDEN');
  });
});

describe('POST /sessions/:id/close', () => {
  it('cannot free a table while an order is in progress or the bill is unpaid; a paid bill frees it', async () => {
    const cashier = await fx.token('cashier');
    const { order, session_id } = await qrOrder('5');
    expectError(await post(`/sessions/${session_id}/close`, undefined, { token: cashier }), 'ACTIVE_ORDERS');
    expectError(await post(`/sessions/${session_id}/close`, undefined, { token: await fx.token('waiter') }), 'FORBIDDEN');
    await patch(`/orders/${order.id}/status`, { status: 'ready' }, { token: await fx.token('kitchen') });
    await patch(`/orders/${order.id}/status`, { status: 'served' }, { token: await fx.token('waiter') });
    // Phase 2 rule: served but not paid
    expectError(await post(`/sessions/${session_id}/close`, undefined, { token: cashier }), 'BILL_UNPAID');
    const paid = await settle(session_id, cashier);
    expect(paid.session).toMatchObject({ status: 'closed' });
    expect(paid.session.closed_at).toBeGreaterThan(0);
    const t = (await get('/tables', { token: cashier })).body.tables.find((x: { label: string }) => x.label === '5');
    expect(t).toMatchObject({ status: 'free', current_session_id: null });
    expectError(await post(`/sessions/${session_id}/close`, undefined, { token: cashier }), 'SESSION_CLOSED');
    expectError(await post('/sessions/nope/close', undefined, { token: cashier }), 'NOT_FOUND');
  });
});

describe('calls: POST /public/calls, GET /calls, POST /calls/:id/done', () => {
  it('waiter / water / bill call reaches staff, can be marked done', async () => {
    const p = await fx.join('3');
    const res = await post('/public/calls', { type: 'water' }, { token: p.token, deviceId: p.deviceId });
    expectOk(res, 201);
    const { call } = expectSchema(PublicCallResponseSchema, res.body);
    expect(call).toMatchObject({ type: 'water', status: 'open', table_label: '3' });
    // same call again while open -> same alert, not a duplicate
    expect((await post('/public/calls', { type: 'water' }, { token: p.token, deviceId: p.deviceId })).body.call.id).toBe(call.id);
    expectError(await post('/public/calls', { type: 'pizza' }, { token: p.token, deviceId: p.deviceId }), 'VALIDATION_ERROR');

    const waiter = await fx.token('waiter');
    const list = expectSchema(CallsResponseSchema, (await get('/calls', { token: waiter })).body);
    expect(list.calls.map((c) => c.id)).toEqual([call.id]);
    const t3 = (await get('/tables', { token: waiter })).body.tables.find((t: { label: string }) => t.label === '3');
    expect(t3).toMatchObject({ attention: true, open_calls: 1 });
    expectError(await get('/calls', { token: await fx.token('kitchen') }), 'FORBIDDEN');

    const done = await post(`/calls/${call.id}/done`, undefined, { token: waiter });
    expectOk(done);
    expect(expectSchema(CallResponseSchema, done.body).call).toMatchObject({ status: 'done', done_by: fx.user('waiter').id });
    expect((await get('/calls', { token: waiter })).body.calls).toHaveLength(0);
    expect((await get('/calls?status=all', { token: waiter })).body.calls).toHaveLength(1);
    expectError(await post('/calls/nope/done', undefined, { token: waiter }), 'NOT_FOUND');
  });

  it('calls expire by themselves after 10 minutes', async () => {
    const p = await fx.join('3');
    await post('/public/calls', { type: 'bill' }, { token: p.token, deviceId: p.deviceId });
    await advanceClock(10 * 60_000 + 1000);
    const waiter = await fx.token('waiter');
    expect((await get('/calls', { token: waiter })).body.calls).toHaveLength(0);
    expect((await get('/calls?status=all', { token: waiter })).body.calls[0].status).toBe('expired');
  });

  it('rate limit: 10 calls per phone per hour', async () => {
    fx = await reset({ limits: { calls_per_hour: 10 } });
    const deviceId = newDeviceId();
    const p = await fx.join('1', deviceId);
    const waiter = await fx.token('waiter');
    for (let i = 0; i < 10; i++) {
      const r = await post('/public/calls', { type: (['waiter', 'water', 'bill'] as const)[i % 3] }, { token: p.token, deviceId });
      expectOk(r, 201);
      await post(`/calls/${r.body.call.id}/done`, undefined, { token: waiter });
    }
    expectError(await post('/public/calls', { type: 'waiter' }, { token: p.token, deviceId }), 'RATE_LIMITED');
    await advanceClock(3600_000 + 1000);
    expectOk(await post('/public/calls', { type: 'waiter' }, { token: p.token, deviceId }), 201);
  });
});

describe('GET /items (kitchen stock list)', () => {
  it('lists out-of-stock items too, for kitchen and cashier only', async () => {
    const kheer = fx.item('Kheer');
    const kitchen = await fx.token('kitchen');
    expectOk(await patch(`/items/${kheer.id}/availability`, { available: false }, { token: kitchen }));
    const res = await get('/items?lang=ur', { token: kitchen });
    expectOk(res);
    const items = expectSchema(ItemsResponseSchema, res.body).items;
    const k = items.find((i) => i.id === kheer.id)!;
    expect(k.available).toBe(false);
    expect(k.name).toBe(k.name_ur || k.name_en);
    const pub = (await get('/public/menu')).body as { items: { id: string }[] };
    expect(items.length).toBeGreaterThan(pub.items.length - 1);
    expectOk(await get('/items', { token: await fx.token('cashier') }));
    expectError(await get('/items', { token: await fx.token('waiter') }), 'FORBIDDEN');
    expectError(await get('/items'), 'UNAUTHORIZED');
    expectOk(await patch(`/items/${kheer.id}/availability`, { available: true }, { token: kitchen }));
  });
});

describe('PATCH /items/:id/availability', () => {
  it('kitchen and cashier can mark out of stock; waiter cannot', async () => {
    const kheer = fx.item('Kheer');
    const res = await patch(`/items/${kheer.id}/availability`, { available: false }, { token: await fx.token('kitchen') });
    expectOk(res);
    expect(expectSchema(ItemResponseSchema, res.body).item.available).toBe(false);
    expectOk(await patch(`/items/${kheer.id}/availability`, { available: true }, { token: await fx.token('cashier') }));
    expectError(await patch(`/items/${kheer.id}/availability`, { available: false }, { token: await fx.token('waiter') }), 'FORBIDDEN');
    expectError(await patch(`/items/${kheer.id}/availability`, { available: 'no' }, { token: await fx.token('kitchen') }), 'VALIDATION_ERROR');
    expectError(await patch('/items/nope/availability', { available: false }, { token: await fx.token('kitchen') }), 'NOT_FOUND');
  });
});

describe('devices: GET /devices, block / unblock', () => {
  it('lists customer phones; staff can block and unblock them', async () => {
    const deviceId = newDeviceId();
    const p = await fx.join('2', deviceId);
    await post('/public/calls', { type: 'waiter' }, { token: p.token, deviceId });
    const waiter = await fx.token('waiter');
    const list = expectSchema(DevicesResponseSchema, (await get('/devices', { token: waiter })).body);
    expect(list.devices.find((d) => d.id === deviceId)).toMatchObject({ kind: 'customer', blocked: false });
    const b = await post(`/devices/${deviceId}/block`, undefined, { token: waiter });
    expectOk(b);
    expect(b.body.device.blocked).toBe(true);
    const u = await post(`/devices/${deviceId}/unblock`, undefined, { token: waiter });
    expect(u.body.device.blocked).toBe(false);
    expectOk(await post('/public/calls', { type: 'water' }, { token: p.token, deviceId }), 201);
    expectError(await post('/devices/nope/block', undefined, { token: waiter }), 'NOT_FOUND');
    expectError(await get('/devices', { token: await fx.token('kitchen') }), 'FORBIDDEN');
  });
});
