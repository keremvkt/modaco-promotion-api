import { describe, expect, it } from 'vitest';
import {
  activeCategoryPromotionKey,
  categoryVersionKey,
  productDetailKey,
  productVersionKey,
  singleflightLockKey,
} from './keys.js';

describe('cache keys', () => {
  it('builds stable detail keys with both versions baked in', () => {
    expect(productDetailKey({ productId: 1, productVersion: 0, categoryVersion: 0 })).toBe(
      'prod:1:p0:c0',
    );
    expect(productDetailKey({ productId: 7, productVersion: 3, categoryVersion: 12 })).toBe(
      'prod:7:p3:c12',
    );
  });

  it('different versions produce different keys (invalidation property)', () => {
    const a = productDetailKey({ productId: 5, productVersion: 0, categoryVersion: 0 });
    const b = productDetailKey({ productId: 5, productVersion: 0, categoryVersion: 1 });
    const c = productDetailKey({ productId: 5, productVersion: 1, categoryVersion: 0 });
    expect(new Set([a, b, c]).size).toBe(3);
  });

  it('version counter keys', () => {
    expect(categoryVersionKey(42)).toBe('cat:42:ver');
    expect(productVersionKey(7)).toBe('prod:7:ver');
  });

  it('lock and category memo keys', () => {
    expect(singleflightLockKey(1)).toBe('prod:1:lock');
    expect(activeCategoryPromotionKey(3)).toBe('cat:3:active-promo');
  });
});
