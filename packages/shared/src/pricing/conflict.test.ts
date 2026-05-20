import { describe, expect, it } from 'vitest';
import { isWithinWindow, resolveActivePromotion } from './conflict.js';
import type { Promotion } from '../db/schema.js';

function p(partial: Partial<Promotion>): Promotion {
  return {
    id: 1,
    name: 'x',
    scope: 'product',
    discountType: 'percentage',
    discountValue: '10',
    productId: null,
    categoryId: null,
    startsAt: new Date('2020-01-01T00:00:00Z'),
    endsAt: new Date('2030-01-01T00:00:00Z'),
    status: 'active',
    priority: 2,
    createdAt: new Date(),
    ...partial,
  };
}

describe('resolveActivePromotion', () => {
  it('returns null when neither given', () => {
    expect(resolveActivePromotion(null, null)).toBeNull();
    expect(resolveActivePromotion(undefined, undefined)).toBeNull();
  });

  it('returns category when only category given', () => {
    const c = p({ id: 5, scope: 'category', priority: 1 });
    expect(resolveActivePromotion(null, c)).toBe(c);
  });

  it('returns product when only product given', () => {
    const pr = p({ id: 9, scope: 'product', priority: 2 });
    expect(resolveActivePromotion(pr, null)).toBe(pr);
  });

  it('product wins over category (priority rule)', () => {
    const pr = p({ id: 9, scope: 'product', priority: 2, discountValue: '5' });
    const c = p({ id: 11, scope: 'category', priority: 1, discountValue: '90' });
    expect(resolveActivePromotion(pr, c)).toBe(pr);
  });

  it('ignores cancelled promotions', () => {
    const cancelled = p({ id: 9, scope: 'product', status: 'cancelled' });
    const c = p({ id: 11, scope: 'category', priority: 1 });
    expect(resolveActivePromotion(cancelled, c)).toBe(c);
  });
});

describe('isWithinWindow', () => {
  const promo = p({
    startsAt: new Date('2024-01-01T00:00:00Z'),
    endsAt: new Date('2024-02-01T00:00:00Z'),
  });
  it('is true within window', () => {
    expect(isWithinWindow(promo, new Date('2024-01-15T12:00:00Z'))).toBe(true);
  });
  it('is false before window', () => {
    expect(isWithinWindow(promo, new Date('2023-12-31T23:59:59Z'))).toBe(false);
  });
  it('is false at end (exclusive)', () => {
    expect(isWithinWindow(promo, new Date('2024-02-01T00:00:00Z'))).toBe(false);
  });
  it('is true at start (inclusive)', () => {
    expect(isWithinWindow(promo, new Date('2024-01-01T00:00:00Z'))).toBe(true);
  });
});
