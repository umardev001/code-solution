import { describe, expect, it } from 'vitest';
import { calculateBill, discountAmount, discountPercentBp, lineTotal, lineUnitPrice, subtotalOf, type BillSettings } from './bill.js';

const base: BillSettings = {
  tax_rate_bp: 1600,
  tax_inclusive: false,
  tax_on_service_charge: true,
  service_charge_bp: 1000,
  rounding: 0,
};

/**
 * Ten+ bills worked out by hand (Section 15: "10 mukhtalif bills ka hisaab haath se match").
 * Every number is paisa. Comments show the hand calculation.
 */
describe('calculateBill: hand-checked bills', () => {
  it('1. Rs 1000 dine-in, SC 10%, tax 16% on SC', () => {
    // SC = 1000*10% = 100, T = (1000+100)*16% = 176, total = 1276
    const b = calculateBill({ subtotal: 100000, order_type: 'dine_in', settings: base });
    expect(b).toMatchObject({ discount_amount: 0, service_charge: 10000, tax: 17600, total: 127600, rounding: 0 });
  });

  it('2. tax NOT on service charge', () => {
    // SC = 100, T = 1000*16% = 160, total = 1260
    const b = calculateBill({ subtotal: 100000, order_type: 'dine_in', settings: { ...base, tax_on_service_charge: false } });
    expect(b).toMatchObject({ service_charge: 10000, tax: 16000, total: 126000 });
  });

  it('3. 10% discount', () => {
    // D = 100, base = 900, SC = 90, T = 990*16% = 158.40, total = 1148.40
    const b = calculateBill({ subtotal: 100000, discount: { type: 'percent', value: 1000 }, order_type: 'dine_in', settings: base });
    expect(b).toMatchObject({ discount_amount: 10000, net_subtotal: 90000, service_charge: 9000, tax: 15840, total: 114840 });
  });

  it('4. Rs 150 discount on Rs 1234.50, round to Rs 1', () => {
    // base = 1084.50, SC = 108.45, T = 1192.95*16% = 190.872 -> 190.87, gross = 1383.82 -> 1384.00 (+0.18)
    const b = calculateBill({ subtotal: 123450, discount: { type: 'amount', value: 15000 }, order_type: 'dine_in', settings: { ...base, rounding: 100 } });
    expect(b).toMatchObject({ discount_amount: 15000, net_subtotal: 108450, service_charge: 10845, tax: 19087, gross_total: 138382, rounding: 18, total: 138400 });
  });

  it('5. takeaway: no service charge, round to Rs 5', () => {
    // T = 550*16% = 88, gross = 638 -> nearest 5 = 640 (+2)
    const b = calculateBill({ subtotal: 55000, order_type: 'takeaway', settings: { ...base, rounding: 500 } });
    expect(b).toMatchObject({ service_charge: 0, tax: 8800, gross_total: 63800, rounding: 200, total: 64000 });
  });

  it('6. round to Rs 10, exactly half goes up', () => {
    // 125 -> 130
    const b = calculateBill({ subtotal: 12500, order_type: 'dine_in', settings: { ...base, tax_rate_bp: 0, service_charge_bp: 0, rounding: 1000 } });
    expect(b).toMatchObject({ gross_total: 12500, rounding: 500, total: 13000 });
  });

  it('7. round to Rs 10, goes down', () => {
    // 124.99 -> 120
    const b = calculateBill({ subtotal: 12499, order_type: 'dine_in', settings: { ...base, tax_rate_bp: 0, service_charge_bp: 0, rounding: 1000 } });
    expect(b).toMatchObject({ rounding: -499, total: 12000 });
  });

  it('8. tax-inclusive prices, no service charge', () => {
    // 1160 includes 16%: net = 1000, tax = 160, total stays 1160
    const b = calculateBill({ subtotal: 116000, order_type: 'dine_in', settings: { ...base, tax_inclusive: true, service_charge_bp: 0 } });
    expect(b).toMatchObject({ tax: 16000, tax_included: 16000, tax_added: 0, service_charge: 0, total: 116000 });
  });

  it('9. tax-inclusive with 10% SC, tax on SC added', () => {
    // SC = 1160*10% = 116, tax on SC = 18.56, total = 1160 + 116 + 18.56 = 1294.56; tax = 160 + 18.56
    const b = calculateBill({ subtotal: 116000, order_type: 'dine_in', settings: { ...base, tax_inclusive: true } });
    expect(b).toMatchObject({ service_charge: 11600, tax_included: 16000, tax_added: 1856, tax: 17856, total: 129456 });
  });

  it('10. 100% discount = free', () => {
    const b = calculateBill({ subtotal: 50000, discount: { type: 'percent', value: 10000 }, order_type: 'dine_in', settings: base });
    expect(b).toMatchObject({ discount_amount: 50000, service_charge: 0, tax: 0, total: 0 });
  });

  it('11. amount discount larger than subtotal is capped', () => {
    const b = calculateBill({ subtotal: 30000, discount: { type: 'amount', value: 50000 }, order_type: 'dine_in', settings: base });
    expect(b).toMatchObject({ discount_amount: 30000, total: 0 });
  });

  it('12. 12.5% discount with paisa rounding at every step', () => {
    // D = 333.33*12.5% = 41.666 -> 41.67, base = 291.66, SC = 29.166 -> 29.17,
    // T = 320.83*16% = 51.3328 -> 51.33, gross = 372.16 -> Rs 1 rounding = 372.00 (-0.16)
    const b = calculateBill({ subtotal: 33333, discount: { type: 'percent', value: 1250 }, order_type: 'dine_in', settings: { ...base, rounding: 100 } });
    expect(b).toMatchObject({ discount_amount: 4167, net_subtotal: 29166, service_charge: 2917, tax: 5133, gross_total: 37216, rounding: -16, total: 37200 });
  });

  it('13. 5% card tax, no SC', () => {
    // T = 999.99*5% = 49.9995 -> 50.00, total = 1049.99
    const b = calculateBill({ subtotal: 99999, order_type: 'dine_in', settings: { ...base, tax_rate_bp: 500, service_charge_bp: 0 } });
    expect(b).toMatchObject({ tax: 5000, total: 104999 });
  });

  it('14. empty bill', () => {
    const b = calculateBill({ subtotal: 0, order_type: 'dine_in', settings: { ...base, rounding: 1000 } });
    expect(b).toMatchObject({ service_charge: 0, tax: 0, rounding: 0, total: 0 });
  });

  it('15. delivery gets no service charge', () => {
    const b = calculateBill({ subtotal: 100000, order_type: 'delivery', settings: base });
    expect(b).toMatchObject({ service_charge: 0, tax: 16000, total: 116000 });
  });

  it('always: total = net + SC + tax_added + rounding', () => {
    for (let s = 0; s < 500000; s += 7919) {
      for (const rounding of [0, 100, 500, 1000] as const) {
        const b = calculateBill({ subtotal: s, discount: { type: 'percent', value: 750 }, order_type: 'dine_in', settings: { ...base, rounding } });
        expect(b.total).toBe(b.net_subtotal + b.service_charge + b.tax_added + b.rounding);
        expect(Number.isInteger(b.total)).toBe(true);
        if (rounding) expect(b.total % rounding).toBe(0);
        expect(Math.abs(b.rounding)).toBeLessThanOrEqual(rounding / 2);
      }
    }
  });

  it('rejects non-integer money', () => {
    expect(() => calculateBill({ subtotal: 10.5, order_type: 'dine_in', settings: base })).toThrow();
  });
});

describe('line prices', () => {
  it('variant + 2 add-ons (Section 15 checklist)', () => {
    // Large pizza Rs 1200 + extra cheese Rs 150 x2 + olives Rs 80 = Rs 1580 each, x2 = Rs 3160
    const unit = lineUnitPrice(90000, 120000, [{ price: 15000, qty: 2 }, { price: 8000, qty: 1 }]);
    expect(unit).toBe(158000);
    expect(lineTotal(unit, 2)).toBe(316000);
  });

  it('uses base price when there is no variant', () => {
    expect(lineUnitPrice(55000, null)).toBe(55000);
    expect(lineUnitPrice(55000, undefined, [{ price: 5000, qty: 1 }])).toBe(60000);
  });

  it('subtotal skips cancelled lines', () => {
    expect(subtotalOf([{ line_total: 1000 }, { line_total: 500, cancelled: true }, { line_total: 250 }])).toBe(1250);
  });
});

describe('discount helpers', () => {
  it('discountAmount', () => {
    expect(discountAmount(100000, null)).toBe(0);
    expect(discountAmount(100000, { type: 'percent', value: 2500 })).toBe(25000);
    expect(discountAmount(100000, { type: 'percent', value: 20000 })).toBe(100000);
    expect(discountAmount(100000, { type: 'amount', value: 1234 })).toBe(1234);
  });

  it('discountPercentBp (for cashier / manager limits)', () => {
    expect(discountPercentBp(100000, { type: 'amount', value: 25000 })).toBe(2500);
    expect(discountPercentBp(100000, { type: 'percent', value: 1000 })).toBe(1000);
    expect(discountPercentBp(0, { type: 'amount', value: 25000 })).toBe(0);
  });
});
