/**
 * Phase 2 gate (Section 14): "ek poora din ka mock service, hisaab Excel se match".
 *
 * A whole service day, played through the API the way a restaurant uses it: tables come and go
 * in waves, customers order from their phones and waiters for people without one, extra rounds,
 * variants and add-ons, cancelled orders, discounts within and above the cashier limit, a revised
 * bill, a voided bill, cash with change, card, wallets and split payments, then Day close.
 *
 * The test keeps its own ledger (its own arithmetic, not the shared bill code) and checks:
 *   every bill = ledger bill; Z-report = sum of ledger bills = summary report;
 *   item report = ledger items; the CSV files add up to the same numbers.
 * The ledger and the server's CSVs are written to tests/api-contract/out/full-day/ so the
 * numbers can be checked by hand in Excel (SUM a column, compare with the report).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { DayCloseResponseSchema, ItemsReportSchema, ItemsResponseSchema, SummaryReportSchema, type Item, type PaymentMethod } from '@qrmenu/shared';
import { expectOk, expectSchema, Fixture, get, newDeviceId, patch, post, put, reset } from '../lib/api';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'out', 'full-day');

// ---------- the day's settings (Section 5 formula, worked out independently below) ----------
const SETTINGS = { tax_rate_bp: 1600, tax_inclusive: false, tax_on_service_charge: true, service_charge_bp: 500, rounding: 500 as const };
const OPENING_CASH = 500000;

/** n / d rounded half up, integers only (no floating point). */
const halfUp = (n: number, d: number) => {
  const N = BigInt(n);
  const D = BigInt(d);
  return Number((2n * N + D) / (2n * D));
};

interface LedgerLine {
  item_id: string;
  name: string;
  variant: string;
  addons: string;
  qty: number;
  unit: number;
  total: number;
}
interface LedgerOrder {
  id: string;
  table: string;
  by: 'phone' | 'waiter';
  lines: LedgerLine[];
  cancelled: boolean;
}
interface LedgerBill {
  bill_no: number;
  table: string;
  orders: number;
  subtotal: number;
  discount: number;
  service_charge: number;
  tax: number;
  gross: number;
  rounding: number;
  total: number;
  payments: { method: PaymentMethod; amount: number; tendered: number | null }[];
  status: 'paid' | 'void';
}

function ledgerBill(subtotal: number, discount: { type: 'percent' | 'amount'; value: number } | null) {
  const d = !discount ? 0 : discount.type === 'percent' ? halfUp(subtotal * discount.value, 10000) : Math.min(discount.value, subtotal);
  const net = subtotal - d;
  const sc = halfUp(net * SETTINGS.service_charge_bp, 10000);
  const tax = halfUp((net + sc) * SETTINGS.tax_rate_bp, 10000);
  const gross = net + sc + tax;
  const total = halfUp(gross, SETTINGS.rounding) * SETTINGS.rounding;
  return { discount: d, service_charge: sc, tax, gross, rounding: total - gross, total };
}

/** Small fixed-seed random generator, so the day is the same on every run. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const rupees = (p: number) => (p / 100).toFixed(2);
const csvCell = (v: string | number) => (/[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
const writeCsv = (file: string, rows: (string | number)[][]) => writeFileSync(join(OUT, file), '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n');

let fx: Fixture;
let menu: Item[];
beforeAll(async () => {
  fx = await reset();
  expectOk(await put('/admin/settings', SETTINGS, { token: await fx.token('owner') }));
  menu = expectSchema(ItemsResponseSchema, (await get('/admin/items', { token: await fx.token('owner') })).body).items.filter((i) => i.available);
  mkdirSync(OUT, { recursive: true });
});

describe('Phase 2 gate: one full day of mock service', () => {
  it('every bill, the Z-report, the reports and the CSVs match an independent ledger', async () => {
    const R = rng(20261211);
    const pick = <T,>(arr: readonly T[]) => arr[Math.floor(R() * arr.length)];
    const chance = (p: number) => R() < p;
    const [waiter, kitchen, cashier, manager] = await Promise.all([fx.token('waiter'), fx.token('kitchen'), fx.token('cashier'), fx.token('manager')]);
    const owner = fx.user('owner');

    const orders: LedgerOrder[] = [];
    const bills: LedgerBill[] = [];
    let billNo = 0;
    let discountsAboveLimit = 0;
    let revised = 0;
    let voided = 0;

    const opened = await post('/days/open', { opening_cash: OPENING_CASH }, { token: cashier });
    expectOk(opened, 201);
    const dayId: string = opened.body.day.id;

    /** One random order: 1-4 lines, any variant, add-ons up to their limit. */
    function randomLines() {
      const n = 1 + Math.floor(R() * 4);
      const body: unknown[] = [];
      const ledger: LedgerLine[] = [];
      for (let i = 0; i < n; i++) {
        const item = pick(menu);
        const qty = chance(0.7) ? 1 : 2 + Math.floor(R() * 3);
        const variant = item.variants.length ? pick(item.variants) : null;
        const addons = item.addons.filter(() => chance(0.4)).map((a) => ({ a, qty: 1 + Math.floor(R() * a.max_qty) }));
        const unit = (variant ? variant.price : item.base_price) + addons.reduce((s, x) => s + x.a.price * x.qty, 0);
        body.push({ item_id: item.id, qty, variant_id: variant?.id ?? null, addons: addons.map((x) => ({ addon_id: x.a.id, qty: x.qty })), note: chance(0.1) ? 'kam mirch' : undefined });
        ledger.push({ item_id: item.id, name: item.name_en, variant: variant?.name_en ?? '', addons: addons.map((x) => `${x.a.name_en} x${x.qty}`).join(' + '), qty, unit, total: unit * qty });
      }
      return { body, ledger };
    }

    /** A table visit: rounds of orders, food served, then the bill and payment. */
    let visitNo = 0;
    async function visit(label: string) {
      const n = visitNo++;
      const table = fx.table(label);
      const phone = chance(0.6) ? await fx.join(label, newDeviceId()) : null;
      const rounds = 1 + Math.floor(R() * 3);
      const mine: LedgerOrder[] = [];
      let sessionId = '';
      for (let r = 0; r < rounds; r++) {
        const { body, ledger } = randomLines();
        const byPhone = phone !== null && chance(0.7);
        const res = byPhone
          ? await post('/public/orders', { items: body }, { token: phone!.token, deviceId: phone!.deviceId })
          : await post('/orders', { table_id: table.id, items: body }, { token: waiter });
        expectOk(res, 201);
        const order = res.body.order;
        sessionId = byPhone ? res.body.session_id : order.session_id;
        // the first order opens the session: the phone gets a token for it and uses it from now on
        if (byPhone) phone!.token = res.body.session_token;
        // prices come from the database: the server's line totals must equal the menu prices
        expect(order.items.map((l: { line_total: number }) => l.line_total)).toEqual(ledger.map((l) => l.total));
        const lo: LedgerOrder = { id: order.id, table: label, by: byPhone ? 'phone' : 'waiter', lines: ledger, cancelled: false };
        orders.push(lo);
        mine.push(lo);
        // an extra round is sometimes cancelled before the kitchen starts (cashier, with a reason)
        if (r > 0 && chance(0.2)) {
          expectOk(await post(`/orders/${order.id}/cancel`, { reason: 'customer changed mind' }, { token: cashier }));
          lo.cancelled = true;
        }
      }
      for (const o of mine.filter((x) => !x.cancelled)) {
        expectOk(await patch(`/orders/${o.id}/status`, { status: 'preparing' }, { token: kitchen }));
        expectOk(await patch(`/orders/${o.id}/status`, { status: 'ready' }, { token: kitchen }));
        expectOk(await patch(`/orders/${o.id}/status`, { status: 'served' }, { token: waiter }));
      }
      if (phone && chance(0.3)) expectOk(await post('/public/calls', { type: 'bill' }, { token: phone.token, deviceId: phone.deviceId }), 201);

      const live = mine.filter((o) => !o.cancelled);
      const subtotal = live.reduce((s, o) => s + o.lines.reduce((x, l) => x + l.total, 0), 0);

      // discount: none / within the cashier limit / manager / above the limit with the owner's PIN
      // (visits 5 and 18 always get the owner-approved 30%, so the day has at least two)
      const roll = n === 5 || n === 18 ? 0.29 : R();
      let discount: { type: 'percent' | 'amount'; value: number } | null = null;
      let token = cashier;
      let approval: unknown;
      if (roll < 0.15) discount = { type: 'percent', value: pick([500, 1000]) };
      else if (roll < 0.22) discount = { type: 'amount', value: Math.min(10000, Math.floor(subtotal / 10 / 100) * 100) };
      else if (roll < 0.27) {
        discount = { type: 'percent', value: 2000 };
        token = manager;
      } else if (roll < 0.3) {
        discount = { type: 'percent', value: 3000 };
        approval = { user_id: owner.id, pin: owner.pin };
        discountsAboveLimit++;
      }
      if (discount && discount.value === 0) discount = null;

      // sometimes the bill is first printed without a discount, then revised (same number)
      if (discount && chance(0.3)) {
        const first = await post(`/sessions/${sessionId}/bill`, { print: false }, { token: cashier });
        expectOk(first);
        revised++;
      }
      // sometimes the customer orders more after the bill: the manager voids it, a new bill follows
      if (!discount && (n === 7 || n === 23 || chance(0.06))) {
        const b = await post(`/sessions/${sessionId}/bill`, { print: false }, { token: cashier });
        expectOk(b);
        billNo++;
        const exp = ledgerBill(subtotal, null);
        bills.push({ bill_no: b.body.bill.bill_no, table: label, orders: live.length, subtotal, ...exp, payments: [], status: 'void' });
        expectOk(await post(`/bills/${b.body.bill.id}/void`, { reason: 'customer ordered more' }, { token: manager }));
        voided++;
        const { body, ledger } = randomLines();
        const more = await post('/orders', { table_id: table.id, items: body }, { token: waiter });
        expectOk(more, 201);
        const lo: LedgerOrder = { id: more.body.order.id, table: label, by: 'waiter', lines: ledger, cancelled: false };
        orders.push(lo);
        live.push(lo);
        expectOk(await patch(`/orders/${lo.id}/status`, { status: 'ready' }, { token: kitchen }));
        expectOk(await patch(`/orders/${lo.id}/status`, { status: 'served' }, { token: waiter }));
      }
      const finalSubtotal = live.reduce((s, o) => s + o.lines.reduce((x, l) => x + l.total, 0), 0);

      const made = await post(`/sessions/${sessionId}/bill`, { discount: discount ?? undefined, discount_reason: discount ? 'regular customer' : undefined, approval, print: false }, { token });
      expectOk(made);
      const bill = made.body.bill;
      const exp = ledgerBill(finalSubtotal, discount);
      const lb: LedgerBill = { bill_no: bill.bill_no, table: label, orders: live.length, subtotal: finalSubtotal, ...exp, payments: [], status: 'paid' };
      // each bill matches the ledger to the paisa
      expect({ subtotal: bill.subtotal, discount: bill.discount_amount, service_charge: bill.service_charge, tax: bill.tax, rounding: bill.rounding, total: bill.total }).toEqual({
        subtotal: lb.subtotal,
        discount: lb.discount,
        service_charge: lb.service_charge,
        tax: lb.tax,
        rounding: lb.rounding,
        total: lb.total,
      });
      if (!bills.some((b) => b.bill_no === bill.bill_no)) billNo++;
      expect(bill.bill_no).toBe(billNo);

      // payment: cash with change, card, a wallet, or split cash + card
      const how = R();
      const plan: { method: PaymentMethod; amount: number; tendered?: number }[] = [];
      if (lb.total === 0) {
        // nothing to pay
      } else if (how < 0.45) {
        const tendered = Math.ceil(lb.total / 100000) * 100000; // next Rs 1,000 note
        plan.push({ method: 'cash', amount: lb.total, tendered });
      } else if (how < 0.7) plan.push({ method: 'card', amount: lb.total });
      else if (how < 0.8) plan.push({ method: pick(['jazzcash', 'easypaisa', 'bank'] as const), amount: lb.total });
      else {
        const cash = Math.floor(lb.total / 2 / 100) * 100;
        plan.push({ method: 'cash', amount: cash }, { method: 'card', amount: lb.total - cash });
      }
      let last;
      for (const p of plan) {
        last = await post(`/bills/${bill.id}/payments`, p, { token: cashier });
        expectOk(last, 201);
        lb.payments.push({ method: p.method, amount: p.amount, tendered: p.tendered ?? null });
        if (p.tendered) expect(last.body.payment.change).toBe(p.tendered - p.amount);
      }
      if (last) expect(last.body).toMatchObject({ completed: true, bill: { status: 'paid', balance: 0 } });
      bills.push(lb);
    }

    // the day: 5 waves over the 8 tables, a few tables stay empty in each wave
    for (let wave = 0; wave < 5; wave++) {
      const labels = fx.data.tables.map((t) => t.label).filter(() => chance(0.85));
      for (const label of labels) await visit(label);
    }

    // a table that only had a cancelled order leaves no bill
    const lone = await post('/orders', { table_id: fx.table('8').id, items: [{ item_id: menu[0].id, qty: 1 }] }, { token: waiter });
    expectOk(await post(`/orders/${lone.body.order.id}/cancel`, { reason: 'wrong table' }, { token: cashier }));
    orders.push({ id: lone.body.order.id, table: '8', by: 'waiter', lines: [{ item_id: menu[0].id, name: menu[0].name_en, variant: '', addons: '', qty: 1, unit: menu[0].base_price, total: menu[0].base_price }], cancelled: true });

    // ---------- the ledger ----------
    const paid = bills.filter((b) => b.status === 'paid');
    const sum = (f: (b: LedgerBill) => number) => paid.reduce((s, b) => s + f(b), 0);
    const pay = (m: PaymentMethod) => paid.reduce((s, b) => s + b.payments.filter((p) => p.method === m).reduce((x, p) => x + p.amount, 0), 0);
    const ledger = {
      orders: orders.filter((o) => !o.cancelled).length,
      cancelled_orders: orders.filter((o) => o.cancelled).length,
      cancelled_amount: orders.filter((o) => o.cancelled).reduce((s, o) => s + o.lines.reduce((x, l) => x + l.total, 0), 0),
      bills: paid.length,
      void_bills: bills.filter((b) => b.status === 'void').length,
      subtotal: sum((b) => b.subtotal),
      discount: sum((b) => b.discount),
      service_charge: sum((b) => b.service_charge),
      tax: sum((b) => b.tax),
      rounding: sum((b) => b.rounding),
      total: sum((b) => b.total),
      payments: { cash: pay('cash'), card: pay('card'), jazzcash: pay('jazzcash'), easypaisa: pay('easypaisa'), bank: pay('bank') },
      payments_total: sum((b) => b.payments.reduce((x, p) => x + p.amount, 0)),
      unpaid_bills: 0,
      unpaid_amount: 0,
      first_bill_no: 1,
      last_bill_no: billNo,
    };
    // the day really was a full service
    expect(paid.length).toBeGreaterThanOrEqual(25);
    expect(ledger.cancelled_orders).toBeGreaterThanOrEqual(2);
    expect(ledger.void_bills).toBeGreaterThanOrEqual(1);
    expect(discountsAboveLimit + revised).toBeGreaterThanOrEqual(1);
    expect(ledger.payments.cash * ledger.payments.card).toBeGreaterThan(0);
    // the books balance: subtotal - discount + service + tax + rounding = total = all payments
    expect(ledger.subtotal - ledger.discount + ledger.service_charge + ledger.tax + ledger.rounding).toBe(ledger.total);
    expect(ledger.payments_total).toBe(ledger.total);

    // ---------- Day close: Z-report = ledger ----------
    const closingCash = OPENING_CASH + ledger.payments.cash - 1000; // the drawer is Rs 10 short
    const closed = await post('/days/close', { closing_cash: closingCash, note: 'mock service day' }, { token: cashier });
    expectOk(closed);
    const z = expectSchema(DayCloseResponseSchema, closed.body).day;
    expect(z.totals).toMatchObject({
      ...ledger,
      average_bill: halfUp(ledger.total, ledger.bills),
      opening_cash: OPENING_CASH,
      cash_expected: OPENING_CASH + ledger.payments.cash,
      closing_cash: closingCash,
      cash_difference: -1000,
      open_sessions: 0,
    });

    // ---------- reports for that day = Z-report ----------
    const mtoken = await fx.token('manager');
    const summary = expectSchema(SummaryReportSchema, (await get(`/reports/summary?day=${dayId}`, { token: mtoken })).body);
    expect(summary.totals).toMatchObject({ ...ledger, average_bill: z.totals.average_bill });
    expect(summary.by_type).toEqual([{ type: 'dine_in', bills: ledger.bills, total: ledger.total }]);

    const itemsRep = expectSchema(ItemsReportSchema, (await get(`/reports/items?day=${dayId}`, { token: mtoken })).body);
    // ledger items: lines of paid bills only (cancelled orders and voided bills do not count twice)
    const paidOrderIds = new Set<string>();
    for (const o of orders.filter((x) => !x.cancelled)) paidOrderIds.add(o.id);
    const byItem = new Map<string, { qty: number; amount: number }>();
    for (const o of orders.filter((x) => paidOrderIds.has(x.id)))
      for (const l of o.lines) {
        // one row per item and size: "Chicken Karahi (Half)" and "Chicken Karahi (Full)" are separate
        const key = l.variant ? `${l.name} (${l.variant})` : l.name;
        const cur = byItem.get(key) ?? { qty: 0, amount: 0 };
        cur.qty += l.qty;
        cur.amount += l.total;
        byItem.set(key, cur);
      }
    const serverItems = new Map(itemsRep.items.map((i) => [i.name_en, { qty: i.qty, amount: i.amount }]));
    expect(serverItems).toEqual(byItem);
    expect(itemsRep.total_amount).toBe(ledger.subtotal);
    expect(itemsRep.categories.reduce((s, c) => s + c.amount, 0)).toBe(ledger.subtotal);

    // ---------- the files for Excel ----------
    const sCsv = String((await get(`/reports/summary?day=${dayId}&format=csv`, { token: mtoken })).body);
    const iCsv = String((await get(`/reports/items?day=${dayId}&format=csv`, { token: mtoken })).body);
    writeFileSync(join(OUT, 'server-summary.csv'), sCsv);
    writeFileSync(join(OUT, 'server-items.csv'), iCsv);
    const sRows = new Map(sCsv.replace(/^﻿/, '').trim().split('\r\n').map((r) => r.split(',') as [string, string]));
    expect(sRows.get('Net sales (Rs)')).toBe(rupees(ledger.total));
    expect(sRows.get('Payments: cash (Rs)')).toBe(rupees(ledger.payments.cash));
    expect(sRows.get('Payments: card (Rs)')).toBe(rupees(ledger.payments.card));
    const iRows = iCsv.replace(/^﻿/, '').trim().split('\r\n').slice(1, -1).map((r) => r.split(','));
    expect(iRows.reduce((s, r) => s + Math.round(Number(r[r.length - 1]) * 100), 0)).toBe(ledger.subtotal);

    writeCsv('ledger-bills.csv', [
      ['Bill #', 'Table', 'Orders', 'Status', 'Subtotal (Rs)', 'Discount (Rs)', 'Service (Rs)', 'Tax (Rs)', 'Rounding (Rs)', 'Total (Rs)', 'Cash', 'Card', 'JazzCash', 'Easypaisa', 'Bank'],
      ...bills
        .sort((a, b) => a.bill_no - b.bill_no)
        .map((b) => {
          const m = (k: PaymentMethod) => rupees(b.payments.filter((p) => p.method === k).reduce((s, p) => s + p.amount, 0));
          return [b.bill_no, b.table, b.orders, b.status, rupees(b.subtotal), rupees(b.discount), rupees(b.service_charge), rupees(b.tax), rupees(b.rounding), rupees(b.total), m('cash'), m('card'), m('jazzcash'), m('easypaisa'), m('bank')];
        }),
      ['PAID BILLS TOTAL', '', '', String(ledger.bills), rupees(ledger.subtotal), rupees(ledger.discount), rupees(ledger.service_charge), rupees(ledger.tax), rupees(ledger.rounding), rupees(ledger.total), rupees(ledger.payments.cash), rupees(ledger.payments.card), rupees(ledger.payments.jazzcash), rupees(ledger.payments.easypaisa), rupees(ledger.payments.bank)],
    ]);
    writeCsv('ledger-orders.csv', [
      ['Order id', 'Table', 'By', 'Cancelled', 'Item', 'Variant', 'Add-ons', 'Qty', 'Unit (Rs)', 'Line total (Rs)'],
      ...orders.flatMap((o) => o.lines.map((l) => [o.id, o.table, o.by, o.cancelled ? 'yes' : '', l.name, l.variant, l.addons, l.qty, rupees(l.unit), rupees(l.total)])),
    ]);
    writeFileSync(
      join(OUT, 'README.txt'),
      [
        'Phase 2 gate: one full day of mock service (written by tests/api-contract/specs/13-full-day.test.ts).',
        '',
        'ledger-bills.csv   every bill as the test worked it out on its own (not with the app\'s bill code)',
        'ledger-orders.csv  every order line with its menu price',
        'server-summary.csv the app\'s sales summary for that day (Reports > Summary > CSV)',
        'server-items.csv   the app\'s item sales for that day (Reports > Items > CSV)',
        '',
        `Settings: tax ${SETTINGS.tax_rate_bp / 100}% on (subtotal - discount + service charge), service charge ${SETTINGS.service_charge_bp / 100}%, rounding to Rs ${SETTINGS.rounding / 100}.`,
        'Check in Excel: SUM the Total column of the paid bills in ledger-bills.csv = "Net sales" in server-summary.csv;',
        'SUM the Line total of non-cancelled lines in ledger-orders.csv = TOTAL in server-items.csv = Subtotal.',
        '',
        `Paid bills: ${ledger.bills}, voided: ${ledger.void_bills}, cancelled orders: ${ledger.cancelled_orders}`,
        `Net sales: Rs ${rupees(ledger.total)}  (cash ${rupees(ledger.payments.cash)}, card ${rupees(ledger.payments.card)}, wallets/bank ${rupees(ledger.payments.jazzcash + ledger.payments.easypaisa + ledger.payments.bank)})`,
        '',
      ].join('\r\n'),
    );
  }, 120_000);
});
