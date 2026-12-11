/**
 * Bill calculation (spec Section 5, "Bill ka hisaab").
 *
 *   Total = round( (S - D) + SC + T )
 *   SC    = (S - D) * sc%                      (dine-in only)
 *   T     = (S - D + SC) * tax%                (SC part only if tax_on_service_charge)
 *
 * S = subtotal of non-cancelled lines, D = discount (amount, or % of S).
 * All amounts are integer paisa, all rates integer basis points.
 *
 * Tax-inclusive mode (menu prices already include tax): the goods tax is
 * *extracted* from (S - D) instead of added: goodsTax = (S - D) - (S - D) / (1 + tax%).
 * Service charge is still (S - D) * sc%, and if tax_on_service_charge is on,
 * tax on the service charge is added on top (that part is not inside any price).
 */
import { BP_100_PERCENT, assertInt, mulDivRound, percentOf, roundToStep } from './money.js';
import { can, type Role } from './permissions.js';

export type DiscountType = 'percent' | 'amount';
export type OrderType = 'dine_in' | 'takeaway' | 'delivery';
/** Rounding step in paisa: none, Rs 1, Rs 5, Rs 10. */
export type RoundingStep = 0 | 100 | 500 | 1000;
export const ROUNDING_STEPS: readonly RoundingStep[] = [0, 100, 500, 1000];

export interface BillSettings {
  tax_rate_bp: number;
  tax_inclusive: boolean;
  tax_on_service_charge: boolean;
  service_charge_bp: number;
  rounding: RoundingStep;
}

export interface Discount {
  type: DiscountType;
  /** percent: basis points (1000 = 10%); amount: paisa */
  value: number;
}

export interface BillInput {
  /** S: sum of line totals of non-cancelled lines, paisa */
  subtotal: number;
  discount?: Discount | null;
  order_type: OrderType;
  settings: BillSettings;
}

export interface BillBreakdown {
  subtotal: number;
  discount_type: DiscountType | null;
  discount_value: number;
  discount_amount: number;
  /** S - D */
  net_subtotal: number;
  service_charge: number;
  /** total tax on the bill (included + added) */
  tax: number;
  /** part of `tax` that is already inside menu prices (tax-inclusive mode) */
  tax_included: number;
  /** part of `tax` that is added on top of prices */
  tax_added: number;
  /** total before rounding */
  gross_total: number;
  /** rounding adjustment, can be negative */
  rounding: number;
  total: number;
}

export interface LineAddon {
  price: number;
  qty: number;
}

/** Unit price of one line: (variant price or base price) + sum(addon price * addon qty). */
export function lineUnitPrice(basePrice: number, variantPrice: number | null | undefined, addons: readonly LineAddon[] = []): number {
  const price = variantPrice ?? basePrice;
  assertInt(price, 'price');
  let unit = price;
  for (const a of addons) {
    assertInt(a.price, 'addon.price');
    assertInt(a.qty, 'addon.qty');
    unit += a.price * a.qty;
  }
  return unit;
}

/** Line total = unit price * qty. */
export function lineTotal(unitPrice: number, qty: number): number {
  assertInt(unitPrice, 'unitPrice');
  assertInt(qty, 'qty');
  return unitPrice * qty;
}

/** Sum of non-cancelled line totals. */
export function subtotalOf(lines: readonly { line_total: number; cancelled?: boolean }[]): number {
  let s = 0;
  for (const l of lines) if (!l.cancelled) s += l.line_total;
  return s;
}

/** Discount amount D for subtotal S. Never more than S, never negative. */
export function discountAmount(subtotal: number, discount?: Discount | null): number {
  assertInt(subtotal, 'subtotal');
  if (!discount || discount.value <= 0) return 0;
  assertInt(discount.value, 'discount.value');
  const d = discount.type === 'percent'
    ? percentOf(subtotal, Math.min(discount.value, BP_100_PERCENT))
    : discount.value;
  return Math.max(0, Math.min(d, subtotal));
}

/** Discount as basis points of the subtotal (used for role discount limits). */
export function discountPercentBp(subtotal: number, discount?: Discount | null): number {
  if (!discount || subtotal <= 0) return 0;
  if (discount.type === 'percent') return discount.value;
  return mulDivRound(Math.min(discount.value, subtotal), BP_100_PERCENT, subtotal);
}

export function calculateBill(input: BillInput): BillBreakdown {
  const { subtotal, settings } = input;
  assertInt(subtotal, 'subtotal');
  if (subtotal < 0) throw new RangeError('subtotal must be >= 0');
  assertInt(settings.tax_rate_bp, 'tax_rate_bp');
  assertInt(settings.service_charge_bp, 'service_charge_bp');

  const discount = input.discount && input.discount.value > 0 ? input.discount : null;
  const D = discountAmount(subtotal, discount);
  const base = subtotal - D;
  const SC = input.order_type === 'dine_in' ? percentOf(base, settings.service_charge_bp) : 0;

  let taxIncluded = 0;
  let taxAdded = 0;
  if (settings.tax_inclusive) {
    // (S - D) already contains tax: extract it.
    const netGoods = mulDivRound(base, BP_100_PERCENT, BP_100_PERCENT + settings.tax_rate_bp);
    taxIncluded = base - netGoods;
    taxAdded = settings.tax_on_service_charge ? percentOf(SC, settings.tax_rate_bp) : 0;
  } else {
    const taxBase = base + (settings.tax_on_service_charge ? SC : 0);
    taxAdded = percentOf(taxBase, settings.tax_rate_bp);
  }

  const gross = base + SC + taxAdded;
  const total = roundToStep(gross, settings.rounding);

  return {
    subtotal,
    discount_type: discount?.type ?? null,
    discount_value: discount?.value ?? 0,
    discount_amount: D,
    net_subtotal: base,
    service_charge: SC,
    tax: taxIncluded + taxAdded,
    tax_included: taxIncluded,
    tax_added: taxAdded,
    gross_total: gross,
    rounding: total - gross,
    total,
  };
}

/**
 * Highest discount (basis points of the subtotal) a role may give without approval
 * (spec Section 4: Cashier and Manager up to their limit, Owner unlimited = null).
 */
export function discountLimitBp(role: Role, limits: { cashier_bp: number; manager_bp: number }): number | null {
  if (can(role, 'discount.unlimited')) return null;
  if (!can(role, 'discount.give')) return 0;
  return role === 'manager' ? limits.manager_bp : limits.cashier_bp;
}
