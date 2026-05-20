import { describe, expect, it } from 'vitest';
import { computeEffectivePrice } from './effective-price.js';
import type { Promotion } from '../db/schema.js';

function promo(partial: Partial<Promotion>): Promotion {
  return {
    id: 1,
    name: 'p',
    scope: 'product',
    discountType: 'percentage',
    discountValue: '0',
    productId: null,
    categoryId: null,
    startsAt: new Date(),
    endsAt: new Date(Date.now() + 3600_000),
    status: 'active',
    priority: 2,
    createdAt: new Date(),
    ...partial,
  };
}

describe('computeEffectivePrice', () => {
  it('returns base price when no promotion', () => {
    expect(computeEffectivePrice('100.00', null)).toEqual({
      effectivePrice: '100.00',
      activePromotionId: null,
    });
  });

  it('applies percentage discount', () => {
    const p = promo({ id: 42, discountType: 'percentage', discountValue: '50' });
    expect(computeEffectivePrice('100.00', p)).toEqual({
      effectivePrice: '50.00',
      activePromotionId: 42,
    });
  });

  it('applies non-integer percentage discount', () => {
    const p = promo({ id: 7, discountType: 'percentage', discountValue: '12.5' });
    expect(computeEffectivePrice('80.00', p)).toEqual({
      effectivePrice: '70.00',
      activePromotionId: 7,
    });
  });

  it('applies fixed discount', () => {
    const p = promo({ id: 99, discountType: 'fixed', discountValue: '15.00' });
    expect(computeEffectivePrice('50.00', p)).toEqual({
      effectivePrice: '35.00',
      activePromotionId: 99,
    });
  });

  it('clamps at zero when discount exceeds base', () => {
    const p = promo({ id: 1, discountType: 'fixed', discountValue: '200.00' });
    expect(computeEffectivePrice('100.00', p)).toEqual({
      effectivePrice: '0.00',
      activePromotionId: 1,
    });
  });

  it('handles small decimal base prices', () => {
    const p = promo({ id: 1, discountType: 'percentage', discountValue: '10' });
    expect(computeEffectivePrice('9.99', p)).toEqual({
      effectivePrice: '8.99',
      activePromotionId: 1,
    });
  });
});
