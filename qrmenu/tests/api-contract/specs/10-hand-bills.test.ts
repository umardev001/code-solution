/**
 * Section 15 checklist: "Discount %, discount amount, service charge, tax, rounding:
 * 10 mukhtalif bills ka hisaab haath se match". Every expected number below was worked
 * out by hand (shown in the comments), not with the shared bill code.
 * Each bill: 2 x Chicken Tikka (Rs 650) = S Rs 1,300.00 = 130000 paisa, unless noted.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { expectOk, Fixture, line, patch, post, put, reset } from '../lib/api';

let fx: Fixture;
beforeAll(async () => {
  fx = await reset();
});

interface Case {
  name: string;
  settings: { tax_rate_bp: number; tax_inclusive: boolean; tax_on_service_charge: boolean; service_charge_bp: number; rounding: 0 | 100 | 500 | 1000 };
  items?: () => unknown[];
  discount?: { type: 'percent' | 'amount'; value: number };
  by?: 'cashier' | 'manager' | 'owner';
  expect: { subtotal: number; discount_amount: number; service_charge: number; tax: number; rounding: number; total: number };
}

const base = { tax_rate_bp: 1600, tax_inclusive: false, tax_on_service_charge: true, service_charge_bp: 0, rounding: 0 as const };

const CASES: Case[] = [
  // 1) tax 16% on 1300.00 = 208.00 -> 1508.00
  { name: '1 tax only', settings: base, expect: { subtotal: 130000, discount_amount: 0, service_charge: 0, tax: 20800, rounding: 0, total: 150800 } },
  // 2) 10% off 1300 = 130.00 -> 1170.00; tax 16% = 187.20 -> 1357.20
  { name: '2 discount 10%', settings: base, discount: { type: 'percent', value: 1000 }, expect: { subtotal: 130000, discount_amount: 13000, service_charge: 0, tax: 18720, rounding: 0, total: 135720 } },
  // 3) Rs 500 off -> 800.00; tax 128.00 -> 928.00 (owner: 38% is above the cashier limit)
  { name: '3 discount Rs 500', settings: base, discount: { type: 'amount', value: 50000 }, by: 'owner', expect: { subtotal: 130000, discount_amount: 50000, service_charge: 0, tax: 12800, rounding: 0, total: 92800 } },
  // 4) SC 10% = 130.00; tax 16% of (1300 + 130) = 228.80; 1658.80 -> nearest Rs 5 = 1660.00 (+1.20)
  { name: '4 service 10%, tax on SC, round Rs 5', settings: { ...base, service_charge_bp: 1000, rounding: 500 }, expect: { subtotal: 130000, discount_amount: 0, service_charge: 13000, tax: 22880, rounding: 120, total: 166000 } },
  // 5) SC 5% = 65.00; tax 16% of 1300 only = 208.00; 1573.00 -> nearest Rs 10 = 1570.00 (-3.00)
  { name: '5 service 5%, no tax on SC, round Rs 10', settings: { ...base, service_charge_bp: 500, tax_on_service_charge: false, rounding: 1000 }, expect: { subtotal: 130000, discount_amount: 0, service_charge: 6500, tax: 20800, rounding: -300, total: 157000 } },
  // 6) prices include 16% tax: net = 1300 / 1.16 = 1120.689... -> 1120.69; tax inside = 179.31; total stays 1300.00
  { name: '6 tax inclusive', settings: { ...base, tax_inclusive: true }, expect: { subtotal: 130000, discount_amount: 0, service_charge: 0, tax: 17931, rounding: 0, total: 130000 } },
  // 7) inclusive + SC 10% (130.00) + tax on SC 16% (20.80): 1300 + 130 + 20.80 = 1450.80 -> Rs 1 = 1451.00 (+0.20); tax = 179.31 + 20.80 = 200.11
  { name: '7 inclusive, service 10%, round Rs 1', settings: { ...base, tax_inclusive: true, service_charge_bp: 1000, rounding: 100 }, expect: { subtotal: 130000, discount_amount: 0, service_charge: 13000, tax: 20011, rounding: 20, total: 145100 } },
  // 8) 25% off = 325.00 -> 975.00; SC 10% = 97.50; tax 16% of 1072.50 = 171.60; 1244.10 -> Rs 5 = 1245.00 (+0.90)
  { name: '8 manager 25% + service + round Rs 5', settings: { ...base, service_charge_bp: 1000, rounding: 500 }, discount: { type: 'percent', value: 2500 }, by: 'manager', expect: { subtotal: 130000, discount_amount: 32500, service_charge: 9750, tax: 17160, rounding: 90, total: 124500 } },
  // 9) Rs 2,000 off a Rs 1,300 bill: discount stops at the subtotal; nothing to pay
  { name: '9 discount bigger than bill', settings: { ...base, service_charge_bp: 1000 }, discount: { type: 'amount', value: 200000 }, by: 'owner', expect: { subtotal: 130000, discount_amount: 130000, service_charge: 0, tax: 0, rounding: 0, total: 0 } },
  // 10) 3 Kheer (750) + Gulab Jamun (200) = 950.00; 7.5% off = 71.25 -> 878.75; tax 17% = 149.3875 -> 149.39; total 1028.14
  {
    name: '10 odd paisa: 7.5% off, tax 17%',
    settings: { ...base, tax_rate_bp: 1700 },
    items: () => [line(fx.item('Kheer').id, 3), line(fx.item('Gulab').id, 1)],
    discount: { type: 'percent', value: 750 },
    expect: { subtotal: 95000, discount_amount: 7125, service_charge: 0, tax: 14939, rounding: 0, total: 102814 },
  },
];

describe('10 bills match the hand calculation', () => {
  for (const c of CASES) {
    it(c.name, async () => {
      expectOk(await put('/admin/settings', c.settings, { token: await fx.token('owner') }));
      const waiter = await fx.token('waiter');
      const o = await post('/orders', { table_id: fx.table('1').id, items: c.items ? c.items() : [line(fx.item('Chicken Tikka').id, 2)] }, { token: waiter });
      expectOk(o, 201);
      // food served, so the payment frees the table for the next case
      expectOk(await patch(`/orders/${o.body.order.id}/status`, { status: 'ready' }, { token: await fx.token('kitchen') }));
      expectOk(await patch(`/orders/${o.body.order.id}/status`, { status: 'served' }, { token: waiter }));
      const res = await post(`/sessions/${o.body.order.session_id}/bill`, { discount: c.discount ?? null, print: false }, { token: await fx.token(c.by ?? 'cashier') });
      expectOk(res);
      const b = res.body.bill;
      expect({ subtotal: b.subtotal, discount_amount: b.discount_amount, service_charge: b.service_charge, tax: b.tax, rounding: b.rounding, total: b.total }).toEqual(c.expect);
      // totals add up on the bill itself
      const added = c.settings.tax_inclusive ? b.tax - b.tax_included : b.tax;
      expect(b.subtotal - b.discount_amount + b.service_charge + added + b.rounding).toBe(b.total);
      // free the table for the next case
      if (b.total > 0) expectOk(await post(`/bills/${b.id}/payments`, { method: 'cash', amount: b.total }, { token: await fx.token('cashier') }), 201);
    });
  }
});
