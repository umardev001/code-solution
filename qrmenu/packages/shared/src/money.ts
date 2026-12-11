/**
 * Money helpers. All money in the system is an integer number of **paisa**
 * (Rs 550 = 55000). Rates (tax, service charge, percent discounts) are integer
 * **basis points** (16% = 1600, 12.5% = 1250). No floating point money anywhere.
 */

export const PAISA_PER_RUPEE = 100;
export const BP_100_PERCENT = 10000;

/** Throws if value is not a safe integer. */
export function assertInt(value: number, name = 'value'): void {
  if (!Number.isSafeInteger(value)) {
    throw new TypeError(`${name} must be a safe integer, got ${value}`);
  }
}

/**
 * Exact integer `round(a * num / den)` with round-half-up (away from zero for
 * negative numbers). Uses BigInt so it never loses precision.
 */
export function mulDivRound(a: number, num: number, den: number): number {
  assertInt(a, 'a');
  assertInt(num, 'num');
  assertInt(den, 'den');
  if (den === 0) throw new RangeError('division by zero');
  const n = BigInt(a) * BigInt(num);
  const d = BigInt(den);
  const neg = (n < 0n) !== (d < 0n);
  const absN = n < 0n ? -n : n;
  const absD = d < 0n ? -d : d;
  let q = absN / absD;
  const r = absN % absD;
  if (r * 2n >= absD) q += 1n;
  return Number(neg ? -q : q);
}

/** Percent of an amount: `round(amount * bp / 10000)`. */
export function percentOf(amountPaisa: number, bp: number): number {
  return mulDivRound(amountPaisa, bp, BP_100_PERCENT);
}

/** Round an amount to the nearest `step` paisa (half up). step 0 = no rounding. */
export function roundToStep(amountPaisa: number, stepPaisa: number): number {
  assertInt(amountPaisa, 'amount');
  assertInt(stepPaisa, 'step');
  if (stepPaisa <= 0) return amountPaisa;
  return mulDivRound(amountPaisa, 1, stepPaisa) * stepPaisa;
}

/** Rupees (possibly with decimals, e.g. from a form field) to paisa. */
export function rupeesToPaisa(rupees: number | string): number {
  const s = typeof rupees === 'number' ? rupees.toString() : rupees.trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) throw new RangeError(`invalid rupee amount: ${rupees}`);
  const neg = s.startsWith('-');
  const [whole, frac = ''] = s.replace('-', '').split('.');
  const paisa = Number(whole) * PAISA_PER_RUPEE + Number((frac + '00').slice(0, 2));
  return neg ? -paisa : paisa;
}

/** Format paisa for display, e.g. `formatMoney(55000) === "Rs 550"`, `formatMoney(55050) === "Rs 550.50"`. */
export function formatMoney(paisa: number, currency = 'Rs'): string {
  assertInt(paisa, 'paisa');
  const neg = paisa < 0;
  const abs = Math.abs(paisa);
  const rupees = Math.floor(abs / PAISA_PER_RUPEE);
  const p = abs % PAISA_PER_RUPEE;
  const whole = rupees.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const body = p === 0 ? whole : `${whole}.${p.toString().padStart(2, '0')}`;
  return `${neg ? '-' : ''}${currency} ${body}`;
}

/** Basis points to a human percent string: 1600 -> "16", 1250 -> "12.5". */
export function bpToPercentString(bp: number): string {
  assertInt(bp, 'bp');
  const whole = Math.trunc(bp / 100);
  const frac = Math.abs(bp % 100);
  if (frac === 0) return `${whole}`;
  return `${whole}.${frac.toString().padStart(2, '0').replace(/0$/, '')}`;
}

/** "16" / "12.5" -> basis points. */
export function percentStringToBp(percent: number | string): number {
  return rupeesToPaisa(percent);
}
