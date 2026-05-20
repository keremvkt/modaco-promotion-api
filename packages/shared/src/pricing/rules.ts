import { fromCents, toCents, type MoneyCents } from './money.js';

// Dynamic pricing rules applied to vendor ingestion rows before persistence.
// All functions are pure to keep ingestion workers RAM-cheap and easy to test.

export interface VendorRow {
  sku: string;
  name: string;
  categorySlug: string;
  basePrice: string;
  stockQuantity: number;
}

export interface NormalizedRow extends VendorRow {
  // Post-rules base price (cents internally, NUMERIC string at the edge).
  basePrice: string;
}

export interface RuleContext {
  // Some vendors send prices in major units like "12.5" or "12,50"; we
  // normalize at parse boundary already, this stays cents-based here.
  minimumMarginCents?: MoneyCents;
  categoryMarkupPct?: Record<string, number>; // slug -> percent (e.g. 5 = +5%)
}

export function applyVendorRules(row: VendorRow, ctx: RuleContext = {}): NormalizedRow {
  let cents = toCents(row.basePrice);

  // 1. Category-based markup (if defined for this category).
  const markupPct = ctx.categoryMarkupPct?.[row.categorySlug];
  if (markupPct && markupPct !== 0) {
    cents = cents + (cents * BigInt(Math.round(markupPct * 100))) / 10_000n;
  }

  // 2. Minimum margin guard — never sell below configured floor.
  const floor = ctx.minimumMarginCents;
  if (floor !== undefined && cents < floor) {
    cents = floor;
  }

  // 3. Round to nearest cent — already cents, but guards against any drift.
  // (toCents truncates, so this is implicit. Documented intent only.)

  return {
    ...row,
    basePrice: fromCents(cents),
  };
}
