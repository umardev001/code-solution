/**
 * Phase 5 (spec Section 14, "v1 features"): table transfer / merge, takeaway / delivery tickets,
 * item-level KDS with stations, CANCEL KOT, the customer's running bill, hourly / staff /
 * cancellation reports, the audit log viewer, and licensing + the 14 day trial.
 *
 * Licensing: no private key exists in this repository. The tests make their own Ed25519 key pair,
 * tell the server (test API only) to trust its public key, and sign licenses with it.
 */
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  AdminLicenseResponseSchema,
  AuditResponseSchema,
  BillPreviewResponseSchema,
  BillResponseSchema,
  CancellationsReportSchema,
  HourlyReportSchema,
  LicenseStatusSchema,
  OrderResponseSchema,
  OrdersResponseSchema,
  PrintJobsResponseSchema,
  PrinterResponseSchema,
  PublicBillResponseSchema,
  PublicOrdersResponseSchema,
  SessionsResponseSchema,
  StaffReportSchema,
  StationsResponseSchema,
  TableMoveResponseSchema,
  TablesResponseSchema,
  type LicensePayload,
  type Order,
  type SlipDoc,
} from '@qrmenu/shared';
import { advanceClock, expectError, expectOk, expectSchema, Fixture, get, line, openWs, patch, post, put, reset, type WsClient } from '../lib/api';
import { PrinterSink } from '../lib/printer-sink';

const DAY = 24 * 60 * 60 * 1000;
let fx: Fixture;
const sockets: WsClient[] = [];
const sinks: PrinterSink[] = [];
beforeEach(async () => {
  fx = await reset({ limits: { print_retry_ms: 150 } });
});
afterEach(async () => {
  while (sockets.length) sockets.pop()!.close();
  await Promise.all(sinks.splice(0).map((s) => s.close()));
});

async function ws(q: Record<string, string>) {
  const c = await openWs(q);
  sockets.push(c);
  await c.waitFor((m) => m.type === 'hello');
  return c;
}

async function staffOrder(role: 'waiter' | 'cashier' | 'manager', body: Record<string, unknown>): Promise<Order> {
  const res = await post('/orders', body, { token: await fx.token(role) });
  expectOk(res, 201);
  return expectSchema(OrderResponseSchema, res.body).order;
}
const tableOrder = (label: string, items: unknown[]) => staffOrder('waiter', { table_id: fx.table(label).id, items });

async function setStatus(orderId: string, status: 'preparing' | 'ready' | 'served') {
  const role = status === 'served' ? 'waiter' : 'kitchen';
  expectOk(await patch(`/orders/${orderId}/status`, { status }, { token: await fx.token(role) }));
}

async function settings(body: Record<string, unknown>) {
  expectOk(await put('/admin/settings', body, { token: await fx.token('owner') }));
}

async function tableStatus(label: string) {
  const res = await get('/tables', { token: await fx.token('waiter') });
  expectOk(res);
  return expectSchema(TablesResponseSchema, res.body).tables.find((t) => t.label === label)!;
}

const categoryId = (name: string) => fx.data.categories.find((c) => c.name_en === name)!.id;
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

function slipText(slip: SlipDoc): string {
  return slip.blocks
    .map((b) => (b.t === 'text' ? b.text : b.t === 'row' ? b.cols.map((c) => c.text).join(' | ') : ''))
    .filter(Boolean)
    .join('\n');
}

// =====================================================================================
describe('table transfer', () => {
  it('moves the session, its orders and calls to a free table; the customer phone and the kitchen follow', async () => {
    const phone = await fx.join('1');
    const o = await post('/public/orders', { items: [line(fx.item('Kheer').id, 2)] }, { token: phone.token, deviceId: phone.deviceId });
    expectOk(o, 201);
    expectOk(await post('/public/calls', { type: 'water' }, { token: o.body.session_token, deviceId: phone.deviceId }), 201);
    const kitchen = await ws({ token: await fx.token('kitchen') });
    const waiter = await fx.token('waiter');

    const res = await post(`/tables/${fx.table('1').id}/transfer`, { to_table_id: fx.table('7').id }, { token: waiter });
    expectOk(res);
    const mv = expectSchema(TableMoveResponseSchema, res.body);
    expect(mv.moved_orders).toBe(1);
    expect(mv.session).toMatchObject({ id: o.body.session_id, table_id: fx.table('7').id, status: 'open', kind: 'dine_in' });
    expect(mv.from_table).toMatchObject({ label: '1', status: 'free', current_session_id: null });
    expect(mv.to_table).toMatchObject({ label: '7', status: 'occupied', current_session_id: o.body.session_id });

    // the kitchen sees the new table number on the ticket
    const ev = await kitchen.waitFor((m) => m.type === 'order.updated' && m.data?.id === o.body.order.id);
    expect(ev.data).toMatchObject({ table_id: fx.table('7').id, table_label: '7' });
    const order = (await get(`/orders/${o.body.order.id}`, { token: waiter })).body.order;
    expect(order).toMatchObject({ table_label: '7', session_id: mv.session.id });
    // the open call went along
    const calls = (await get('/calls', { token: waiter })).body.calls as { table_label: string; status: string }[];
    expect(calls.filter((c) => c.status === 'open').map((c) => c.table_label)).toEqual(['7']);

    // the customer's phone keeps working and now orders for table 7
    const tok = o.body.session_token;
    const mine = await get('/public/orders', { token: tok, deviceId: phone.deviceId });
    expectOk(mine);
    const po = expectSchema(PublicOrdersResponseSchema, mine.body);
    expect(po.table.label).toBe('7');
    expect(po.orders).toHaveLength(1);
    const more = await post('/public/orders', { items: [line(fx.item('Gulab Jamun').id)] }, { token: tok, deviceId: phone.deviceId });
    expectOk(more, 201);
    expect(more.body).toMatchObject({ session_id: mv.session.id, order: { is_addon: true } });
    expect((await get(`/orders/${more.body.order.id}`, { token: waiter })).body.order).toMatchObject({ table_label: '7' });

    // one bill for everything on table 7
    const bill = await get(`/sessions/${mv.session.id}/bill`, { token: await fx.token('cashier') });
    expectOk(bill);
    expect(expectSchema(BillPreviewResponseSchema, bill.body).breakdown.subtotal).toBe(70000);

    // table 1 is free for the next guests
    expect((await tableStatus('1')).status).toBe('free');
  });

  it('refuses an occupied table (TABLE_OCCUPIED), a free source, the same table; kitchen staff cannot move tables', async () => {
    await tableOrder('1', [line(fx.item('Kheer').id)]);
    await tableOrder('2', [line(fx.item('Kheer').id)]);
    const waiter = await fx.token('waiter');
    const t1 = fx.table('1').id;
    expectError(await post(`/tables/${t1}/transfer`, { to_table_id: fx.table('2').id }, { token: waiter }), 'TABLE_OCCUPIED');
    expectError(await post(`/tables/${fx.table('3').id}/transfer`, { to_table_id: fx.table('4').id }, { token: waiter }), 'CONFLICT');
    expectError(await post(`/tables/${t1}/transfer`, { to_table_id: t1 }, { token: waiter }), 'VALIDATION_ERROR');
    expectError(await post(`/tables/${t1}/transfer`, { to_table_id: 'nope' }, { token: waiter }), 'NOT_FOUND');
    expectError(await post(`/tables/${t1}/transfer`, {}, { token: waiter }), 'VALIDATION_ERROR');
    expectError(await post(`/tables/${t1}/transfer`, { to_table_id: fx.table('5').id }, { token: await fx.token('kitchen') }), 'FORBIDDEN');
  });

  it('a table with a printed bill moves with its bill (still "bill printed")', async () => {
    const o = await tableOrder('3', [line(fx.item('Kheer').id, 2)]);
    const b = await post(`/sessions/${o.session_id}/bill`, { print: false }, { token: await fx.token('cashier') });
    expectOk(b);
    const res = await post(`/tables/${fx.table('3').id}/transfer`, { to_table_id: fx.table('8').id }, { token: await fx.token('manager') });
    expectOk(res);
    expect(res.body.to_table).toMatchObject({ status: 'bill_printed' });
    const bill = expectSchema(BillResponseSchema, (await get(`/bills/${b.body.bill.id}`, { token: await fx.token('cashier') })).body).bill;
    expect(bill.table_label).toBe('8');
  });
});

// =====================================================================================
describe('table merge', () => {
  it('joins two running tables into one session and one bill; phones of the merged table follow', async () => {
    const p3 = await fx.join('3');
    const o3 = await post('/public/orders', { items: [line(fx.item('Kheer').id, 2)] }, { token: p3.token, deviceId: p3.deviceId });
    expectOk(o3, 201);
    const tok3 = o3.body.session_token;
    const o4 = await tableOrder('4', [line(fx.item('Chicken Tikka').id, 1)]);
    const cust3 = await ws({ session_token: tok3, device_id: p3.deviceId });

    const res = await post(`/tables/${fx.table('3').id}/merge`, { into_table_id: fx.table('4').id }, { token: await fx.token('waiter') });
    expectOk(res);
    const mv = expectSchema(TableMoveResponseSchema, res.body);
    expect(mv.moved_orders).toBe(1);
    expect(mv.session).toMatchObject({ id: o4.session_id, table_id: fx.table('4').id, status: 'open' });
    expect(mv.from_table).toMatchObject({ label: '3', status: 'free', current_session_id: null });
    expect(mv.to_table).toMatchObject({ label: '4', status: 'occupied' });

    // the table-3 phone now follows session 4: live status of its own order, and new orders go to table 4
    await setStatus(o3.body.order.id, 'ready');
    await cust3.waitFor((m) => m.type === 'order.updated' && m.data?.id === o3.body.order.id && m.data?.status === 'ready');
    expect((await get(`/orders/${o3.body.order.id}`, { token: await fx.token('waiter') })).body.order).toMatchObject({ table_label: '4', session_id: o4.session_id });
    const mine = expectSchema(PublicOrdersResponseSchema, (await get('/public/orders', { token: tok3, deviceId: p3.deviceId })).body);
    expect(mine).toMatchObject({ session_id: o4.session_id, table: { label: '4' } });
    expect(mine.orders.map((o) => o.id).sort()).toEqual([o3.body.order.id, o4.id].sort());
    const more = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: tok3, deviceId: p3.deviceId });
    expectOk(more, 201);
    expect(more.body.session_id).toBe(o4.session_id);

    // one bill with both tables' food
    const preview = expectSchema(BillPreviewResponseSchema, (await get(`/sessions/${o4.session_id}/bill`, { token: await fx.token('cashier') })).body);
    expect(preview.breakdown.subtotal).toBe(50000 + 65000 + 25000);
    // the old session is closed and points at the new one
    const all = expectSchema(SessionsResponseSchema, (await get('/sessions?kind=dine_in&status=today', { token: await fx.token('cashier') })).body).sessions;
    expect(all.find((s) => s.id === o3.body.session_id)).toMatchObject({ status: 'closed', merged_into: o4.session_id });
  });

  it('BILL_EXISTS once a bill is made on either table; a free target table is a CONFLICT', async () => {
    const a = await tableOrder('5', [line(fx.item('Kheer').id)]);
    await tableOrder('6', [line(fx.item('Kheer').id)]);
    const waiter = await fx.token('waiter');
    expectError(await post(`/tables/${fx.table('5').id}/merge`, { into_table_id: fx.table('8').id }, { token: waiter }), 'CONFLICT');
    expectError(await post(`/tables/${fx.table('5').id}/merge`, { into_table_id: fx.table('5').id }, { token: waiter }), 'VALIDATION_ERROR');
    expectOk(await post(`/sessions/${a.session_id}/bill`, { print: false }, { token: await fx.token('cashier') }));
    expectError(await post(`/tables/${fx.table('5').id}/merge`, { into_table_id: fx.table('6').id }, { token: waiter }), 'BILL_EXISTS');
    expectError(await post(`/tables/${fx.table('6').id}/merge`, { into_table_id: fx.table('5').id }, { token: waiter }), 'BILL_EXISTS');
    expectError(await post(`/tables/${fx.table('6').id}/merge`, { into_table_id: fx.table('5').id }, { token: await fx.token('kitchen') }), 'FORBIDDEN');
  });
});

// =====================================================================================
describe('takeaway and delivery tickets', () => {
  it('delivery needs phone + address; more food joins the ticket; bill has no service charge; paid ticket closes when handed over', async () => {
    await settings({ service_charge_bp: 1000 });
    const cashier = await fx.token('cashier');
    const zinger = fx.item('Zinger').id;
    expectError(await post('/orders', { type: 'delivery', items: [line(zinger)] }, { token: cashier }), 'VALIDATION_ERROR');
    expectError(await post('/orders', { type: 'delivery', items: [line(zinger)], customer: { phone: '0300-1112223' } }, { token: cashier }), 'VALIDATION_ERROR');
    expectError(await post('/orders', { type: 'delivery', items: [line(zinger)], customer: { phone: 'call me', address: 'x' } }, { token: cashier }), 'VALIDATION_ERROR');
    expectError(await post('/orders', { type: 'takeaway', table_id: fx.table('1').id, items: [line(zinger)] }, { token: cashier }), 'VALIDATION_ERROR');

    const customer = { name: 'Ahmed', phone: '0300-1112223', address: 'House 5, Street 2, DHA' };
    const first = await staffOrder('cashier', { type: 'delivery', items: [line(zinger, 2)], customer });
    expect(first).toMatchObject({ type: 'delivery', table_id: null, table_label: null, customer_name: 'Ahmed', total: 110000, is_addon: false });
    expect(typeof first.session_id).toBe('string');
    const second = await staffOrder('cashier', { session_id: first.session_id, items: [line(fx.item('Kheer').id)] });
    expect(second).toMatchObject({ session_id: first.session_id, type: 'delivery', is_addon: true });
    // a ticket has no table and keeps its own kind
    expectError(await post('/orders', { session_id: first.session_id, table_id: fx.table('1').id, items: [line(zinger)] }, { token: cashier }), 'VALIDATION_ERROR');
    expectError(await post('/orders', { session_id: first.session_id, type: 'takeaway', items: [line(zinger)] }, { token: cashier }), 'VALIDATION_ERROR');
    expectError(await post('/orders', { session_id: 'nope', items: [line(zinger)] }, { token: cashier }), 'NOT_FOUND');
    const dineIn = await tableOrder('2', [line(zinger)]);
    expectError(await post('/orders', { session_id: dineIn.session_id, items: [line(zinger)] }, { token: cashier }), 'VALIDATION_ERROR');

    // takeaway token for the counter
    const tk = await staffOrder('cashier', { type: 'takeaway', items: [line(fx.item('Kheer').id, 2)], customer: { name: 'Sara' } });

    // the counter list
    const list = await get('/sessions', { token: cashier });
    expectOk(list);
    const sessions = expectSchema(SessionsResponseSchema, list.body).sessions;
    expect(sessions.map((s) => s.kind).sort()).toEqual(['delivery', 'takeaway']);
    const del = sessions.find((s) => s.kind === 'delivery')!;
    expect(del).toMatchObject({
      id: first.session_id,
      table_id: null,
      table_label: null,
      status: 'open',
      customer_name: 'Ahmed',
      customer_phone: '0300-1112223',
      customer_address: 'House 5, Street 2, DHA',
      ticket_no: first.day_no,
      orders: 2,
      active_orders: 2,
      ready_orders: 0,
      amount: 135000,
      bill: null,
    });
    expect(expectSchema(SessionsResponseSchema, (await get('/sessions?kind=takeaway', { token: cashier })).body).sessions.map((s) => s.id)).toEqual([tk.session_id]);
    expect(expectSchema(SessionsResponseSchema, (await get('/sessions?kind=all', { token: cashier })).body).sessions).toHaveLength(3);
    expectError(await get('/sessions', { token: await fx.token('waiter') }), 'FORBIDDEN');
    expectError(await get('/sessions?kind=bogus', { token: cashier }), 'VALIDATION_ERROR');

    // bill before the food is ready (pay at the counter): no service charge for delivery, but dine-in has it
    const b = await post(`/sessions/${first.session_id}/bill`, { print: false }, { token: cashier });
    expectOk(b);
    const bill = expectSchema(BillResponseSchema, b.body).bill;
    expect(bill).toMatchObject({ order_type: 'delivery', table_id: null, subtotal: 135000, service_charge: 0, tax: 21600, total: 156600 });
    const dinePreview = expectSchema(BillPreviewResponseSchema, (await get(`/sessions/${dineIn.session_id}/bill`, { token: cashier })).body);
    expect(dinePreview.breakdown.service_charge).toBe(5500);
    // ticket with a bill takes no more food
    expectError(await post('/orders', { session_id: first.session_id, items: [line(zinger)] }, { token: cashier }), 'SESSION_CLOSED');

    const pay = await post(`/bills/${bill.id}/payments`, { method: 'cash', amount: bill.total, tendered: 160000 }, { token: cashier });
    expectOk(pay, 201);
    // paid but the food is still cooking: the ticket stays open (rider waiting)
    let row = expectSchema(SessionsResponseSchema, (await get('/sessions', { token: cashier })).body).sessions.find((s) => s.id === first.session_id)!;
    expect(row).toMatchObject({ status: 'bill_printed', bill: { status: 'paid', balance: 0, total: 156600 } });

    for (const o of [first, second]) await setStatus(o.id, 'ready');
    row = expectSchema(SessionsResponseSchema, (await get('/sessions', { token: cashier })).body).sessions.find((s) => s.id === first.session_id)!;
    expect(row).toMatchObject({ active_orders: 0, ready_orders: 2 });
    await setStatus(first.id, 'served');
    await setStatus(second.id, 'served');
    // handed over + paid = closed; gone from the open list, still in "today"
    const open = expectSchema(SessionsResponseSchema, (await get('/sessions', { token: cashier })).body).sessions;
    expect(open.map((s) => s.id)).toEqual([tk.session_id]);
    const todays = expectSchema(SessionsResponseSchema, (await get('/sessions?status=today', { token: cashier })).body).sessions;
    expect(todays.find((s) => s.id === first.session_id)).toMatchObject({ status: 'closed' });
    expectError(await post('/orders', { session_id: first.session_id, items: [line(zinger)] }, { token: cashier }), 'SESSION_CLOSED');
  });

  it('the same counter order sent twice (client_order_id) makes one order', async () => {
    const body = { type: 'takeaway', items: [line(fx.item('Kheer').id)], client_order_id: 'counter-abc-1' };
    const a = await staffOrder('cashier', body);
    const b = await post('/orders', body, { token: await fx.token('cashier') });
    expect(b.body.order.id).toBe(a.id);
    expect(expectSchema(SessionsResponseSchema, (await get('/sessions', { token: await fx.token('cashier') })).body).sessions).toHaveLength(1);
  });

  it('an open ticket blocks the day close like an open table', async () => {
    await staffOrder('cashier', { type: 'takeaway', items: [line(fx.item('Kheer').id)] });
    const res = await post('/days/close', { closing_cash: 0, print: false }, { token: await fx.token('manager') });
    expectError(res, 'OPEN_TABLES');
    expect(res.body.error.details.tables[0]).toMatch(/^Takeaway #\d+$/);
  });
});

// =====================================================================================
describe('item-level kitchen display and stations', () => {
  beforeEach(async () => {
    const manager = await fx.token('manager');
    expectOk(await patch(`/admin/categories/${categoryId('BBQ')}`, { station: 'Grill' }, { token: manager }));
    expectOk(await patch(`/admin/categories/${categoryId('Drinks')}`, { station: 'Bar' }, { token: manager }));
  });

  it('stations come from the categories; each item keeps its station; ?station= filters the kitchen list', async () => {
    const st = await get('/stations', { token: await fx.token('kitchen') });
    expectOk(st);
    expect(expectSchema(StationsResponseSchema, st.body).stations).toEqual(['Bar', 'Grill']);
    const o = await tableOrder('2', [line(fx.item('Chicken Tikka').id), line(fx.item('Mint Margarita').id), line(fx.item('Kheer').id)]);
    expect(o.items.map((i) => [i.name_en, i.station])).toEqual([
      ['Chicken Tikka', 'Grill'],
      ['Mint Margarita', 'Bar'],
      ['Kheer', ''],
    ]);
    const other = await tableOrder('3', [line(fx.item('Kheer').id)]);
    const kitchen = await fx.token('kitchen');
    const grill = expectSchema(OrdersResponseSchema, (await get('/orders?station=Grill', { token: kitchen })).body).orders;
    expect(grill.map((x) => x.id)).toEqual([o.id]);
    const bar = expectSchema(OrdersResponseSchema, (await get('/orders?station=bar', { token: kitchen })).body).orders;
    expect(bar.map((x) => x.id)).toEqual([o.id]);
    expect((await get('/orders?station=Pizza', { token: kitchen })).body.orders).toEqual([]);
    expect((await get('/orders', { token: kitchen })).body.orders.map((x: Order) => x.id)).toEqual([o.id, other.id]);
    // a station on the category is stored with the order (renaming later does not move old tickets)
    expectOk(await patch(`/admin/categories/${categoryId('BBQ')}`, { station: 'Tandoor' }, { token: await fx.token('manager') }));
    expect((await get(`/orders/${o.id}`, { token: kitchen })).body.order.items[0].station).toBe('Grill');
    expect(expectSchema(StationsResponseSchema, (await get('/stations', { token: kitchen })).body).stations).toEqual(['Bar', 'Tandoor']);
  });

  it('ticking items: first tick = preparing, all ticked = ready, untick = preparing again; staff see it live', async () => {
    const o = await tableOrder('2', [line(fx.item('Chicken Tikka').id), line(fx.item('Mint Margarita').id)]);
    const [tikka, mint] = o.items;
    const kitchen = await fx.token('kitchen');
    const waiterWs = await ws({ token: await fx.token('waiter') });

    const r1 = await patch(`/orders/${o.id}/items/${tikka.id}`, { ready: true }, { token: kitchen });
    expectOk(r1);
    const a = expectSchema(OrderResponseSchema, r1.body).order;
    expect(a.status).toBe('preparing');
    expect(a.items[0].ready_at).toBeGreaterThan(0);
    expect(a.items[1].ready_at).toBeNull();
    await waiterWs.waitFor((m) => m.type === 'order.updated' && m.data?.id === o.id && m.data?.status === 'preparing');

    // ticking again keeps the first time
    const again = expectSchema(OrderResponseSchema, (await patch(`/orders/${o.id}/items/${tikka.id}`, { ready: true }, { token: kitchen })).body).order;
    expect(again.items[0].ready_at).toBe(a.items[0].ready_at);

    const r2 = expectSchema(OrderResponseSchema, (await patch(`/orders/${o.id}/items/${mint.id}`, { ready: true }, { token: kitchen })).body).order;
    expect(r2.status).toBe('ready');
    expect(r2.ready_at).toBeGreaterThan(0);
    await waiterWs.waitFor((m) => m.type === 'order.updated' && m.data?.id === o.id && m.data?.status === 'ready');

    const r3 = expectSchema(OrderResponseSchema, (await patch(`/orders/${o.id}/items/${mint.id}`, { ready: false }, { token: kitchen })).body).order;
    expect(r3.status).toBe('preparing');
    expect(r3.items[1].ready_at).toBeNull();
    expect(r3.items[0].ready_at).toBe(a.items[0].ready_at);

    // whole-order "ready" ticks every item; back to preparing clears them
    await setStatus(o.id, 'ready');
    const all = (await get(`/orders/${o.id}`, { token: kitchen })).body.order as Order;
    expect(all.items.every((i) => (i.ready_at ?? 0) > 0)).toBe(true);
    await setStatus(o.id, 'preparing');
    const none = (await get(`/orders/${o.id}`, { token: kitchen })).body.order as Order;
    expect(none.items.every((i) => i.ready_at === null)).toBe(true);

    // served orders are done; waiters do not tick the kitchen
    await setStatus(o.id, 'ready');
    expectError(await patch(`/orders/${o.id}/items/${mint.id}`, { ready: true }, { token: await fx.token('waiter') }), 'FORBIDDEN');
    await setStatus(o.id, 'served');
    expectError(await patch(`/orders/${o.id}/items/${mint.id}`, { ready: false }, { token: kitchen }), 'INVALID_STATUS_TRANSITION');
    expectError(await patch(`/orders/${o.id}/items/nope`, { ready: true }, { token: kitchen }), 'NOT_FOUND');
    expectError(await patch(`/orders/${o.id}/items/${mint.id}`, { ready: 'yes' }, { token: kitchen }), 'VALIDATION_ERROR');
  });
});

// =====================================================================================
describe('cancel one item, CANCEL KOT', () => {
  async function kitchenPrinter() {
    const s = await PrinterSink.start(0);
    sinks.push(s);
    const res = await post('/admin/printers', { name: 'Kitchen', connection: 'lan', address: s.address, paper_width: 80, use_for: 'kitchen' }, { token: await fx.token('owner') });
    expectOk(res, 201);
    return { sink: s, printer: expectSchema(PrinterResponseSchema, res.body).printer };
  }
  async function kots() {
    const res = await get('/print-jobs?kind=kot', { token: await fx.token('cashier') });
    expectOk(res);
    return expectSchema(PrintJobsResponseSchema, res.body).jobs;
  }

  it('cancelling an item takes it off the order and the bill, prints a CANCEL KOT with only that item, and is audit logged', async () => {
    const { sink } = await kitchenPrinter();
    const o = await tableOrder('3', [line(fx.item('Chicken Tikka').id, 2), line(fx.item('Kheer').id, 1)]);
    await sink.waitForJobs(1);
    const cashier = await fx.token('cashier');
    const kheer = o.items[1];
    expectError(await post(`/orders/${o.id}/items/${kheer.id}/cancel`, {}, { token: cashier }), 'VALIDATION_ERROR');
    expectError(await post(`/orders/${o.id}/items/${kheer.id}/cancel`, { reason: 'x' }, { token: await fx.token('waiter') }), 'FORBIDDEN');
    const res = await post(`/orders/${o.id}/items/${kheer.id}/cancel`, { reason: 'Customer changed mind' }, { token: cashier });
    expectOk(res);
    const after = expectSchema(OrderResponseSchema, res.body).order;
    expect(after.status).toBe('new');
    expect(after.items[1]).toMatchObject({ cancelled: true, cancel_reason: 'Customer changed mind' });
    expect(after.total).toBe(130000);
    expectError(await post(`/orders/${o.id}/items/${kheer.id}/cancel`, { reason: 'again' }, { token: cashier }), 'CONFLICT');

    await sink.waitForJobs(2);
    // the printer has the bytes; the job is marked done a moment later (slow phones: Android emulator)
    let cancelKot = (await kots()).find((j) => j.slip.title.startsWith('CANCEL'))!;
    for (let i = 0; i < 100 && cancelKot.status !== 'done'; i++) {
      await new Promise((r) => setTimeout(r, 60));
      cancelKot = (await kots()).find((j) => j.slip.title.startsWith('CANCEL'))!;
    }
    expect(cancelKot.status).toBe('done');
    const text = slipText(cancelKot.slip);
    expect(text).toContain('CANCEL');
    expect(text).toContain('Kheer');
    expect(text).not.toContain('Chicken Tikka');
    expect(text).toContain('TABLE 3');

    const bill = expectSchema(BillPreviewResponseSchema, (await get(`/sessions/${o.session_id}/bill`, { token: cashier })).body);
    expect(bill.breakdown.subtotal).toBe(130000);

    // after cooking started only a Manager+ cancels; the last item cancels the whole order and frees the table
    await setStatus(o.id, 'preparing');
    const tikka = o.items[0];
    expectError(await post(`/orders/${o.id}/items/${tikka.id}/cancel`, { reason: 'burnt' }, { token: cashier }), 'FORBIDDEN');
    const last = await post(`/orders/${o.id}/items/${tikka.id}/cancel`, { reason: 'Burnt, customer left' }, { token: await fx.token('manager') });
    expectOk(last);
    expect(last.body.order.status).toBe('cancelled');
    expect((await tableStatus('3')).status).toBe('free');
    await sink.waitForJobs(3);

    const audit = expectSchema(AuditResponseSchema, (await get('/admin/audit?action=order.item_cancel', { token: await fx.token('manager') })).body);
    expect(audit.entries).toHaveLength(2);
    expect(audit.entries[1]).toMatchObject({ user_role: 'cashier', entity: 'order', entity_id: o.id, details: { item: 'Kheer', reason: 'Customer changed mind', amount: 25000 } });
  });

  it('cancelling a whole order after the KOT printed sends a CANCEL KOT; a pending order prints nothing', async () => {
    const { sink } = await kitchenPrinter();
    const o = await tableOrder('4', [line(fx.item('Chicken Tikka').id), line(fx.item('Kheer').id)]);
    await sink.waitForJobs(1);
    expectOk(await post(`/orders/${o.id}/cancel`, { reason: 'Wrong table' }, { token: await fx.token('cashier') }));
    await sink.waitForJobs(2);
    const c = (await kots()).find((j) => j.slip.title.startsWith('CANCEL'))!;
    expect(slipText(c.slip)).toContain('Chicken Tikka');
    expect(slipText(c.slip)).toContain('Kheer');

    await settings({ order_approval: 'all' });
    const phone = await fx.join('5');
    const q = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: phone.token, deviceId: phone.deviceId });
    expectOk(q, 201);
    expect(q.body.order.status).toBe('pending_approval');
    const it0 = q.body.order.items[0];
    // a 2-item pending order: cancel one item, nothing printed
    const q2 = await post('/public/orders', { items: [line(fx.item('Kheer').id), line(fx.item('Gulab Jamun').id)] }, { token: q.body.session_token, deviceId: phone.deviceId });
    expectOk(q2, 201);
    expectOk(await post(`/orders/${q2.body.order.id}/items/${q2.body.order.items[1].id}/cancel`, { reason: 'Out of stock' }, { token: await fx.token('cashier') }));
    expectOk(await post(`/orders/${q.body.order.id}/items/${it0.id}/cancel`, { reason: 'Duplicate' }, { token: await fx.token('cashier') }));
    await new Promise((r) => setTimeout(r, 300));
    expect(sink.jobs).toHaveLength(2);
  });

  it('an item cannot be cancelled once the bill has a payment', async () => {
    const o = await tableOrder('6', [line(fx.item('Kheer').id, 2), line(fx.item('Gulab Jamun').id)]);
    const cashier = await fx.token('cashier');
    const b = expectSchema(BillResponseSchema, (await post(`/sessions/${o.session_id}/bill`, { print: false }, { token: cashier })).body).bill;
    expectOk(await post(`/bills/${b.id}/payments`, { method: 'card', amount: 1000 }, { token: cashier }), 201);
    expectError(await post(`/orders/${o.id}/items/${o.items[1].id}/cancel`, { reason: 'late' }, { token: await fx.token('manager') }), 'BILL_PAID');
  });
});

// =====================================================================================
describe("customer's running bill (GET /public/bill)", () => {
  it('empty, then running with every order, then the printed bill with the discount, then paid', async () => {
    const phone = await fx.join('6');
    expectError(await get('/public/bill'), 'UNAUTHORIZED');
    const empty = await get('/public/bill', { token: phone.token, deviceId: phone.deviceId });
    expectOk(empty);
    expect(expectSchema(PublicBillResponseSchema, empty.body)).toMatchObject({ status: 'empty', bill_no: null, lines: [], paid: 0, balance: 0, orders: 0, currency: 'Rs' });
    expect(empty.body.breakdown.total).toBe(0);

    const o = await post('/public/orders', { items: [line(fx.item('Kheer').id, 2)] }, { token: phone.token, deviceId: phone.deviceId });
    expectOk(o, 201);
    const tok = o.body.session_token;
    await tableOrder('6', [line(fx.item('Gulab Jamun').id)]);
    const run = expectSchema(PublicBillResponseSchema, (await get('/public/bill', { token: tok, deviceId: phone.deviceId })).body);
    expect(run).toMatchObject({ status: 'running', bill_no: null, orders: 2, paid: 0 });
    expect(run.lines.map((l) => [l.name_en, l.qty, l.amount])).toEqual([
      ['Kheer', 2, 50000],
      ['Gulab Jamun (2 pcs)', 1, 20000],
    ]);
    expect(run.breakdown).toMatchObject({ subtotal: 70000, discount_amount: 0, tax: 11200, total: 81200 });
    expect(run.balance).toBe(81200);

    const cashier = await fx.token('cashier');
    const b = expectSchema(BillResponseSchema, (await post(`/sessions/${o.body.session_id}/bill`, { discount: { type: 'percent', value: 1000 }, print: false }, { token: cashier })).body).bill;
    const printed = expectSchema(PublicBillResponseSchema, (await get('/public/bill', { token: tok, deviceId: phone.deviceId })).body);
    expect(printed).toMatchObject({ status: 'printed', bill_no: b.bill_no, paid: 0, balance: b.total });
    expect(printed.breakdown).toMatchObject({ discount_amount: 7000, total: b.total });

    expectOk(await post(`/bills/${b.id}/payments`, { method: 'cash', amount: 50000 }, { token: cashier }), 201);
    const part = expectSchema(PublicBillResponseSchema, (await get('/public/bill', { token: tok, deviceId: phone.deviceId })).body);
    expect(part).toMatchObject({ status: 'printed', paid: 50000, balance: b.total - 50000 });
    expectOk(await post(`/bills/${b.id}/payments`, { method: 'cash', amount: b.total - 50000 }, { token: cashier }), 201);
    // food not served yet: the session stays open and the phone sees "paid"
    const paid = expectSchema(PublicBillResponseSchema, (await get('/public/bill', { token: tok, deviceId: phone.deviceId })).body);
    expect(paid).toMatchObject({ status: 'paid', balance: 0, paid: b.total });
  });
});

// =====================================================================================
describe('reports: hourly, staff, cancellations', () => {
  async function scenario() {
    const users = { waiter: fx.user('waiter'), cashier: fx.user('cashier'), manager: fx.user('manager') };
    // table 1: waiter order, one item cancelled by the cashier, discount on the bill, paid
    const o1 = await tableOrder('1', [line(fx.item('Chicken Tikka').id, 2), line(fx.item('Kheer').id, 2)]);
    expectOk(await post(`/orders/${o1.id}/items/${o1.items[1].id}/cancel`, { reason: 'Changed mind' }, { token: await fx.token('cashier') }));
    await setStatus(o1.id, 'ready');
    await setStatus(o1.id, 'served');
    const cashier = await fx.token('cashier');
    const b1 = expectSchema(BillResponseSchema, (await post(`/sessions/${o1.session_id}/bill`, { discount: { type: 'percent', value: 1000 }, discount_reason: 'Regular', print: false }, { token: cashier })).body).bill;
    expectOk(await post(`/bills/${b1.id}/payments`, { method: 'cash', amount: b1.total }, { token: cashier }), 201);
    // table 2: waiter order cancelled whole by the manager after cooking started
    const o2 = await tableOrder('2', [line(fx.item('Zinger').id)]);
    await setStatus(o2.id, 'preparing');
    expectOk(await post(`/orders/${o2.id}/cancel`, { reason: 'Too late' }, { token: await fx.token('manager') }));
    // table 4: QR order rejected by the waiter; second QR order approved by the waiter
    await settings({ order_approval: 'all' });
    const phone = await fx.join('4');
    const q1 = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: phone.token, deviceId: phone.deviceId });
    expectOk(await post(`/orders/${q1.body.order.id}/reject`, { reason: 'Prank' }, { token: await fx.token('waiter') }));
    const phone2 = await fx.join('5');
    const q2 = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: phone2.token, deviceId: phone2.deviceId });
    expectOk(await post(`/orders/${q2.body.order.id}/approve`, undefined, { token: await fx.token('waiter') }));
    // table 5: bill made, then voided by the manager
    const b5 = expectSchema(BillResponseSchema, (await post(`/sessions/${q2.body.session_id}/bill`, { print: false }, { token: cashier })).body).bill;
    expectOk(await post(`/bills/${b5.id}/void`, { reason: 'Wrong items' }, { token: await fx.token('manager') }));
    return { users, o1, o2, q1: q1.body.order as Order, q2: q2.body.order as Order, b1, b5 };
  }

  it('hourly: orders, items and paid bills by hour; busiest hour; CSV', async () => {
    const s = await scenario();
    const res = await get('/reports/hourly', { token: await fx.token('cashier') });
    expectOk(res);
    const rep = expectSchema(HourlyReportSchema, res.body);
    expect(rep.hours).toHaveLength(24);
    expect(rep.hours.map((h) => h.hour)).toEqual([...Array(24).keys()]);
    const hourOf = (ms: number) => new Date(ms + rep.range.utc_offset_minutes * 60_000).getUTCHours();
    // o1 (2 tikka left) + q2 (1 kheer); o2 cancelled and q1 rejected do not count
    expect(rep.hours.reduce((x, h) => x + h.orders, 0)).toBe(2);
    expect(rep.hours.reduce((x, h) => x + h.items, 0)).toBe(3);
    expect(rep.hours.reduce((x, h) => x + h.bills, 0)).toBe(1);
    expect(rep.hours.reduce((x, h) => x + h.sales, 0)).toBe(s.b1.total);
    expect(rep.hours[hourOf(s.o1.created_at)].orders).toBeGreaterThan(0);
    expect(rep.busiest_hour).toBe(hourOf(s.o1.created_at));

    const csv = await get('/reports/hourly?format=csv', { token: await fx.token('manager') });
    expectOk(csv);
    expect(csv.headers.get('content-type')).toContain('text/csv');
    const rows = String(csv.body).replace(/^﻿/, '').trim().split('\r\n');
    expect(rows[0]).toBe('Hour,Orders,Items,Bills paid,Sales (Rs)');
    expect(rows).toHaveLength(26);
    expect(rows[1].startsWith('00:00-00:59,')).toBe(true);
    expect(rows[25].startsWith('TOTAL,2,3,1,')).toBe(true);
    expectError(await get('/reports/hourly', { token: await fx.token('waiter') }), 'FORBIDDEN');
    expectError(await get(`/reports/hourly?from=${today()}&to=${today()}`, { token: await fx.token('cashier') }), 'FORBIDDEN');
    expectOk(await get(`/reports/hourly?from=${today()}&to=${today()}`, { token: await fx.token('manager') }));
  });

  it('staff: orders taken, approved, served, bills, payments, discounts and cancellations per person; CSV', async () => {
    const s = await scenario();
    const res = await get('/reports/staff', { token: await fx.token('manager') });
    expectOk(res);
    const rep = expectSchema(StaffReportSchema, res.body);
    const by = (id: string) => rep.staff.find((r) => r.user_id === id)!;
    expect(by(s.users.waiter.id)).toMatchObject({ role: 'waiter', orders: 1, order_amount: 130000, approved: 1, served: 1, bills: 0, payments: 0, cancellations: 0 });
    expect(by(s.users.cashier.id)).toMatchObject({ role: 'cashier', orders: 0, bills: 1, payments: 1, payments_amount: s.b1.total, discounts: 1, discount_amount: 13000, cancellations: 1, cancelled_amount: 50000 });
    expect(by(s.users.manager.id)).toMatchObject({ role: 'manager', cancellations: 1, cancelled_amount: 55000 });
    // owner did nothing: not listed; order is by role (manager before cashier before waiter)
    expect(rep.staff.find((r) => r.role === 'owner')).toBeUndefined();
    const roles = rep.staff.map((r) => r.role);
    expect(roles.indexOf('manager')).toBeLessThan(roles.indexOf('cashier'));
    expect(roles.indexOf('cashier')).toBeLessThan(roles.indexOf('waiter'));

    const csv = String((await get('/reports/staff?format=csv', { token: await fx.token('manager') })).body).replace(/^﻿/, '');
    const rows = csv.trim().split('\r\n');
    expect(rows[0].split(',').slice(0, 3)).toEqual(['Name', 'Role', 'Orders taken']);
    expect(rows.some((r) => r.startsWith(`${s.users.waiter.name},waiter,1,1300.00,1,1,`))).toBe(true);
  });

  it('cancellations: item / order cancel, reject, void and discount rows with reason and who; totals; CSV', async () => {
    const s = await scenario();
    const res = await get('/reports/cancellations', { token: await fx.token('manager') });
    expectOk(res);
    const rep = expectSchema(CancellationsReportSchema, res.body);
    const kind = (k: string) => rep.rows.filter((r) => r.kind === k);
    expect(kind('item_cancel')).toEqual([
      expect.objectContaining({ ref: `Order #${s.o1.day_no}`, table_label: '1', item: '2 x Kheer', amount: 50000, reason: 'Changed mind', by_id: s.users.cashier.id, by_name: s.users.cashier.name }),
    ]);
    expect(kind('order_cancel')).toEqual([expect.objectContaining({ ref: `Order #${s.o2.day_no}`, table_label: '2', amount: 55000, reason: 'Too late', by_id: s.users.manager.id })]);
    expect(kind('order_reject')).toEqual([expect.objectContaining({ ref: `Order #${s.q1.day_no}`, table_label: '4', amount: 25000, reason: 'Prank', by_id: s.users.waiter.id })]);
    expect(kind('bill_void')).toEqual([expect.objectContaining({ ref: `Bill #${s.b5.bill_no}`, table_label: '5', amount: s.b5.total, reason: 'Wrong items', by_id: s.users.manager.id })]);
    expect(kind('discount')).toEqual([expect.objectContaining({ ref: `Bill #${s.b1.bill_no}`, amount: 13000, reason: 'Regular', by_id: s.users.cashier.id })]);
    expect(rep.rows.map((r) => r.at)).toEqual([...rep.rows.map((r) => r.at)].sort((a, b) => a - b));
    expect(rep.totals).toEqual([
      { kind: 'order_cancel', count: 1, amount: 55000 },
      { kind: 'item_cancel', count: 1, amount: 50000 },
      { kind: 'order_reject', count: 1, amount: 25000 },
      { kind: 'bill_void', count: 1, amount: s.b5.total },
      { kind: 'discount', count: 1, amount: 13000 },
    ]);
    const csv = String((await get('/reports/cancellations?format=csv', { token: await fx.token('cashier') })).body).replace(/^﻿/, '');
    expect(csv.split('\r\n')[0]).toBe('Time,Type,Ref,Table,Item,Amount (Rs),Reason,By');
    expect(csv).toContain('Item cancelled');
    expect(csv).toContain('Changed mind');
    expect(csv).toContain('Bill void,1,');
  });
});

// =====================================================================================
describe('audit log viewer', () => {
  it('newest first with who did it; filter by action, action group, user and dates; pages; Manager+ only', async () => {
    const o = await tableOrder('2', [line(fx.item('Kheer').id)]);
    expectOk(await post(`/tables/${fx.table('2').id}/transfer`, { to_table_id: fx.table('8').id }, { token: await fx.token('waiter') }));
    expectOk(await post(`/orders/${o.id}/cancel`, { reason: 'Customer left' }, { token: await fx.token('cashier') }));
    await settings({ service_charge_bp: 500 });
    const manager = await fx.token('manager');

    const res = await get('/admin/audit', { token: manager });
    expectOk(res);
    const all = expectSchema(AuditResponseSchema, res.body);
    expect(all.entries.slice(0, 3).map((e) => e.action)).toEqual(['settings.update', 'order.cancel', 'table.transfer']);
    expect(all.entries[1]).toMatchObject({ user_id: fx.user('cashier').id, user_name: fx.user('cashier').name, user_role: 'cashier', entity: 'order', entity_id: o.id, details: { reason: 'Customer left' } });
    expect(all.entries[2].details).toMatchObject({ from: '2', to: '8', orders: 1 });
    expect(all.entries.map((e) => e.at)).toEqual([...all.entries.map((e) => e.at)].sort((a, b) => b - a));

    const exact = expectSchema(AuditResponseSchema, (await get('/admin/audit?action=table.transfer', { token: manager })).body);
    expect(exact.entries.map((e) => e.action)).toEqual(['table.transfer']);
    const group = expectSchema(AuditResponseSchema, (await get('/admin/audit?action=order.', { token: manager })).body);
    expect(group.entries.every((e) => e.action.startsWith('order.'))).toBe(true);
    expect(group.entries).toHaveLength(1);
    const byWaiter = expectSchema(AuditResponseSchema, (await get(`/admin/audit?user_id=${fx.user('waiter').id}`, { token: manager })).body);
    expect(byWaiter.entries.map((e) => e.action)).toEqual(['table.transfer']);
    expect((await get(`/admin/audit?from=${today()}&to=${today()}`, { token: manager })).body.entries.length).toBe(all.entries.length);
    expect((await get('/admin/audit?from=2020-01-01&to=2020-01-02', { token: manager })).body.entries).toEqual([]);

    // paging: 1 at a time
    const p1 = expectSchema(AuditResponseSchema, (await get('/admin/audit?limit=1', { token: manager })).body);
    expect(p1.entries.map((e) => e.action)).toEqual(['settings.update']);
    expect(p1.next_before).toBe(p1.entries[0].id);
    const p2 = expectSchema(AuditResponseSchema, (await get(`/admin/audit?limit=1&before=${p1.next_before}`, { token: manager })).body);
    expect(p2.entries.map((e) => e.action)).toEqual(['order.cancel']);
    const rest = expectSchema(AuditResponseSchema, (await get(`/admin/audit?limit=500&before=${p2.next_before}`, { token: manager })).body);
    expect(rest.next_before).toBeNull();
    expect(rest.entries.length).toBe(all.entries.length - 2);

    expectOk(await get('/admin/audit', { token: await fx.token('owner') }));
    expectError(await get('/admin/audit', { token: await fx.token('cashier') }), 'FORBIDDEN');
    expectError(await get('/admin/audit?action=DROP TABLE', { token: manager }), 'VALIDATION_ERROR');
    expectError(await get('/admin/audit?limit=0', { token: manager }), 'VALIDATION_ERROR');
  });
});

// =====================================================================================
describe('licensing and the 14 day trial', () => {
  let privateKey: KeyObject;
  beforeAll(async () => {
    const kp = generateKeyPairSync('ed25519');
    privateKey = kp.privateKey;
    const raw = kp.publicKey.export({ format: 'der', type: 'spki' }).subarray(12);
    expectOk(await post('/__test__/license-key', { public_key: raw.toString('base64') }));
  });

  const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  function licenseKey(p: Partial<LicensePayload> & { device: string }, key = privateKey): string {
    const payload: LicensePayload = { v: 1, id: 'LIC-TEST-0001', edition: 'pro', tables: 0, expires: null, features: ['all'], customer: 'City Cafe & Grill', issued: '2026-12-01', ...p };
    const bytes = Buffer.from(JSON.stringify(payload), 'utf8');
    return `QRM1.${b64url(bytes)}.${b64url(sign(null, bytes, key))}`;
  }
  async function adminLicense() {
    const res = await get('/admin/license', { token: await fx.token('owner') });
    expectOk(res);
    return expectSchema(AdminLicenseResponseSchema, res.body);
  }
  const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const activate = async (key: string) => post('/admin/license', { key }, { token: await fx.token('owner') });
  /** move the server clock; staff tokens last 12 hours, so log in again */
  async function later(ms: number) {
    await advanceClock(ms);
    fx = new Fixture(fx.data);
  }

  it('a new install runs the trial: 14 days, no table limit, every staff screen can read the state', async () => {
    const lic = await adminLicense();
    expect(lic).toMatchObject({ status: 'trial', can_order: true, edition: null, days_left: 14, tables_limit: null, license_id: null, activated_at: null, key_configured: true });
    expect(lic.device_code).toMatch(/^QRM-[A-Z2-7]{4}-[A-Z2-7]{4}-[A-Z2-7]{4}$/);
    expect(['pc', 'android']).toContain(lic.platform);
    expect(lic.accepted_editions).toContain('pro');
    expect(lic.tables_used).toBe(fx.data.tables.length);
    expect(lic.trial_ends_at! - (await get('/ping')).body.server_time).toBeGreaterThan(13.9 * DAY);
    expect((await adminLicense()).device_code).toBe(lic.device_code);
    for (const role of ['kitchen', 'waiter', 'cashier'] as const) {
      const s = await get('/license', { token: await fx.token(role) });
      expectOk(s);
      expect(expectSchema(LicenseStatusSchema, s.body)).toMatchObject({ status: 'trial', can_order: true, days_left: 14 });
    }
    expectError(await get('/license'), 'UNAUTHORIZED');
    expectError(await get('/admin/license', { token: await fx.token('manager') }), 'FORBIDDEN');
    expectError(await post('/admin/license', { key: licenseKey({ device: lic.device_code }) }, { token: await fx.token('manager') }), 'FORBIDDEN');
  });

  it('when the trial ends new orders stop (customer and staff); bills, payments and reports keep working', async () => {
    const o = await tableOrder('1', [line(fx.item('Kheer').id, 2)]);
    await later(13 * DAY + 60_000);
    expect((await adminLicense())).toMatchObject({ status: 'trial', days_left: 1, can_order: true });
    await later(DAY);
    const lic = await adminLicense();
    expect(lic).toMatchObject({ status: 'trial_expired', can_order: false, days_left: 0 });
    const st = expectSchema(LicenseStatusSchema, (await get('/license', { token: await fx.token('waiter') })).body);
    expect(st.status).toBe('trial_expired');

    const phone = await fx.join('2');
    const pub = await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: phone.token, deviceId: phone.deviceId });
    expectError(pub, 'LICENSE_EXPIRED');
    expect(pub.status).toBe(402);
    expectError(await post('/orders', { table_id: fx.table('3').id, items: [line(fx.item('Kheer').id)] }, { token: await fx.token('waiter') }), 'LICENSE_EXPIRED');
    expectError(await post('/orders', { type: 'takeaway', items: [line(fx.item('Kheer').id)] }, { token: await fx.token('cashier') }), 'LICENSE_EXPIRED');

    // the restaurant can still finish the running table
    await setStatus(o.id, 'ready');
    await setStatus(o.id, 'served');
    const cashier = await fx.token('cashier');
    const b = expectSchema(BillResponseSchema, (await post(`/sessions/${o.session_id}/bill`, { print: false }, { token: cashier })).body).bill;
    expectOk(await post(`/bills/${b.id}/payments`, { method: 'cash', amount: b.total }, { token: cashier }), 201);
    expectOk(await get('/reports/summary', { token: cashier }));
    expectOk(await get('/admin/backups', { token: await fx.token('owner') }));

    // a license brings ordering back
    const ok = await activate(licenseKey({ device: lic.device_code }));
    expectOk(ok);
    expect(expectSchema(AdminLicenseResponseSchema, ok.body)).toMatchObject({ status: 'active', can_order: true, days_left: null, edition: 'pro', license_id: 'LIC-TEST-0001', customer: 'City Cafe & Grill', features: ['all'] });
    expectOk(await post('/orders', { table_id: fx.table('3').id, items: [line(fx.item('Kheer').id)] }, { token: await fx.token('waiter') }), 201);
  });

  it('rejects keys that are not signed by IronicXsoft, for another device, damaged or already ended', async () => {
    const { device_code, accepted_editions } = await adminLicense();
    const good = licenseKey({ device: device_code });
    const other = generateKeyPairSync('ed25519').privateKey;
    const forged = licenseKey({ device: device_code }, other);
    const r1 = await activate(forged);
    expectError(r1, 'LICENSE_INVALID');
    expect(r1.status).toBe(400);
    const wrongDevice = await activate(licenseKey({ device: 'QRM-AAAA-BBBB-CCCC' }));
    expectError(wrongDevice, 'LICENSE_INVALID');
    expect(wrongDevice.body.error.message).toContain(device_code);
    // one changed letter in the signed part
    const [, body, sig] = good.split('.');
    const tampered = `QRM1.${body.slice(0, -2)}${body.slice(-2) === 'AA' ? 'BB' : 'AA'}.${sig}`;
    expectError(await activate(tampered), 'LICENSE_INVALID');
    expectError(await activate('QRM1.thisisnotalicensekey'), 'LICENSE_INVALID');
    expectError(await activate('hello hello hello hello hello'), 'LICENSE_INVALID');
    expectError(await activate('short'), 'VALIDATION_ERROR');
    expectError(await activate(licenseKey({ device: device_code, expires: '2020-01-31' })), 'LICENSE_EXPIRED');
    for (const ed of ['lite', 'pro'] as const) {
      if (!accepted_editions.includes(ed)) expectError(await activate(licenseKey({ device: device_code, edition: ed })), 'LICENSE_INVALID');
    }
    // nothing was saved
    expect(await adminLicense()).toMatchObject({ status: 'trial', license_id: null });
    // spaces and line breaks from WhatsApp are fine
    const spaced = good.replace(/(.{40})/g, '$1\n ');
    expectOk(await activate(spaced));
    expect((await adminLicense()).status).toBe('active');
  });

  it('a yearly license ends at the end of its last day; the table limit counts tables', async () => {
    const lic0 = await adminLicense();
    const now = (await get('/ping')).body.server_time as number;
    const res = await activate(licenseKey({ device: lic0.device_code, expires: isoDay(now + 2 * DAY), tables: lic0.tables_used + 1 }));
    expectOk(res);
    const lic = expectSchema(AdminLicenseResponseSchema, res.body);
    expect(lic).toMatchObject({ status: 'active', tables_limit: lic0.tables_used + 1, trial_ends_at: null });
    expect(lic.days_left).toBeGreaterThanOrEqual(2);
    expect(lic.days_left).toBeLessThanOrEqual(3);
    expect(lic.activated_at).toBeGreaterThan(0);

    const manager = await fx.token('manager');
    expectOk(await post('/admin/tables', { label: 'Roof 1' }, { token: manager }), 201);
    const over = await post('/admin/tables', { label: 'Roof 2' }, { token: manager });
    expectError(over, 'LICENSE_LIMIT');
    expect(over.status).toBe(403);

    await later(3 * DAY + 60_000);
    expect(await adminLicense()).toMatchObject({ status: 'expired', can_order: false, days_left: 0 });
    const phone = await fx.join('1');
    expectError(await post('/public/orders', { items: [line(fx.item('Kheer').id)] }, { token: phone.token, deviceId: phone.deviceId }), 'LICENSE_EXPIRED');
  });

  it('a key made by packages/license-tool (keygen + issue) activates on this server', async () => {
    const tool = fileURLToPath(new URL('../../../packages/license-tool/license-tool.mjs', import.meta.url));
    const dir = mkdtempSync(join(tmpdir(), 'qrmenu-license-'));
    try {
      execFileSync(process.execPath, [tool, 'keygen', '--out', dir, '--no-write'], { encoding: 'utf8' });
      const pub = readFileSync(join(dir, 'qrmenu-license-public.txt'), 'utf8').trim();
      expectOk(await post('/__test__/license-key', { public_key: pub }));
      const { device_code } = await adminLicense();
      const key = execFileSync(process.execPath, [tool, 'issue', '--key', join(dir, 'qrmenu-license-private.pem'), '--device', device_code, '--edition', 'pro', '--tables', '25', '--lifetime', '--customer', 'Tool Test'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      expect(key.startsWith('QRM1.')).toBe(true);
      expect(execFileSync(process.execPath, [tool, 'verify', key, '--pub', pub], { encoding: 'utf8' })).toContain('Signature: OK');
      expectOk(await activate(key));
      expect(await adminLicense()).toMatchObject({ status: 'active', edition: 'pro', tables_limit: 25, days_left: null, customer: 'Tool Test', can_order: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
