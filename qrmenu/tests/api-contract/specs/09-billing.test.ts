/** Phase 2: bills, discount limits, payments, void, cancel after the bill (spec Sections 4, 5). */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  BillPreviewResponseSchema,
  BillResponseSchema,
  BillsResponseSchema,
  PaymentResponseSchema,
  SessionCloseResponseSchema,
} from '@qrmenu/shared';
import { expectError, expectOk, expectSchema, Fixture, get, line, openWs, patch, post, put as putRaw, reset } from '../lib/api';

let fx: Fixture;
beforeEach(async () => {
  fx = await reset();
});

async function waiterOrder(label: string, items: unknown[]) {
  const res = await post('/orders', { table_id: fx.table(label).id, items }, { token: await fx.token('waiter') });
  expectOk(res, 201);
  return res.body.order as { id: string; session_id: string; day_no: number };
}

async function serve(orderId: string) {
  expectOk(await patch(`/orders/${orderId}/status`, { status: 'ready' }, { token: await fx.token('kitchen') }));
  expectOk(await patch(`/orders/${orderId}/status`, { status: 'served' }, { token: await fx.token('waiter') }));
}

/** 3 orders on table 3: 2 Kheer | 1 Kheer + Zinger with extra cheese | Chicken Karahi (Full). Subtotal Rs 4,000. */
async function threeOrders(label = '3') {
  const kheer = fx.item('Kheer').id;
  const zinger = fx.item('Zinger');
  const karahi = fx.item('Chicken Karahi');
  const o1 = await waiterOrder(label, [line(kheer, 2)]);
  const o2 = await waiterOrder(label, [line(kheer, 1), line(zinger.id, 1, { addons: [{ addon_id: zinger.addon_ids[0], qty: 1 }] })]);
  const o3 = await waiterOrder(label, [line(karahi.id, 1, { variant_id: karahi.variant_ids[1] })]);
  return { orders: [o1, o2, o3], sessionId: o1.session_id };
}

describe('one session, three orders, one bill', () => {
  it('preview merges the lines of all orders and calculates tax and rounding', async () => {
    const { sessionId, orders } = await threeOrders();
    const res = await get(`/sessions/${sessionId}/bill`, { token: await fx.token('cashier') });
    expectOk(res);
    const p = expectSchema(BillPreviewResponseSchema, res.body);
    expect(p.orders.map((o) => o.id)).toEqual(orders.map((o) => o.id));
    const kheer = p.lines.find((l) => l.name_en === 'Kheer')!;
    expect(kheer).toMatchObject({ qty: 3, unit_price: 25000, amount: 75000 });
    expect(p.lines.find((l) => l.name_en.startsWith('Zinger'))).toMatchObject({ qty: 1, unit_price: 65000, amount: 65000 });
    expect(p.lines.find((l) => l.name_en === 'Chicken Karahi')).toMatchObject({ variant_en: 'Full', qty: 1, amount: 260000 });
    // demo settings: tax 16% exclusive, no service charge, rounding Rs 1
    expect(p.breakdown).toMatchObject({ subtotal: 400000, discount_amount: 0, service_charge: 0, tax: 64000, rounding: 0, total: 464000 });
    expect(p).toMatchObject({ bill: null, pending_orders: 0, active_orders: 3, discount_limit_bp: 1000, table: { label: '3' } });
    // a discount can be previewed without saving
    const d = await get(`/sessions/${sessionId}/bill?discount_type=percent&discount_value=1000`, { token: await fx.token('cashier') });
    expect(d.body.breakdown).toMatchObject({ discount_amount: 40000, tax: 57600, total: 417600 });
    expect((await get(`/sessions/${sessionId}/bill`, { token: await fx.token('owner') })).body.discount_limit_bp).toBeNull();
  });

  it('making the bill: one bill for all orders, table shows "bill printed", no more orders, numbers continue', async () => {
    const cashier = await fx.token('cashier');
    const { sessionId } = await threeOrders('3');
    const res = await post(`/sessions/${sessionId}/bill`, { print: false }, { token: cashier });
    expectOk(res);
    const { bill, session } = expectSchema(BillResponseSchema, res.body);
    expect(bill).toMatchObject({ bill_no: 1, status: 'open', total: 464000, paid: 0, balance: 464000, order_nos: [1, 2, 3], table_label: '3', printed_count: 0 });
    expect(bill.waiter_name).toBe(fx.user('waiter').name);
    expect(bill.created_by_name).toBe(fx.user('cashier').name);
    expect(session).toMatchObject({ status: 'bill_printed' });
    const t3 = (await get('/tables', { token: cashier })).body.tables.find((t: { label: string }) => t.label === '3');
    expect(t3.status).toBe('bill_printed');
    // after the bill, the table cannot add orders (staff or QR)
    expectError(await post('/orders', { table_id: fx.table('3').id, items: [line(fx.item('Kheer').id)] }, { token: await fx.token('waiter') }), 'SESSION_CLOSED');
    const phone = await fx.join('3');
    expectError(await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: phone.token, deviceId: phone.deviceId }), 'SESSION_CLOSED');
    // next table's bill gets the next number
    const o = await waiterOrder('4', [line(fx.item('Kheer').id)]);
    const b2 = await post(`/sessions/${o.session_id}/bill`, { print: false }, { token: cashier });
    expect(b2.body.bill.bill_no).toBe(2);
    const list = expectSchema(BillsResponseSchema, (await get('/bills', { token: cashier })).body);
    expect(list.bills.map((b) => b.bill_no)).toEqual([2, 1]);
    const one = await get(`/bills/${bill.id}`, { token: cashier });
    expectOk(one);
    expect(expectSchema(BillResponseSchema, one.body).bill.lines).toHaveLength(3);
    expectError(await get('/bills/nope', { token: cashier }), 'NOT_FOUND');
    expectError(await get(`/sessions/${sessionId}/bill`, { token: await fx.token('waiter') }), 'FORBIDDEN');
  });

  it('revising the unpaid bill keeps its number; waiting orders block the bill', async () => {
    const cashier = await fx.token('cashier');
    const { sessionId } = await threeOrders('3');
    const first = await post(`/sessions/${sessionId}/bill`, { discount: { type: 'percent', value: 1000 }, discount_reason: 'regular', print: false }, { token: cashier });
    expect(first.body.bill).toMatchObject({ bill_no: 1, discount_amount: 40000, total: 417600, discount_reason: 'regular' });
    const rev = await post(`/sessions/${sessionId}/bill`, { discount: { type: 'amount', value: 20000 }, print: false }, { token: cashier });
    expectOk(rev);
    expect(rev.body.bill).toMatchObject({ id: first.body.bill.id, bill_no: 1, discount_type: 'amount', discount_amount: 20000, total: 440800 });
    // without "discount" the old discount stays
    const again = await post(`/sessions/${sessionId}/bill`, { print: false }, { token: cashier });
    expect(again.body.bill.discount_amount).toBe(20000);

    // QR order waiting for approval
    await put('/admin/settings', { order_approval: 'all' });
    const phone = await fx.join('5');
    const q = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: phone.token, deviceId: phone.deviceId });
    expectError(await post(`/sessions/${q.body.session_id}/bill`, {}, { token: cashier }), 'ACTIVE_ORDERS');
  });
});

async function put(path: string, body: unknown) {
  const res = await putRaw(path, body, { token: await fx.token('owner') });
  expectOk(res);
  return res;
}

describe('discount limits (cashier 10%, manager 25%, owner unlimited)', () => {
  it('cashier above the limit needs an Owner/Manager PIN', async () => {
    const cashier = await fx.token('cashier');
    const { sessionId } = await threeOrders('3');
    const pct = (value: number) => ({ type: 'percent', value });
    const over = await post(`/sessions/${sessionId}/bill`, { discount: pct(1500), print: false }, { token: cashier });
    expectError(over, 'DISCOUNT_LIMIT');
    expect(over.body.error.details).toMatchObject({ limit_bp: 1000, requested_bp: 1500 });
    // an amount discount is checked as a percent of the subtotal too (Rs 600 of Rs 4,000 = 15%)
    expectError(await post(`/sessions/${sessionId}/bill`, { discount: { type: 'amount', value: 60000 }, print: false }, { token: cashier }), 'DISCOUNT_LIMIT');
    const manager = fx.user('manager');
    const owner = fx.user('owner');
    expectError(await post(`/sessions/${sessionId}/bill`, { discount: pct(1500), approval: { user_id: manager.id, pin: '0000' }, print: false }, { token: cashier }), 'INVALID_PIN');
    // the manager may approve up to 25% only
    expectError(await post(`/sessions/${sessionId}/bill`, { discount: pct(3000), approval: { user_id: manager.id, pin: manager.pin }, print: false }, { token: cashier }), 'DISCOUNT_LIMIT');
    const ok = await post(`/sessions/${sessionId}/bill`, { discount: pct(1500), approval: { user_id: manager.id, pin: manager.pin }, print: false }, { token: cashier });
    expectOk(ok);
    expect(ok.body.bill).toMatchObject({ discount_amount: 60000, discount_by: manager.id, created_by: fx.user('cashier').id });
    const big = await post(`/sessions/${sessionId}/bill`, { discount: pct(5000), approval: { user_id: owner.id, pin: owner.pin }, print: false }, { token: cashier });
    expect(big.body.bill).toMatchObject({ discount_amount: 200000, discount_by: owner.id });
    expectError(await post(`/sessions/${sessionId}/bill`, { discount: pct(10001) }, { token: cashier }), 'VALIDATION_ERROR');
  });

  it('manager alone up to 25%; owner any amount; 100% discount means nothing to pay', async () => {
    const { sessionId } = await threeOrders('3');
    expectOk(await post(`/sessions/${sessionId}/bill`, { discount: { type: 'percent', value: 2500 }, print: false }, { token: await fx.token('manager') }));
    expectError(await post(`/sessions/${sessionId}/bill`, { discount: { type: 'percent', value: 2600 }, print: false }, { token: await fx.token('manager') }), 'DISCOUNT_LIMIT');
    const free = await post(`/sessions/${sessionId}/bill`, { discount: { type: 'percent', value: 10000 }, discount_reason: 'owner guest', print: false }, { token: await fx.token('owner') });
    expectOk(free);
    expect(free.body.bill).toMatchObject({ total: 0, status: 'paid' });
    expect(free.body.session).toMatchObject({ status: 'closed' });
  });
});

describe('payments', () => {
  it('split payment cash + card; the last payment closes the session and frees the table', async () => {
    const cashier = await fx.token('cashier');
    const { sessionId, orders } = await threeOrders('3');
    for (const o of orders) await serve(o.id);
    const bill = (await post(`/sessions/${sessionId}/bill`, { print: false }, { token: cashier })).body.bill;
    const waiterWs = await openWs({ token: await fx.token('waiter') });
    const kitchenWs = await openWs({ token: await fx.token('kitchen') });
    await waiterWs.waitFor((m) => m.type === 'hello');
    await kitchenWs.waitFor((m) => m.type === 'hello');

    expectError(await post(`/bills/${bill.id}/payments`, { method: 'cash', amount: 464001 }, { token: cashier }), 'VALIDATION_ERROR');
    expectError(await post(`/bills/${bill.id}/payments`, { method: 'card', amount: 100000, tendered: 100000 }, { token: cashier }), 'VALIDATION_ERROR');
    expectError(await post(`/bills/${bill.id}/payments`, { method: 'cash', amount: 100000, tendered: 50000 }, { token: cashier }), 'VALIDATION_ERROR');
    expectError(await post(`/bills/${bill.id}/payments`, { method: 'cash', amount: 0 }, { token: cashier }), 'VALIDATION_ERROR');
    expectError(await post(`/bills/${bill.id}/payments`, { method: 'cash', amount: 1000 }, { token: await fx.token('waiter') }), 'FORBIDDEN');

    const cash = await post(`/bills/${bill.id}/payments`, { method: 'cash', amount: 200000, tendered: 500000 }, { token: cashier });
    expectOk(cash, 201);
    const c = expectSchema(PaymentResponseSchema, cash.body);
    expect(c).toMatchObject({ completed: false, bill: { status: 'open', paid: 200000, balance: 264000 }, payment: { method: 'cash', amount: 200000, tendered: 500000, change: 300000 } });
    expect(c.session?.status).toBe('bill_printed');
    const card = await post(`/bills/${bill.id}/payments`, { method: 'card', amount: 264000, reference: '4321' }, { token: cashier });
    const k = expectSchema(PaymentResponseSchema, card.body);
    expect(k).toMatchObject({ completed: true, bill: { status: 'paid', paid: 464000, balance: 0 }, session: { status: 'closed' } });
    expect(k.bill.payments.map((p) => [p.method, p.amount])).toEqual([['cash', 200000], ['card', 264000]]);
    expect(k.bill.paid_at).toBeGreaterThan(0);
    const t3 = (await get('/tables', { token: cashier })).body.tables.find((t: { label: string }) => t.label === '3');
    expect(t3).toMatchObject({ status: 'free', current_session_id: null });
    expectError(await post(`/bills/${bill.id}/payments`, { method: 'cash', amount: 100 }, { token: cashier }), 'BILL_PAID');
    // bill.updated reaches the waiter but not the kitchen
    const ev = await waiterWs.waitFor((m) => m.type === 'bill.updated' && m.data.status === 'paid');
    expect(ev.data.bill_no).toBe(1);
    expect(kitchenWs.messages.some((m) => m.type === 'bill.updated')).toBe(false);
    waiterWs.close();
    kitchenWs.close();
  });

  it('paid while food is still cooking: table stays until served, then staff frees it', async () => {
    const cashier = await fx.token('cashier');
    const o = await waiterOrder('2', [line(fx.item('Kheer').id, 2)]);
    const bill = (await post(`/sessions/${o.session_id}/bill`, { print: false }, { token: cashier })).body.bill;
    const pay = await post(`/bills/${bill.id}/payments`, { method: 'jazzcash', amount: bill.total, reference: 'TX-99' }, { token: cashier });
    expect(pay.body).toMatchObject({ completed: true, session: { status: 'bill_printed' }, bill: { status: 'paid' } });
    expectError(await post(`/sessions/${o.session_id}/close`, undefined, { token: cashier }), 'ACTIVE_ORDERS');
    await serve(o.id);
    const res = await post(`/sessions/${o.session_id}/close`, undefined, { token: cashier });
    expectOk(res);
    const body = expectSchema(SessionCloseResponseSchema, res.body);
    expect(body.session.status).toBe('closed');
    expect(body.table).toMatchObject({ status: 'free', current_session_id: null });
  });
});

describe('cancel, void and reprint after the bill', () => {
  it('cancelling an order revises the unpaid bill; cancelling everything voids it and frees the table', async () => {
    const cashier = await fx.token('cashier');
    const a = await waiterOrder('6', [line(fx.item('Kheer').id, 2)]);
    const b = await waiterOrder('6', [line(fx.item('Gulab').id, 1)]);
    const bill = (await post(`/sessions/${a.session_id}/bill`, { print: false }, { token: cashier })).body.bill;
    expect(bill.subtotal).toBe(70000);
    expectError(await post(`/orders/${b.id}/cancel`, { reason: '' }, { token: cashier }), 'VALIDATION_ERROR');
    expectOk(await post(`/orders/${b.id}/cancel`, { reason: 'customer changed mind' }, { token: cashier }));
    const revised = (await get(`/bills/${bill.id}`, { token: cashier })).body.bill;
    expect(revised).toMatchObject({ bill_no: bill.bill_no, subtotal: 50000, total: 58000, order_nos: [a.day_no] });
    expectOk(await post(`/orders/${a.id}/cancel`, { reason: 'left without eating' }, { token: cashier }));
    const voided = (await get(`/bills/${bill.id}`, { token: cashier })).body;
    expect(voided.bill).toMatchObject({ status: 'void', void_reason: 'All orders cancelled' });
    expect(voided.session).toMatchObject({ status: 'closed' });
  });

  it('a paid bill locks its orders; a Manager can void an unpaid bill and the table orders again', async () => {
    const cashier = await fx.token('cashier');
    const a = await waiterOrder('7', [line(fx.item('Kheer').id)]);
    const bill = (await post(`/sessions/${a.session_id}/bill`, { print: false }, { token: cashier })).body.bill;
    expectError(await post(`/bills/${bill.id}/void`, { reason: 'wrong table' }, { token: cashier }), 'FORBIDDEN');
    const v = await post(`/bills/${bill.id}/void`, { reason: 'customer wants more food' }, { token: await fx.token('manager') });
    expectOk(v);
    expect(expectSchema(BillResponseSchema, v.body)).toMatchObject({ bill: { status: 'void', void_reason: 'customer wants more food' }, session: { status: 'open' } });
    expectError(await post(`/bills/${bill.id}/void`, { reason: 'again' }, { token: await fx.token('manager') }), 'CONFLICT');
    expectError(await post(`/bills/${bill.id}/payments`, { method: 'cash', amount: 100 }, { token: cashier }), 'CONFLICT');
    // the table can order again; the new bill takes the next number
    const more = await waiterOrder('7', [line(fx.item('Gulab').id)]);
    expect(more.session_id).toBe(a.session_id);
    const bill2 = (await post(`/sessions/${a.session_id}/bill`, { print: false }, { token: cashier })).body.bill;
    expect(bill2.bill_no).toBe(bill.bill_no + 1);
    expect(bill2.subtotal).toBe(45000);
    // pay part: orders can no longer change; void is refused
    expectOk(await post(`/bills/${bill2.id}/payments`, { method: 'cash', amount: 1000 }, { token: cashier }), 201);
    expectError(await post(`/orders/${more.id}/cancel`, { reason: 'mistake' }, { token: cashier }), 'BILL_PAID');
    expectError(await post(`/bills/${bill2.id}/void`, { reason: 'mistake' }, { token: await fx.token('manager') }), 'BILL_PAID');
    expectError(await post(`/sessions/${a.session_id}/bill`, { print: false }, { token: cashier }), 'BILL_PAID');
  });

  it('print and reprint count (no printer set up: no job, still counted)', async () => {
    const cashier = await fx.token('cashier');
    const a = await waiterOrder('8', [line(fx.item('Kheer').id)]);
    const made = await post(`/sessions/${a.session_id}/bill`, {}, { token: cashier });
    expect(made.body).toMatchObject({ print_job: null, bill: { printed_count: 1 } });
    const re = await post(`/bills/${made.body.bill.id}/print`, {}, { token: cashier });
    expectOk(re);
    expect(expectSchema(BillResponseSchema, re.body).bill.printed_count).toBe(2);
  });
});
