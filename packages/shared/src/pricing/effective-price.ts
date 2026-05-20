import type { Promotion } from '../db/schema.js';
import { fromCents, maxCents, toCents, type MoneyCents } from './money.js';

export interface EffectivePriceResult {
  effectivePrice: string;
  activePromotionId: number | null;
}

// Pure function. Does NOT decide which promotion wins — caller passes the
// already-resolved one (see resolveActivePromotion). Returns base price
// unchanged if no promotion given.
export function computeEffectivePrice(
  basePrice: string,
  promotion: Promotion | null,
): EffectivePriceResult {
  const baseCents = toCents(basePrice);
  if (!promotion) {
    return { effectivePrice: fromCents(baseCents), activePromotionId: null };
  }
  const discounted = applyDiscount(baseCents, promotion);
  // Never let effective price go below 0.
  const safe = maxCents(discounted, 0n);
  return { effectivePrice: fromCents(safe), activePromotionId: promotion.id };
}

function applyDiscount(baseCents: MoneyCents, promo: Promotion): MoneyCents {
  const value = toCents(promo.discountValue);
  if (promo.discountType === 'percentage') {
    // percentage stored as 0..100 (e.g. 50 = 50%). value is in cents (5000 => 50.00%).
    // discount = base * (value / 10000), rounded half-up to nearest cent.
    return baseCents - halfUpDivide(baseCents * value, 10_000n);
  }
  // fixed: value is an absolute amount in same currency.
  return baseCents - value;
}

// Banker's rounding would be nicer but retail typically uses half-up. We do
// half-up on positives; for negative numerators (impossible here since base
// and value are both non-negative) we'd want symmetric handling.
function halfUpDivide(numerator: MoneyCents, denominator: MoneyCents): MoneyCents {
  return (numerator + denominator / 2n) / denominator;
}
