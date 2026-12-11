/** Slip builders (spec Section 12), discount limits (Section 4/11) and printer addresses. */
import { describe, expect, it } from 'vitest';
import { discountLimitBp } from './bill.js';
import { printerAddressProblem, type Bill, type OrderItem, type SlipBlock, type SlipDoc } from './schemas.js';
import { buildBillSlip, buildDrawerSlip, buildKotSlip, buildTestSlip, formatSlipTime, PAPER_DOTS, slipAmount, slipNames } from './slip.js';

/** Every piece of text on a slip, in order. */
const texts = (s: SlipDoc) => s.blocks.flatMap((b: SlipBlock) => (b.t === 'text' ? [b.text] : b.t === 'row' ? b.cols.map((c) => c.text) : []));

const item = (o: Partial<OrderItem>): OrderItem => ({
  id: 'oi1',
  item_id: 'i1',
  name_en: 'Chicken Tikka',
  name_ur: 'چکن تکہ',
  variant: null,
  addons: [],
  unit_price: 65000,
  qty: 2,
  note: '',
  line_total: 130000,
  cancelled: false,
  cancel_reason: null,
  station: '',
  ready_at: null,
  ...o,
});

const kotOrder = { day_no: 14, table_label: '5', type: 'dine_in' as const, source: 'qr' as const, created_by_name: null, created_at: Date.UTC(2026, 11, 11, 14, 30), note: 'jaldi', is_addon: false };

const bill = (o: Partial<Bill> = {}): Bill =>
  ({
    id: 'b1',
    bill_no: 1042,
    session_id: 's1',
    table_id: 't1',
    table_label: '5',
    business_day_id: 'd1',
    order_type: 'dine_in',
    order_ids: ['o1'],
    order_nos: [14],
    status: 'open',
    lines: [{ item_id: 'i1', name_en: 'Chicken Tikka', name_ur: 'چکن تکہ', variant_en: null, variant_ur: null, addons: [{ name_en: 'Raita', name_ur: 'رائتہ', qty: 1 }], qty: 2, unit_price: 65000, amount: 130000 }],
    rates: { tax_rate_bp: 1600, tax_inclusive: false, tax_on_service_charge: true, service_charge_bp: 0, rounding: 0 },
    subtotal: 130000,
    discount_type: null,
    discount_value: 0,
    discount_amount: 0,
    net_subtotal: 130000,
    service_charge: 0,
    tax: 20800,
    tax_included: 0,
    tax_added: 20800,
    gross_total: 150800,
    rounding: 0,
    total: 150800,
    discount_reason: null,
    discount_by: null,
    waiter_name: 'Asif',
    created_by: 'u1',
    created_by_name: 'Sana',
    created_at: Date.UTC(2026, 11, 11, 15, 0),
    updated_at: Date.UTC(2026, 11, 11, 15, 0),
    printed_count: 0,
    paid_at: null,
    void_reason: null,
    payments: [],
    paid: 0,
    balance: 150800,
    ...o,
  }) as Bill;

const restaurant = { name: 'Lahori Grill', name_ur: 'لاہوری گرل', address: 'Main Blvd', phone: '0300-1234567', ntn: '', footer: 'Phir aaiye', has_logo: false };

describe('slip helpers', () => {
  it('formats time as dd-mm-yyyy hh:mm AM/PM in the restaurant time zone', () => {
    expect(formatSlipTime(Date.UTC(2026, 11, 11, 7, 5), 300)).toBe('11-12-2026 12:05 PM');
    expect(formatSlipTime(Date.UTC(2026, 0, 1, 19, 0), 300)).toBe('02-01-2026 12:00 AM');
    expect(formatSlipTime(Date.UTC(2026, 0, 1, 3, 9), 0)).toBe('01-01-2026 03:09 AM');
  });

  it('amounts have thousands separators and paisa only when needed', () => {
    expect(slipAmount(123450)).toBe('1,234.50');
    expect(slipAmount(150800)).toBe('1,508');
    expect(slipAmount(-40)).toBe('-0.40');
  });

  it('slip language picks the names; Urdu falls back to English when empty', () => {
    expect(slipNames('Kheer', 'کھیر', 'both')).toEqual(['Kheer', 'کھیر']);
    expect(slipNames('Kheer', 'کھیر', 'ur')).toEqual(['کھیر']);
    expect(slipNames('Kheer', 'کھیر', 'en')).toEqual(['Kheer']);
    expect(slipNames('Kheer', '', 'ur')).toEqual(['Kheer']);
  });
});

describe('KOT', () => {
  const kot = (o: Partial<Parameters<typeof buildKotSlip>[0]> = {}) =>
    buildKotSlip({ paper: 80, lang: 'both', order: kotOrder, items: [item({ note: 'no onion', addons: [{ id: 'a1', name_en: 'Extra Cheese', name_ur: 'اضافی پنیر', price: 10000, qty: 2 }] })], printer_name: 'Kitchen', utc_offset_minutes: 300, ...o });

  it('big table and order number, both languages, add-ons, notes; never a price', () => {
    const s = kot();
    const t = texts(s);
    expect(t.slice(0, 2)).toEqual(['TABLE 5', '#14']);
    expect(t).toContain('چکن تکہ');
    expect(t.some((x) => x.includes('Extra Cheese') && x.includes('x2'))).toBe(true);
    expect(t.some((x) => x.includes('no onion'))).toBe(true);
    expect(t.some((x) => x.includes('NOTE') && x.includes('jaldi'))).toBe(true);
    expect(t.join(' ')).not.toMatch(/650|1,300|Rs/);
    expect(s).toMatchObject({ kind: 'kot', paper: 80, cut: true, drawer: false });
  });

  it('second order of the table says ADD-ON; a cancel slip says CANCEL; English-only skips Urdu', () => {
    expect(texts(kot({ order: { ...kotOrder, is_addon: true } }))).toContain('ADD-ON  اضافی');
    expect(texts(kot({ heading: 'CANCEL' }))).toContain('CANCEL  منسوخ');
    expect(texts(kot({ lang: 'en' }))).not.toContain('چکن تکہ');
  });
});

describe('bill slip', () => {
  const header = (s: SlipDoc) => s.blocks.find((b) => b.t === 'row' && b.cols[0].text === 'Item');
  it('80 mm has Item / Qty / Rate / Amount; 58 mm drops Rate to fit 32 characters', () => {
    const wide = buildBillSlip({ paper: 80, lang: 'both', restaurant, bill: bill(), utc_offset_minutes: 300, copy: false });
    const narrow = buildBillSlip({ paper: 58, lang: 'both', restaurant, bill: bill(), utc_offset_minutes: 300, copy: false });
    expect(header(wide)).toMatchObject({ cols: [{ text: 'Item' }, { text: 'Qty' }, { text: 'Rate' }, { text: 'Amount' }] });
    expect(header(narrow)).toMatchObject({ cols: [{ text: 'Item' }, { text: 'Qty' }, { text: 'Amount' }] });
    for (const s of [wide, narrow]) {
      const t = texts(s);
      expect(t).toContain('Lahori Grill');
      expect(t).toContain('لاہوری گرل');
      expect(t).toContain('Bill # 1042');
      expect(t).toContain('Tax (16%)');
      expect(t).toContain('Rs 1,508');
      expect(t).toContain('چکن تکہ');
      expect(t.some((x) => x.includes('+ Raita'))).toBe(true);
      expect(s.cut).toBe(true);
    }
  });

  it('reprint says COPY, a void bill says VOID, payments show change', () => {
    expect(texts(buildBillSlip({ paper: 80, lang: 'en', restaurant, bill: bill(), utc_offset_minutes: 0, copy: true }))).toContain('COPY');
    expect(texts(buildBillSlip({ paper: 80, lang: 'en', restaurant, bill: bill({ status: 'void' }), utc_offset_minutes: 0, copy: false }))).toContain('VOID');
    const paid = bill({
      status: 'paid',
      paid: 150800,
      balance: 0,
      payments: [{ id: 'p1', bill_id: 'b1', method: 'cash', amount: 150800, tendered: 200000, change: 49200, reference: '', received_by: 'u1', received_by_name: 'Sana', created_at: 0 }],
    } as Partial<Bill>);
    const t = texts(buildBillSlip({ paper: 80, lang: 'en', restaurant, bill: paid, utc_offset_minutes: 0, copy: false }));
    expect(t.some((x) => x.includes('492'))).toBe(true);
    expect(t.some((x) => x.includes('PAID'))).toBe(true);
  });
});

describe('test slip and drawer', () => {
  it('test print has an English and an Urdu line and the paper width in dots', () => {
    for (const paper of [58, 80] as const) {
      const t = texts(buildTestSlip({ paper, printer_name: 'Bar', connection: 'lan', address: '192.168.1.60', restaurant_name: 'Lahori Grill', at: 0, utc_offset_minutes: 0 }));
      expect(t).toContain(`${paper} mm (${PAPER_DOTS[paper]} dots)`);
      expect(t.some((x) => x.startsWith('English'))).toBe(true);
      expect(t.some((x) => /[؀-ۿ]/.test(x))).toBe(true);
    }
    expect(PAPER_DOTS).toEqual({ 58: 384, 80: 576 });
  });

  it('drawer slip opens the drawer and prints nothing', () => {
    expect(buildDrawerSlip(80)).toMatchObject({ blocks: [], drawer: true, cut: false });
  });
});

describe('discount limit by role', () => {
  const limits = { cashier_bp: 1000, manager_bp: 2500 };
  it('owner unlimited, manager and cashier from settings, others none', () => {
    expect(discountLimitBp('owner', limits)).toBeNull();
    expect(discountLimitBp('manager', limits)).toBe(2500);
    expect(discountLimitBp('cashier', limits)).toBe(1000);
    expect(discountLimitBp('waiter', limits)).toBe(0);
    expect(discountLimitBp('kitchen', limits)).toBe(0);
  });
});

describe('printer addresses', () => {
  it('LAN ip[:port], Bluetooth MAC, USB Windows printer name or device path', () => {
    expect(printerAddressProblem('lan', '192.168.1.50')).toBeNull();
    expect(printerAddressProblem('lan', '192.168.1.50:9100')).toBeNull();
    expect(printerAddressProblem('lan', '192.168.1.50:70000')).toMatch(/Port/);
    expect(printerAddressProblem('lan', 'http://x')).toMatch(/LAN/);
    expect(printerAddressProblem('bluetooth', '00:11:22:AA:BB:CC')).toBeNull();
    expect(printerAddressProblem('bluetooth', '0011')).toMatch(/Bluetooth/);
    expect(printerAddressProblem('usb', 'POS-80')).toBeNull();
    expect(printerAddressProblem('usb', '/dev/usb/lp0')).toBeNull();
    expect(printerAddressProblem('usb', '  ')).toMatch(/Windows/);
  });
});
