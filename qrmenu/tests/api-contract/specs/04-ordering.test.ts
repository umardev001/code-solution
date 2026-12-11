import { beforeEach, describe, expect, it } from 'vitest';
import { PublicOrderResponseSchema, PublicOrdersResponseSchema, SessionJoinResponseSchema, TablesResponseSchema } from '@qrmenu/shared';
import { advanceClock, expectError, expectOk, expectSchema, Fixture, get, line, newDeviceId, patch, post, put, reset } from '../lib/api';

let fx: Fixture;
beforeEach(async () => {
  fx = await reset();
});

describe('POST /public/session/join', () => {
  it('right table + qr_token -> session token for this table', async () => {
    const t = fx.table('5');
    const res = await post('/public/session/join', { table: '5', qr_token: t.qr_token });
    expectOk(res);
    const body = expectSchema(SessionJoinResponseSchema, res.body);
    expect(body.table).toEqual({ id: t.id, label: '5' });
    expect(body.session_id).toBeNull();
    // table id works too
    expectOk(await post('/public/session/join', { table: t.id, qr_token: t.qr_token }));
  });

  it('wrong qr_token -> INVALID_QR (menu still opens, ordering does not)', async () => {
    expectError(await post('/public/session/join', { table: '5', qr_token: 'aaaaaaaaaaaaaaaa' }), 'INVALID_QR');
    expectError(await post('/public/session/join', { table: '5', qr_token: fx.table('6').qr_token }), 'INVALID_QR');
    expectOk(await get('/public/menu'));
  });

  it('unknown table -> NOT_FOUND, bad body -> VALIDATION_ERROR', async () => {
    expectError(await post('/public/session/join', { table: '99', qr_token: 'x' }), 'NOT_FOUND');
    expectError(await post('/public/session/join', { table: '' }), 'VALIDATION_ERROR');
  });

  it('a phone joining a table with an open session joins that session', async () => {
    const a = await fx.join('3');
    const order = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: a.token, deviceId: a.deviceId });
    expectOk(order, 201);
    const b = await fx.join('3');
    expect(b.sessionId).toBe(order.body.session_id);
  });
});

describe('POST /public/orders', () => {
  it('prices come from the database: variant + 2 add-ons', async () => {
    const pizza = fx.item('Chicken Fajita Pizza');
    const { token, deviceId } = await fx.join('5');
    const res = await post(
      '/public/orders',
      {
        items: [
          { item_id: pizza.id, variant_id: pizza.variant_ids[2], addons: [{ addon_id: pizza.addon_ids[0], qty: 2 }, { addon_id: pizza.addon_ids[1], qty: 1 }], qty: 2, note: 'well done' },
          { item_id: fx.item('Doodh Patti Chai').id, qty: 3, note: 'کم چینی' },
        ],
        note: 'Jaldi please',
      },
      { token, deviceId },
    );
    expectOk(res, 201);
    const body = expectSchema(PublicOrderResponseSchema, res.body);
    const [p, chai] = body.order.items;
    // Large Rs 1850 + cheese Rs 150 x2 + olives Rs 80 = Rs 2230 each, x2 = Rs 4460
    expect(p.unit_price).toBe(223000);
    expect(p.line_total).toBe(446000);
    expect(p.variant).toMatchObject({ name_en: 'Large', price: 185000 });
    expect(p.addons.map((a) => [a.name_en, a.qty, a.price])).toEqual([['Extra Cheese', 2, 15000], ['Olives', 1, 8000]]);
    expect(chai.line_total).toBe(36000);
    expect(chai.note).toBe('کم چینی');
    expect(body.order.total).toBe(482000);
    expect(body.order.status).toBe('new');
    expect(body.order.day_no).toBe(1);
    expect(body.order.note).toBe('Jaldi please');
    expect(body.session_token).not.toBe(token);
  });

  it('a price sent by the phone is rejected (prices only from the database)', async () => {
    const { token, deviceId } = await fx.join('1');
    expectError(await post('/public/orders', { items: [{ item_id: fx.item('Kheer').id, qty: 1, price: 1 }] }, { token, deviceId }), 'VALIDATION_ERROR');
    expectError(await post('/public/orders', { items: [line(fx.item('Kheer').id)], total: 1 }, { token, deviceId }), 'VALIDATION_ERROR');
  });

  it('price snapshot: changing the menu price later does not change the old order', async () => {
    const kheer = fx.item('Kheer');
    const { token, deviceId } = await fx.join('1');
    const res = await post('/public/orders', { items: [line(kheer.id, 2)] }, { token, deviceId });
    expectOk(await patch(`/admin/items/${kheer.id}`, { base_price: 99900, name_en: 'Royal Kheer' }, { token: await fx.token('manager') }));
    const order = (await get(`/orders/${res.body.order.id}`, { token: await fx.token('cashier') })).body.order;
    expect(order.items[0]).toMatchObject({ name_en: 'Kheer', unit_price: 25000, line_total: 50000 });
  });

  it('first order opens a session: table becomes occupied', async () => {
    const { token, deviceId } = await fx.join('2');
    const res = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token, deviceId });
    expectOk(res, 201);
    const tables = expectSchema(TablesResponseSchema, (await get('/tables', { token: await fx.token('waiter') })).body).tables;
    const t2 = tables.find((t) => t.label === '2')!;
    expect(t2.status).toBe('occupied');
    expect(t2.current_session_id).toBe(res.body.session_id);
    expect(t2.session?.status).toBe('open');
    expect(t2.active_orders).toBe(1);
  });

  it('more orders in the same session: same session, marked ADD-ON, day numbers go up', async () => {
    const a = await fx.join('4');
    const first = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: a.token, deviceId: a.deviceId });
    const second = await post('/public/orders', { items: [line(fx.item('Gulab').id)] }, { token: first.body.session_token, deviceId: a.deviceId });
    expectOk(second, 201);
    expect(second.body.session_id).toBe(first.body.session_id);
    expect(first.body.order.is_addon).toBe(false);
    expect(second.body.order.is_addon).toBe(true);
    expect(second.body.order.day_no).toBe(first.body.order.day_no + 1);
  });

  it('GET /public/orders returns only this session\'s orders', async () => {
    const a = await fx.join('1');
    const b = await fx.join('2');
    const oa = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: a.token, deviceId: a.deviceId });
    await post('/public/orders', { items: [line(fx.item('Gulab').id)] }, { token: b.token, deviceId: b.deviceId });
    const res = await get('/public/orders', { token: oa.body.session_token });
    expectOk(res);
    const body = expectSchema(PublicOrdersResponseSchema, res.body);
    expect(body.orders).toHaveLength(1);
    expect(body.orders[0].id).toBe(oa.body.order.id);
    expect(body.table.label).toBe('1');
    // a phone that joined before the first order also sees the session's orders
    const early = await fx.join('1');
    expect((await get('/public/orders', { token: early.token })).body.orders).toHaveLength(1);
  });

  it('no token / staff token -> UNAUTHORIZED', async () => {
    expectError(await post('/public/orders', { items: [line(fx.item('Kheer').id)] }), 'UNAUTHORIZED');
    expectError(await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: await fx.token('waiter') }), 'UNAUTHORIZED');
    expectError(await get('/public/orders'), 'UNAUTHORIZED');
  });

  it('out-of-stock item still in the cart -> ITEM_UNAVAILABLE', async () => {
    const kheer = fx.item('Kheer');
    const { token, deviceId } = await fx.join('1');
    expectOk(await patch(`/items/${kheer.id}/availability`, { available: false }, { token: await fx.token('kitchen') }));
    const res = await post('/public/orders', { items: [line(kheer.id), line(fx.item('Gulab').id)] }, { token, deviceId });
    expectError(res, 'ITEM_UNAVAILABLE');
    expect(res.body.error.details.items[0].item_id).toBe(kheer.id);
    // nothing was ordered, table still free
    const tables = (await get('/tables', { token: await fx.token('waiter') })).body.tables;
    expect(tables.find((t: { label: string }) => t.label === '1').status).toBe('free');
  });

  it('unknown item -> ITEM_UNAVAILABLE; size missing / foreign add-on / too many add-ons -> VALIDATION_ERROR', async () => {
    const { token, deviceId } = await fx.join('1');
    const pizza = fx.item('Chicken Fajita Pizza');
    const burger = fx.item('Zinger');
    expectError(await post('/public/orders', { items: [line('01NOTANITEM')] }, { token, deviceId }), 'ITEM_UNAVAILABLE');
    expectError(await post('/public/orders', { items: [line(pizza.id)] }, { token, deviceId }), 'VALIDATION_ERROR');
    expectError(await post('/public/orders', { items: [line(pizza.id, 1, { variant_id: fx.item('Chicken Karahi').variant_ids[0] })] }, { token, deviceId }), 'VALIDATION_ERROR');
    expectError(await post('/public/orders', { items: [line(burger.id, 1, { addons: [{ addon_id: pizza.addon_ids[0], qty: 1 }] })] }, { token, deviceId }), 'VALIDATION_ERROR');
    expectError(await post('/public/orders', { items: [line(burger.id, 1, { addons: [{ addon_id: burger.addon_ids[1], qty: 2 }] })] }, { token, deviceId }), 'VALIDATION_ERROR');
    expectError(await post('/public/orders', { items: [] }, { token, deviceId }), 'VALIDATION_ERROR');
  });

  it('more than 30 items in one order -> TOO_MANY_ITEMS', async () => {
    const { token, deviceId } = await fx.join('1');
    const res = await post('/public/orders', { items: [line(fx.item('Kheer').id, 20), line(fx.item('Gulab').id, 11)] }, { token, deviceId });
    expectError(res, 'TOO_MANY_ITEMS');
    expectOk(await post('/public/orders', { items: [line(fx.item('Kheer').id, 20), line(fx.item('Gulab').id, 10)] }, { token, deviceId }), 201);
  });

  it('same client_order_id retried -> same order, never a double', async () => {
    const { token, deviceId } = await fx.join('7');
    const body = { items: [line(fx.item('Kheer').id)], client_order_id: 'retry-abc-123' };
    const r1 = await post('/public/orders', body, { token, deviceId });
    const r2 = await post('/public/orders', body, { token, deviceId });
    expectOk(r1, 201);
    expect(r2.body.order.id).toBe(r1.body.order.id);
    const orders = (await get('/orders', { token: await fx.token('kitchen') })).body.orders;
    expect(orders).toHaveLength(1);
  });

  it('rate limit: one order per session every 20 seconds', async () => {
    fx = await reset({ limits: { order_interval_ms: 20_000 } });
    const a = await fx.join('1');
    const r1 = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: a.token, deviceId: a.deviceId });
    expectOk(r1, 201);
    const r2 = await post('/public/orders', { items: [line(fx.item('Gulab').id)] }, { token: r1.body.session_token, deviceId: a.deviceId });
    expectError(r2, 'RATE_LIMITED');
    expect(r2.body.error.details.retry_after_ms).toBeGreaterThan(0);
    // another phone at the same table shares the session limit
    const b = await fx.join('1');
    expectError(await post('/public/orders', { items: [line(fx.item('Gulab').id)] }, { token: b.token, deviceId: b.deviceId }), 'RATE_LIMITED');
    // other tables are not affected
    const c = await fx.join('2');
    expectOk(await post('/public/orders', { items: [line(fx.item('Gulab').id)] }, { token: c.token, deviceId: c.deviceId }), 201);
    await advanceClock(20_500);
    expectOk(await post('/public/orders', { items: [line(fx.item('Gulab').id)] }, { token: r1.body.session_token, deviceId: a.deviceId }), 201);
  });

  it('closed session token cannot order (SESSION_CLOSED); scanning again starts a new session', async () => {
    const a = await fx.join('6');
    const o = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: a.token, deviceId: a.deviceId });
    const early = await fx.join('6'); // joined during the session
    const cashier = await fx.token('cashier');
    const kitchen = await fx.token('kitchen');
    const waiter = await fx.token('waiter');
    expectOk(await patch(`/orders/${o.body.order.id}/status`, { status: 'ready' }, { token: kitchen }));
    expectOk(await patch(`/orders/${o.body.order.id}/status`, { status: 'served' }, { token: waiter }));
    expectOk(await post(`/sessions/${o.body.session_id}/close`, undefined, { token: cashier }));
    expectError(await post('/public/orders', { items: [line(fx.item('Gulab').id)] }, { token: o.body.session_token, deviceId: a.deviceId }), 'SESSION_CLOSED');
    expectError(await get('/public/orders', { token: o.body.session_token }), 'SESSION_CLOSED');
    expectError(await post('/public/calls', { type: 'waiter' }, { token: early.token, deviceId: early.deviceId }), 'SESSION_CLOSED');
    // a token from before the session (joined while free) is stale too
    expectError(await post('/public/orders', { items: [line(fx.item('Gulab').id)] }, { token: a.token, deviceId: a.deviceId }), 'SESSION_CLOSED');
    const again = await fx.join('6');
    const o2 = await post('/public/orders', { items: [line(fx.item('Gulab').id)] }, { token: again.token, deviceId: again.deviceId });
    expectOk(o2, 201);
    expect(o2.body.session_id).not.toBe(o.body.session_id);
    expect(o2.body.order.is_addon).toBe(false);
  });

  it('blocked phone cannot order or call', async () => {
    const deviceId = newDeviceId();
    const a = await fx.join('1', deviceId);
    expectOk(await post(`/devices/${deviceId}/block`, undefined, { token: await fx.token('waiter') }));
    expectError(await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: a.token, deviceId }), 'DEVICE_BLOCKED');
    expectError(await post('/public/calls', { type: 'water' }, { token: a.token, deviceId }), 'DEVICE_BLOCKED');
    expectError(await post('/public/session/join', { table: '1', qr_token: fx.table('1').qr_token }, { deviceId }), 'DEVICE_BLOCKED');
  });
});

describe('approval mode (Section 11)', () => {
  it('"first": first order of a new session waits for the waiter, later ones go straight to the kitchen', async () => {
    expectOk(await put('/admin/settings', { order_approval: 'first' }, { token: await fx.token('owner') }));
    const kitchen = await fx.token('kitchen');
    const waiter = await fx.token('waiter');
    const a = await fx.join('8');
    const first = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: a.token, deviceId: a.deviceId });
    expect(first.body.order.status).toBe('pending_approval');
    const tables = (await get('/tables', { token: waiter })).body.tables;
    expect(tables.find((t: { label: string }) => t.label === '8')).toMatchObject({ attention: true, pending_approval: 1 });
    // kitchen board (new/preparing/ready) does not show it yet
    expect((await get('/orders?status=new,preparing,ready', { token: kitchen })).body.orders).toHaveLength(0);
    const approved = await post(`/orders/${first.body.order.id}/approve`, undefined, { token: waiter });
    expectOk(approved);
    expect(approved.body.order.status).toBe('new');
    expect(approved.body.order.accepted_at).toBeGreaterThan(0);
    expect((await get('/orders?status=new', { token: kitchen })).body.orders).toHaveLength(1);
    const second = await post('/public/orders', { items: [line(fx.item('Gulab').id)] }, { token: first.body.session_token, deviceId: a.deviceId });
    expect(second.body.order.status).toBe('new');
  });

  it('"all": every QR order needs approval; staff orders never do', async () => {
    expectOk(await put('/admin/settings', { order_approval: 'all' }, { token: await fx.token('owner') }));
    const a = await fx.join('1');
    const o1 = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: a.token, deviceId: a.deviceId });
    await post(`/orders/${o1.body.order.id}/approve`, undefined, { token: await fx.token('cashier') });
    const o2 = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: o1.body.session_token, deviceId: a.deviceId });
    expect(o2.body.order.status).toBe('pending_approval');
    const manual = await post('/orders', { table_id: fx.table('1').id, items: [line(fx.item('Gulab').id)] }, { token: await fx.token('waiter') });
    expect(manual.body.order.status).toBe('new');
  });

  it('rejecting the only order frees the table again', async () => {
    expectOk(await put('/admin/settings', { order_approval: 'first' }, { token: await fx.token('owner') }));
    const waiter = await fx.token('waiter');
    const a = await fx.join('3');
    const o = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: a.token, deviceId: a.deviceId });
    expectError(await post(`/orders/${o.body.order.id}/reject`, {}, { token: waiter }), 'VALIDATION_ERROR');
    const rej = await post(`/orders/${o.body.order.id}/reject`, { reason: 'Not at this table' }, { token: waiter });
    expectOk(rej);
    expect(rej.body.order).toMatchObject({ status: 'rejected', cancel_reason: 'Not at this table' });
    const t3 = (await get('/tables', { token: waiter })).body.tables.find((t: { label: string }) => t.label === '3');
    expect(t3).toMatchObject({ status: 'free', current_session_id: null });
    expectError(await post(`/orders/${o.body.order.id}/approve`, undefined, { token: waiter }), 'INVALID_STATUS_TRANSITION');
    expectError(await post(`/orders/${o.body.order.id}/reject`, { reason: 'again' }, { token: waiter }), 'INVALID_STATUS_TRANSITION');
  });

  it('kitchen cannot approve', async () => {
    expectOk(await put('/admin/settings', { order_approval: 'first' }, { token: await fx.token('owner') }));
    const a = await fx.join('3');
    const o = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: a.token, deviceId: a.deviceId });
    expectError(await post(`/orders/${o.body.order.id}/approve`, undefined, { token: await fx.token('kitchen') }), 'FORBIDDEN');
  });
});

describe('many phones at once (Section 15)', () => {
  it('10 phones on 10 tables order at the same moment: no order missing, none doubled', async () => {
    const owner = await fx.token('owner');
    for (const label of ['9', '10']) expectOk(await post('/admin/tables', { label }, { token: owner }), 201);
    const tables = (await get('/admin/tables', { token: owner })).body.tables as { label: string; qr_token: string }[];
    const phones = await Promise.all(
      tables.slice(0, 10).map(async (t) => {
        const deviceId = newDeviceId();
        const r = await post('/public/session/join', { table: t.label, qr_token: t.qr_token }, { deviceId });
        return { token: r.body.session_token as string, deviceId };
      }),
    );
    const results = await Promise.all(
      phones.map((p, i) => post('/public/orders', { items: [line(fx.item('Doodh Patti Chai').id, (i % 3) + 1)], client_order_id: `burst-${i}-xxxxxxxx` }, { token: p.token, deviceId: p.deviceId })),
    );
    for (const r of results) expectOk(r, 201);
    const orders = (await get('/orders', { token: await fx.token('kitchen') })).body.orders as { id: string; day_no: number }[];
    expect(orders).toHaveLength(10);
    expect(new Set(orders.map((o) => o.day_no)).size).toBe(10);
    expect(orders.map((o) => o.day_no).sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('5 phones at the SAME table order together: one session, 5 orders', async () => {
    const phones = await Promise.all([1, 2, 3, 4, 5].map(() => fx.join('2')));
    const results = await Promise.all(phones.map((p) => post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: p.token, deviceId: p.deviceId })));
    for (const r of results) expectOk(r, 201);
    expect(new Set(results.map((r) => r.body.session_id)).size).toBe(1);
    expect(results.filter((r) => r.body.order.is_addon === false)).toHaveLength(1);
  });
});
