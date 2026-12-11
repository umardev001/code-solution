/** Phase 2: business day open/close (Z-report) and basic reports (summary, items, CSV). */
import { beforeEach, describe, expect, it } from 'vitest';
import { DayCloseResponseSchema, DayCurrentResponseSchema, DayResponseSchema, DaysResponseSchema, ItemsReportSchema, SummaryReportSchema } from '@qrmenu/shared';
import { expectError, expectOk, expectSchema, Fixture, get, line, patch, post, reset } from '../lib/api';
import { PrinterSink } from '../lib/printer-sink';

let fx: Fixture;
beforeEach(async () => {
  fx = await reset();
});

async function servedOrder(label: string, items: unknown[]) {
  const o = await post('/orders', { table_id: fx.table(label).id, items }, { token: await fx.token('waiter') });
  expectOk(o, 201);
  await patch(`/orders/${o.body.order.id}/status`, { status: 'ready' }, { token: await fx.token('kitchen') });
  await patch(`/orders/${o.body.order.id}/status`, { status: 'served' }, { token: await fx.token('waiter') });
  return o.body.order;
}

async function billAndPay(sessionId: string, payments: { method: string; amount?: number }[], discount?: unknown) {
  const cashier = await fx.token('cashier');
  const b = (await post(`/sessions/${sessionId}/bill`, { discount, print: false }, { token: cashier })).body.bill;
  let left = b.total;
  for (const p of payments) {
    const amount = p.amount ?? left;
    expectOk(await post(`/bills/${b.id}/payments`, { method: p.method, amount }, { token: cashier }), 201);
    left -= amount;
  }
  return b;
}

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

describe('business day', () => {
  it('open with opening cash, close with counted cash: Z-report totals = sum of the day\'s bills', async () => {
    const cashier = await fx.token('cashier');
    expect(expectSchema(DayCurrentResponseSchema, (await get('/days/current', { token: cashier })).body).day).toBeNull();
    const opened = await post('/days/open', { opening_cash: 500000 }, { token: cashier });
    expectOk(opened, 201);
    const day = expectSchema(DayResponseSchema, opened.body).day;
    expect(day).toMatchObject({ opening_cash: 500000, opened_by: fx.user('cashier').id, closed_at: null });
    expectError(await post('/days/open', { opening_cash: 1 }, { token: cashier }), 'CONFLICT');

    const o1 = await servedOrder('1', [line(fx.item('Chicken Tikka').id, 2)]); // 1300 + 16% = 1508
    const o2 = await servedOrder('2', [line(fx.item('Kheer').id, 3)]); // 750 - 10% = 675 + 16% = 783
    const b1 = await billAndPay(o1.session_id, [{ method: 'cash', amount: 100000 }, { method: 'card' }]);
    const b2 = await billAndPay(o2.session_id, [{ method: 'easypaisa' }], { type: 'percent', value: 1000 });
    expect([b1.total, b2.total]).toEqual([150800, 78300]);
    // a cancelled order counts as cancelled, not as a sale
    const c = await post('/orders', { table_id: fx.table('3').id, items: [line(fx.item('Gulab').id, 2)] }, { token: await fx.token('waiter') });
    expectOk(await post(`/orders/${c.body.order.id}/cancel`, { reason: 'kitchen out of stock' }, { token: cashier }));

    // an open table blocks the day close
    const open = await post('/orders', { table_id: fx.table('6').id, items: [line(fx.item('Kheer').id)] }, { token: await fx.token('waiter') });
    const blocked = await post('/days/close', { closing_cash: 0 }, { token: cashier });
    expectError(blocked, 'OPEN_TABLES');
    expect(blocked.body.error.details.tables).toEqual(['6']);
    expectOk(await post(`/orders/${open.body.order.id}/cancel`, { reason: 'test cleanup' }, { token: cashier }));

    const live = expectSchema(DayCurrentResponseSchema, (await get('/days/current', { token: cashier })).body).day!;
    expect(live.totals).toMatchObject({ bills: 2, total: 229100, cash_expected: 600000, closing_cash: null });

    const closed = await post('/days/close', { closing_cash: 598000, note: 'Rs 20 short' }, { token: cashier });
    expectOk(closed);
    const z = expectSchema(DayCloseResponseSchema, closed.body);
    expect(z.print_job).toBeNull(); // no bill printer set up
    expect(z.day.closed_by).toBe(fx.user('cashier').id);
    expect(z.day.totals).toMatchObject({
      orders: 2,
      cancelled_orders: 2,
      cancelled_amount: 65000,
      bills: 2,
      void_bills: 0,
      subtotal: 205000,
      discount: 7500,
      service_charge: 0,
      tax: 31600,
      rounding: 0,
      total: 229100,
      payments: { cash: 100000, card: 50800, jazzcash: 0, easypaisa: 78300, bank: 0 },
      payments_total: 229100,
      average_bill: 114550,
      first_bill_no: 1,
      last_bill_no: 2,
      opening_cash: 500000,
      cash_expected: 600000,
      closing_cash: 598000,
      cash_difference: -2000,
      unpaid_bills: 0,
    });
    expect(z.day.totals.total).toBe(b1.total + b2.total);
    expect(z.day.note).toBe('Rs 20 short');
    expectError(await post('/days/close', { closing_cash: 0 }, { token: cashier }), 'CONFLICT');

    // next order opens a new day: order numbers restart, bill numbers continue
    const next = await servedOrder('1', [line(fx.item('Kheer').id)]);
    expect(next.day_no).toBe(1);
    expect(next.business_day_id).not.toBe(day.id);
    const b3 = await billAndPay(next.session_id, [{ method: 'cash' }]);
    expect(b3.bill_no).toBe(3);

    const days = await get('/days', { token: await fx.token('manager') });
    expectOk(days);
    const list = expectSchema(DaysResponseSchema, days.body).days;
    expect(list.map((d) => d.id)).toEqual([next.business_day_id, day.id]);
    expect(list[1].totals.total).toBe(229100);
    expect(list[0].opened_by).toBeNull(); // opened by itself with the first order
    expectError(await get('/days', { token: cashier }), 'FORBIDDEN');
  });

  it('a day opened by the first order gets its opening cash from "Day open"; the day report prints', async () => {
    const counter = await PrinterSink.start();
    try {
      await post('/admin/printers', { name: 'Counter', connection: 'lan', address: counter.address, use_for: 'bill' }, { token: await fx.token('owner') });
      const o = await servedOrder('1', [line(fx.item('Kheer').id)]);
      const cashier = await fx.token('cashier');
      const res = await post('/days/open', { opening_cash: 300000 }, { token: cashier });
      expectOk(res, 201);
      expect(res.body.day).toMatchObject({ id: o.business_day_id, opening_cash: 300000, opened_by: fx.user('cashier').id });
      await billAndPay(o.session_id, [{ method: 'cash' }]);
      const z = await post('/days/close', { closing_cash: 329000 }, { token: cashier });
      expectOk(z);
      expect(z.body.print_job).toMatchObject({ kind: 'report' });
      expect(z.body.day.totals).toMatchObject({ cash_expected: 329000, cash_difference: 0 });
      await counter.waitForJobs(1);
    } finally {
      await counter.close();
    }
  });
});

describe('reports', () => {
  it('summary and items: today for a cashier, any dates for a manager; CSV for Excel', async () => {
    const o1 = await servedOrder('1', [line(fx.item('Chicken Tikka').id, 2), line(fx.item('Kheer').id, 1)]);
    const o2 = await servedOrder('2', [line(fx.item('Kheer').id, 2)]);
    await billAndPay(o1.session_id, [{ method: 'cash' }]);
    await billAndPay(o2.session_id, [{ method: 'card' }]);
    const cashier = await fx.token('cashier');

    const s = await get('/reports/summary', { token: cashier });
    expectOk(s);
    const sum = expectSchema(SummaryReportSchema, s.body);
    expect(sum.totals).toMatchObject({ bills: 2, subtotal: 205000, tax: 32800, total: 237800, payments: { cash: 179800, card: 58000 } });
    expect(sum.by_type).toEqual([{ type: 'dine_in', bills: 2, total: 237800 }]);
    expect(sum.range.day_ids).toHaveLength(1);
    expect(typeof sum.range.utc_offset_minutes).toBe('number');

    const it = await get('/reports/items', { token: cashier });
    expectOk(it);
    const items = expectSchema(ItemsReportSchema, it.body);
    expect(items.items.map((i) => [i.name_en, i.qty, i.amount])).toEqual([
      ['Chicken Tikka', 2, 130000],
      ['Kheer', 3, 75000],
    ]);
    expect(items.items[1]).toMatchObject({ name_ur: 'کھیر', category: 'Desserts' });
    expect(items.total_amount).toBe(sum.totals.subtotal);
    expect(items.categories.find((c) => c.category === 'BBQ')).toMatchObject({ qty: 2, amount: 130000 });

    // cashier: today only
    expectError(await get(`/reports/summary?from=${today()}&to=${today()}`, { token: cashier }), 'FORBIDDEN');
    const manager = await fx.token('manager');
    const range = await get(`/reports/summary?from=${today()}&to=${today()}`, { token: manager });
    expectOk(range);
    expect(range.body.totals.total).toBe(237800);
    expect(range.body.range).toMatchObject({ from: today(), to: today() });
    const byDay = await get(`/reports/items?day=${sum.range.day_ids[0]}`, { token: manager });
    expect(byDay.body.total_amount).toBe(205000);
    expectError(await get('/reports/summary?day=nope', { token: manager }), 'NOT_FOUND');
    expectError(await get('/reports/summary?from=2026-13-01', { token: manager }), 'VALIDATION_ERROR');
    expectError(await get('/reports/summary', { token: await fx.token('waiter') }), 'FORBIDDEN');

    // CSV opens in Excel (UTF-8 BOM) and adds up to the same totals
    const csv = await get('/reports/summary?format=csv', { token: cashier });
    expectOk(csv);
    expect(csv.headers.get('content-type')).toContain('text/csv');
    const text = String(csv.body);
    expect(text.charCodeAt(0)).toBe(0xfeff);
    expect(text).toContain('Net sales (Rs),2378.00');
    expect(text).toContain('Payments: cash (Rs),1798.00');
    const icsv = String((await get('/reports/items?format=csv', { token: manager })).body);
    const rows = icsv.trim().split('\r\n').map((r) => r.replace(/^﻿/, '').split(','));
    expect(rows[0]).toEqual(['Item', 'Urdu', 'Category', 'Qty', 'Amount (Rs)']);
    const body = rows.slice(1, -1);
    const totalRow = rows[rows.length - 1];
    expect(totalRow[0]).toBe('TOTAL');
    const sumRupees = body.reduce((s, r) => s + Math.round(Number(r[4]) * 100), 0);
    expect(sumRupees).toBe(205000);
    expect(Math.round(Number(totalRow[4]) * 100)).toBe(205000);
  });
});
