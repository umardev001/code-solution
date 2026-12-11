/**
 * Slip layouts (spec Section 12): KOT, customer bill, printer test and day report.
 * A builder returns a SlipDoc (layout blocks, no pixels). The server stores it in
 * print_jobs.payload and renders it to a black/white bitmap the width of the paper
 * (58 mm = 384 dots, 80 mm = 576 dots), so Urdu, logo and big fonts print on any
 * cheap thermal printer. Version A (Android) renders the same blocks with Canvas.
 */
import { bpToPercentString, formatMoney } from './money.js';
import type { Bill, BusinessDay, Order, OrderItem, PaymentMethod, SlipBlock, SlipDoc } from './schemas.js';

export type SlipLang = 'en' | 'ur' | 'both';
export type PaperWidth = 58 | 80;

/** Printable width in dots at 203 dpi. */
export const PAPER_DOTS: Record<PaperWidth, number> = { 58: 384, 80: 576 };
/** Characters per line in the printer's own text mode (for reference / plain-text fallback). */
export const PAPER_CHARS: Record<PaperWidth, number> = { 58: 32, 80: 48 };

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, { en: string; ur: string }> = {
  cash: { en: 'Cash', ur: 'نقد' },
  card: { en: 'Card', ur: 'کارڈ' },
  jazzcash: { en: 'JazzCash', ur: 'جاز کیش' },
  easypaisa: { en: 'Easypaisa', ur: 'ایزی پیسہ' },
  bank: { en: 'Bank transfer', ur: 'بینک ٹرانسفر' },
};

const pad2 = (n: number) => n.toString().padStart(2, '0');

/** "11-12-2026 09:41 PM" in the given time zone (minutes east of UTC). */
export function formatSlipTime(ms: number, utcOffsetMinutes: number): string {
  const d = new Date(ms + utcOffsetMinutes * 60_000);
  const h = d.getUTCHours();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${pad2(d.getUTCDate())}-${pad2(d.getUTCMonth() + 1)}-${d.getUTCFullYear()} ${pad2(h12)}:${pad2(d.getUTCMinutes())} ${h < 12 ? 'AM' : 'PM'}`;
}

/** Amount without currency: 123450 -> "1,234.50", -40 -> "-0.40". */
export function slipAmount(paisa: number): string {
  return formatMoney(paisa, '').replace(/\s+/g, '');
}

/** Names to print for the slip language (Urdu falls back to English when empty). */
export function slipNames(en: string, ur: string | null | undefined, lang: SlipLang): string[] {
  const u = (ur ?? '').trim();
  if (lang === 'en' || !u) return [en];
  if (lang === 'ur') return [u];
  return [en, u];
}

const pct = (bp: number) => `${bpToPercentString(bp)}%`;

// ------------------------------------------------------------------ KOT
export interface KotInput {
  paper: PaperWidth;
  lang: SlipLang;
  order: Pick<Order, 'day_no' | 'table_label' | 'type' | 'source' | 'created_by_name' | 'created_at' | 'note' | 'is_addon'>;
  /** only the lines for this printer */
  items: OrderItem[];
  printer_name: string;
  /** default: "ADD-ON" when the order is not the first of its session */
  heading?: 'ADD-ON' | 'CANCEL' | null;
  utc_offset_minutes: number;
}

export function kotWhere(order: Pick<Order, 'table_label' | 'type'>): string {
  if (order.table_label) return `TABLE ${order.table_label}`;
  return order.type === 'delivery' ? 'DELIVERY' : 'TAKEAWAY';
}

/** Kitchen slip: big table + order number, ADD-ON / CANCEL heading, qty x item, variant, add-ons, notes inverted, no prices. */
export function buildKotSlip(i: KotInput): SlipDoc {
  const b: SlipBlock[] = [];
  const where = kotWhere(i.order);
  b.push({ t: 'row', size: 'xl', bold: true, cols: [{ text: where, w: 0.64 }, { text: `#${i.order.day_no}`, w: 0.36, align: 'right' }] });
  const by = i.order.source === 'qr' ? 'QR' : (i.order.created_by_name ?? 'Staff');
  b.push({ t: 'row', size: 'sm', cols: [{ text: formatSlipTime(i.order.created_at, i.utc_offset_minutes), w: 0.6 }, { text: by, w: 0.4, align: 'right' }] });
  const heading = i.heading === undefined ? (i.order.is_addon ? 'ADD-ON' : null) : i.heading;
  if (heading) {
    b.push({ t: 'space', h: 4 });
    b.push({ t: 'text', text: heading === 'ADD-ON' ? 'ADD-ON  اضافی' : 'CANCEL  منسوخ', size: 'lg', bold: true, align: 'center', invert: true });
  }
  b.push({ t: 'line', style: 'solid' });
  let count = 0;
  i.items.forEach((it, idx) => {
    count += it.qty;
    if (idx > 0) b.push({ t: 'line', style: 'dashed' });
    const nm = slipNames(it.name_en, it.name_ur, i.lang);
    b.push({ t: 'row', size: 'lg', bold: true, cols: [{ text: `${it.qty} x`, w: 0.17 }, { text: nm[0], w: 0.83 }] });
    for (const extra of nm.slice(1)) b.push({ t: 'row', size: 'lg', cols: [{ text: '', w: 0.17 }, { text: extra, w: 0.83, align: 'right' }] });
    if (it.variant) b.push({ t: 'row', size: 'md', bold: true, cols: [{ text: '', w: 0.17 }, { text: slipNames(it.variant.name_en, it.variant.name_ur, i.lang).join(' / '), w: 0.83 }] });
    for (const a of it.addons) {
      const n = slipNames(a.name_en, a.name_ur, i.lang).join(' / ');
      b.push({ t: 'row', size: 'md', cols: [{ text: '', w: 0.17 }, { text: `+ ${n}${a.qty > 1 ? ` x${a.qty}` : ''}`, w: 0.83 }] });
    }
    if (it.note.trim()) b.push({ t: 'text', text: it.note.trim(), size: 'md', bold: true, invert: true });
  });
  if (i.order.note.trim()) {
    b.push({ t: 'line', style: 'solid' });
    b.push({ t: 'text', text: `NOTE: ${i.order.note.trim()}`, size: 'md', bold: true, invert: true });
  }
  b.push({ t: 'line', style: 'solid' });
  b.push({ t: 'row', size: 'sm', cols: [{ text: i.printer_name, w: 0.6 }, { text: `${count} item${count === 1 ? '' : 's'}`, w: 0.4, align: 'right' }] });
  return { v: 1, kind: 'kot', paper: i.paper, title: `${heading === 'CANCEL' ? 'CANCEL ' : ''}KOT #${i.order.day_no} ${where}`, blocks: b, cut: true, drawer: false };
}

// ------------------------------------------------------------------ bill
export interface SlipRestaurant {
  name: string;
  name_ur: string;
  address: string;
  phone: string;
  ntn: string;
  footer: string;
  has_logo: boolean;
}

export interface BillSlipInput {
  paper: PaperWidth;
  lang: SlipLang;
  restaurant: SlipRestaurant;
  bill: Bill;
  utc_offset_minutes: number;
  /** reprint: prints "COPY" */
  copy: boolean;
  /** printed time (default: bill time) */
  printed_at?: number;
}

function header(b: SlipBlock[], r: SlipRestaurant, lang: SlipLang): void {
  if (r.has_logo) b.push({ t: 'logo' });
  b.push({ t: 'text', text: r.name, size: 'lg', bold: true, align: 'center' });
  if (lang !== 'en' && r.name_ur.trim()) b.push({ t: 'text', text: r.name_ur.trim(), size: 'md', align: 'center' });
  if (r.address.trim()) b.push({ t: 'text', text: r.address.trim(), size: 'sm', align: 'center' });
  const contact = [r.phone.trim() ? `Ph: ${r.phone.trim()}` : '', r.ntn.trim() ? `NTN: ${r.ntn.trim()}` : ''].filter(Boolean).join('   ');
  if (contact) b.push({ t: 'text', text: contact, size: 'sm', align: 'center' });
}

/** Label + amount row. On 58 mm paper the label gets more room and the big TOTAL steps down a size so it fits on one line. */
const paperRow = (label: string, amount: string, opts: { bold?: boolean; size?: 'sm' | 'md' | 'lg' | 'xl'; paper?: PaperWidth } = {}): SlipBlock => {
  const narrow = opts.paper === 58;
  const big = opts.size === 'xl';
  const lw = !narrow ? 0.6 : big ? 0.4 : 0.66;
  return {
    t: 'row',
    size: narrow ? (big ? 'lg' : 'sm') : (opts.size ?? 'md'),
    bold: opts.bold,
    cols: [{ text: label, w: lw }, { text: amount, w: 1 - lw, align: 'right' }],
  };
};

/** Customer bill: header, bill no / time / table / waiter / cashier, lines, totals, payments, footer. */
export function buildBillSlip(i: BillSlipInput): SlipDoc {
  const { bill, lang } = i;
  const wide = i.paper === 80;
  const b: SlipBlock[] = [];
  const totalRow = (label: string, amount: string, opts: { bold?: boolean; size?: 'sm' | 'md' | 'lg' | 'xl' } = {}) => paperRow(label, amount, { ...opts, paper: i.paper });
  header(b, i.restaurant, lang);
  b.push({ t: 'line', style: 'solid' });
  if (bill.status === 'void') b.push({ t: 'text', text: 'VOID', size: 'xl', bold: true, align: 'center', invert: true });
  if (i.copy) b.push({ t: 'text', text: 'COPY', size: 'md', bold: true, align: 'center', invert: true });
  b.push({
    t: 'row',
    size: wide ? 'md' : 'sm',
    bold: true,
    cols: [{ text: `Bill # ${bill.bill_no}`, w: wide ? 0.45 : 0.35 }, { text: formatSlipTime(i.printed_at ?? bill.created_at, i.utc_offset_minutes), w: wide ? 0.55 : 0.65, align: 'right' }],
  });
  const where = bill.table_label ? `Table ${bill.table_label}` : bill.order_type === 'delivery' ? 'Delivery' : 'Takeaway';
  b.push({ t: 'row', size: 'sm', cols: [{ text: where, w: 0.4 }, { text: `Order # ${bill.order_nos.join(', ')}`, w: 0.6, align: 'right' }] });
  b.push({
    t: 'row',
    size: 'sm',
    cols: [
      { text: bill.waiter_name ? `Waiter: ${bill.waiter_name}` : '', w: 0.5 },
      { text: bill.created_by_name ? `Cashier: ${bill.created_by_name}` : '', w: 0.5, align: 'right' },
    ],
  });
  b.push({ t: 'line', style: 'solid' });

  const cols = (name: string, qty: string, rate: string, amount: string) =>
    wide
      ? [{ text: name, w: 0.5 }, { text: qty, w: 0.1, align: 'right' as const }, { text: rate, w: 0.18, align: 'right' as const }, { text: amount, w: 0.22, align: 'right' as const }]
      : [{ text: name, w: 0.58 }, { text: qty, w: 0.12, align: 'right' as const }, { text: amount, w: 0.3, align: 'right' as const }];
  b.push({ t: 'row', size: 'sm', bold: true, cols: cols('Item', 'Qty', 'Rate', 'Amount') });
  b.push({ t: 'line', style: 'dashed' });
  for (const l of bill.lines) {
    const nm = slipNames(l.name_en, l.name_ur, lang);
    const variant = l.variant_en ? slipNames(l.variant_en, l.variant_ur, lang === 'both' ? 'en' : lang)[0] : null;
    b.push({ t: 'row', size: 'md', cols: cols(variant ? `${nm[0]} (${variant})` : nm[0], String(l.qty), slipAmount(l.unit_price), slipAmount(l.amount)) });
    if (nm[1]) b.push({ t: 'row', size: 'sm', cols: [{ text: l.variant_ur ? `${nm[1]} (${l.variant_ur})` : nm[1], w: wide ? 0.5 : 0.58, align: 'right' }, { text: '', w: wide ? 0.5 : 0.42 }] });
    for (const a of l.addons) {
      const an = slipNames(a.name_en, a.name_ur, lang === 'both' ? 'en' : lang)[0];
      b.push({ t: 'row', size: 'sm', cols: [{ text: `  + ${an}${a.qty > 1 ? ` x${a.qty}` : ''}`, w: 1 }] });
    }
  }
  b.push({ t: 'line', style: 'solid' });
  b.push(totalRow('Subtotal', slipAmount(bill.subtotal)));
  if (bill.discount_amount > 0) {
    b.push(totalRow(bill.discount_type === 'percent' ? `Discount (${pct(bill.discount_value)})` : 'Discount', `-${slipAmount(bill.discount_amount)}`));
  }
  if (bill.service_charge > 0) b.push(totalRow(`Service charge (${pct(bill.rates.service_charge_bp)})`, slipAmount(bill.service_charge)));
  if (bill.rates.tax_inclusive) {
    if (bill.tax_added > 0) b.push(totalRow(`Tax on service (${pct(bill.rates.tax_rate_bp)})`, slipAmount(bill.tax_added)));
  } else if (bill.tax > 0) {
    b.push(totalRow(`Tax (${pct(bill.rates.tax_rate_bp)})`, slipAmount(bill.tax)));
  }
  if (bill.rounding !== 0) b.push(totalRow('Rounding', slipAmount(bill.rounding), { size: 'sm' }));
  b.push({ t: 'line', style: 'double' });
  b.push(totalRow('TOTAL', `Rs ${slipAmount(bill.total)}`, { bold: true, size: 'xl' }));
  if (bill.rates.tax_inclusive && bill.tax_included > 0) {
    b.push(totalRow(`Incl. tax (${pct(bill.rates.tax_rate_bp)})`, slipAmount(bill.tax_included), { size: 'sm' }));
  }
  if (bill.payments.length > 0) {
    b.push({ t: 'line', style: 'dashed' });
    for (const p of bill.payments) {
      const label = PAYMENT_METHOD_LABELS[p.method].en + (p.reference ? ` (${p.reference})` : '');
      b.push(totalRow(label, slipAmount(p.amount)));
      if (p.tendered !== null && p.tendered > p.amount) {
        b.push(totalRow('  Received', slipAmount(p.tendered), { size: 'sm' }));
        b.push(totalRow('  Change', slipAmount(p.change), { size: 'sm' }));
      }
    }
    if (bill.balance > 0) b.push(totalRow('Balance due', slipAmount(bill.balance), { bold: true }));
    if (bill.status === 'paid') b.push({ t: 'text', text: 'PAID', size: 'lg', bold: true, align: 'center' });
  }
  b.push({ t: 'line', style: 'solid' });
  b.push({ t: 'text', text: lang === 'en' ? 'Thank you!' : 'Shukriya!  شکریہ', size: 'md', bold: true, align: 'center' });
  if (i.restaurant.footer.trim()) b.push({ t: 'text', text: i.restaurant.footer.trim(), size: 'sm', align: 'center' });
  return { v: 1, kind: 'bill', paper: i.paper, title: `Bill #${bill.bill_no}${i.copy ? ' (copy)' : ''}`, blocks: b, cut: true, drawer: false };
}

// ------------------------------------------------------------------ test print
export interface TestSlipInput {
  paper: PaperWidth;
  printer_name: string;
  connection: string;
  address: string;
  restaurant_name: string;
  at: number;
  utc_offset_minutes: number;
}

/** "Test print" (spec Section 12): one Urdu and one English line, plus size and alignment checks. */
export function buildTestSlip(i: TestSlipInput): SlipDoc {
  const b: SlipBlock[] = [
    { t: 'text', text: 'TEST PRINT', size: 'xl', bold: true, align: 'center', invert: true },
    { t: 'text', text: i.restaurant_name, size: 'lg', bold: true, align: 'center' },
    { t: 'line', style: 'solid' },
    { t: 'row', size: 'sm', cols: [{ text: 'Printer', w: 0.35 }, { text: i.printer_name, w: 0.65, align: 'right' }] },
    { t: 'row', size: 'sm', cols: [{ text: 'Paper', w: 0.35 }, { text: `${i.paper} mm (${PAPER_DOTS[i.paper]} dots)`, w: 0.65, align: 'right' }] },
    { t: 'row', size: 'sm', cols: [{ text: 'Connection', w: 0.35 }, { text: `${i.connection} ${i.address}`.trim(), w: 0.65, align: 'right' }] },
    { t: 'row', size: 'sm', cols: [{ text: 'Time', w: 0.35 }, { text: formatSlipTime(i.at, i.utc_offset_minutes), w: 0.65, align: 'right' }] },
    { t: 'line', style: 'dashed' },
    { t: 'text', text: 'English: Chicken Karahi x 2 - Rs 2,600', size: 'md' },
    { t: 'text', text: 'اردو: چکن کڑاہی، کم مرچ، اضافی نان۔ شکریہ!', size: 'lg', align: 'right' },
    { t: 'line', style: 'dashed' },
    { t: 'text', text: 'Small text 0123456789', size: 'sm' },
    { t: 'text', text: 'Medium text', size: 'md' },
    { t: 'text', text: 'Large text', size: 'lg', bold: true },
    { t: 'text', text: 'TABLE 5  #27', size: 'xl', bold: true },
    { t: 'text', text: 'نوٹ: پیاز نہ ڈالیں', size: 'md', bold: true, invert: true },
    { t: 'row', size: 'md', cols: [{ text: 'Left', w: 0.33 }, { text: 'Center', w: 0.34, align: 'center' }, { text: 'Right', w: 0.33, align: 'right' }] },
    { t: 'line', style: 'double' },
    { t: 'text', text: 'If both lines above are clear, this printer is ready.', size: 'sm', align: 'center' },
  ];
  return { v: 1, kind: 'test', paper: i.paper, title: `Test print: ${i.printer_name}`, blocks: b, cut: true, drawer: false };
}

// ------------------------------------------------------------------ day report (Z-report)
export interface DayReportSlipInput {
  paper: PaperWidth;
  restaurant_name: string;
  day: BusinessDay;
  utc_offset_minutes: number;
}

export function buildDayReportSlip(i: DayReportSlipInput): SlipDoc {
  const { day } = i;
  const t = day.totals;
  const tm = (ms: number | null) => (ms === null ? '-' : formatSlipTime(ms, i.utc_offset_minutes));
  const r = (label: string, value: string, opts: { bold?: boolean; size?: 'sm' | 'md' | 'lg' } = {}) => paperRow(label, value, { ...opts, paper: i.paper });
  const b: SlipBlock[] = [
    { t: 'text', text: day.closed_at ? 'DAY CLOSE  Z-REPORT' : 'DAY REPORT (OPEN)', size: 'lg', bold: true, align: 'center', invert: true },
    { t: 'text', text: i.restaurant_name, size: 'md', bold: true, align: 'center' },
    { t: 'line', style: 'solid' },
    r('Opened', tm(day.opened_at), { size: 'sm' }),
    r('  by', day.opened_by_name ?? 'auto', { size: 'sm' }),
    r('Closed', tm(day.closed_at), { size: 'sm' }),
    r('  by', day.closed_by_name ?? '-', { size: 'sm' }),
    { t: 'line', style: 'dashed' },
    r('Orders', String(t.orders)),
    r('Cancelled orders', `${t.cancelled_orders} (${slipAmount(t.cancelled_amount)})`),
    r('Bills', t.first_bill_no === null ? '0' : `${t.bills} (#${t.first_bill_no}-${t.last_bill_no})`),
    r('Void bills', String(t.void_bills)),
    { t: 'line', style: 'dashed' },
    r('Gross sales', slipAmount(t.subtotal)),
    r('Discount', `-${slipAmount(t.discount)}`),
    r('Service charge', slipAmount(t.service_charge)),
    r('Tax', slipAmount(t.tax)),
    r('Rounding', slipAmount(t.rounding)),
    { t: 'line', style: 'double' },
    r('NET SALES', `Rs ${slipAmount(t.total)}`, { bold: true, size: 'lg' }),
    r('Average bill', slipAmount(t.average_bill), { size: 'sm' }),
    { t: 'line', style: 'dashed' },
    { t: 'text', text: 'Payments', size: 'md', bold: true },
  ];
  for (const m of Object.keys(PAYMENT_METHOD_LABELS) as PaymentMethod[]) {
    if (t.payments[m] > 0 || m === 'cash' || m === 'card') b.push(r(`  ${PAYMENT_METHOD_LABELS[m].en}`, slipAmount(t.payments[m])));
  }
  b.push(r('  Total received', slipAmount(t.payments_total), { bold: true }));
  b.push({ t: 'line', style: 'dashed' });
  b.push(r('Opening cash', slipAmount(t.opening_cash)));
  b.push(r('Cash sales', slipAmount(t.payments.cash)));
  b.push(r('Expected in drawer', slipAmount(t.cash_expected), { bold: true }));
  if (t.closing_cash !== null) {
    b.push(r('Counted', slipAmount(t.closing_cash)));
    const d = t.cash_difference ?? 0;
    b.push(r(d < 0 ? 'SHORT' : d > 0 ? 'OVER' : 'Difference', slipAmount(d), { bold: true }));
  }
  if (t.unpaid_bills > 0) b.push(r('Unpaid bills', `${t.unpaid_bills} (${slipAmount(t.unpaid_amount)})`, { bold: true }));
  if (day.note.trim()) {
    b.push({ t: 'line', style: 'dashed' });
    b.push({ t: 'text', text: `Note: ${day.note.trim()}`, size: 'sm' });
  }
  b.push({ t: 'line', style: 'solid' });
  b.push({ t: 'text', text: 'Signature: ____________', size: 'sm' });
  return { v: 1, kind: 'report', paper: i.paper, title: day.closed_at ? 'Day close report' : 'Day report', blocks: b, cut: true, drawer: false };
}

/** Just open the cash drawer (ESC p), nothing printed. */
export function buildDrawerSlip(paper: PaperWidth): SlipDoc {
  return { v: 1, kind: 'drawer', paper, title: 'Open cash drawer', blocks: [], cut: false, drawer: true };
}
