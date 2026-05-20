import { describe, expect, it } from 'vitest';
import { applyVendorRules } from './rules.js';
import { toCents } from './money.js';

const baseRow = {
  sku: 'A',
  name: 'A item',
  categorySlug: 'accessories',
  basePrice: '10.00',
  stockQuantity: 5,
};

describe('applyVendorRules', () => {
  it('returns row unchanged with empty context', () => {
    const out = applyVendorRules(baseRow);
    expect(out.basePrice).toBe('10.00');
  });

  it('applies category markup percent', () => {
    const out = applyVendorRules(baseRow, {
      categoryMarkupPct: { accessories: 5 },
    });
    expect(out.basePrice).toBe('10.50');
  });

  it('enforces minimum margin floor', () => {
    const out = applyVendorRules(
      { ...baseRow, basePrice: '0.50' },
      { minimumMarginCents: toCents('1.00') },
    );
    expect(out.basePrice).toBe('1.00');
  });

  it('combines markup and floor', () => {
    const out = applyVendorRules(
      { ...baseRow, basePrice: '0.10' },
      { categoryMarkupPct: { accessories: 10 }, minimumMarginCents: toCents('5.00') },
    );
    expect(out.basePrice).toBe('5.00');
  });

  it('preserves non-price fields', () => {
    const out = applyVendorRules(baseRow, { categoryMarkupPct: { accessories: 5 } });
    expect(out.sku).toBe(baseRow.sku);
    expect(out.name).toBe(baseRow.name);
    expect(out.stockQuantity).toBe(baseRow.stockQuantity);
  });
});
