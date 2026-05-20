import { describe, expect, it } from 'vitest';
import { fromCents, maxCents, toCents } from './money.js';

describe('money', () => {
  describe('toCents', () => {
    it('parses simple decimal strings', () => {
      expect(toCents('10.00')).toBe(1000n);
      expect(toCents('0.50')).toBe(50n);
      expect(toCents('123.45')).toBe(12345n);
    });
    it('parses integer strings', () => {
      expect(toCents('7')).toBe(700n);
    });
    it('handles single-digit fractions', () => {
      expect(toCents('1.5')).toBe(150n);
    });
    it('handles negatives', () => {
      expect(toCents('-12.34')).toBe(-1234n);
    });
    it('parses numbers', () => {
      expect(toCents(1.5)).toBe(150n);
      expect(toCents(0)).toBe(0n);
    });
    it('rejects garbage', () => {
      expect(() => toCents('abc')).toThrow();
      expect(() => toCents('1.2.3')).toThrow();
      expect(() => toCents(Number.NaN)).toThrow();
    });
  });

  describe('fromCents', () => {
    it('formats with two decimals', () => {
      expect(fromCents(1000n)).toBe('10.00');
      expect(fromCents(50n)).toBe('0.50');
      expect(fromCents(0n)).toBe('0.00');
      expect(fromCents(99n)).toBe('0.99');
    });
    it('handles negatives', () => {
      expect(fromCents(-1234n)).toBe('-12.34');
    });
  });

  it('roundtrips', () => {
    for (const v of ['0.00', '0.01', '1.00', '99.99', '12345.67']) {
      expect(fromCents(toCents(v))).toBe(v);
    }
  });

  it('max picks larger', () => {
    expect(maxCents(5n, 7n)).toBe(7n);
    expect(maxCents(7n, 5n)).toBe(7n);
    expect(maxCents(-10n, 0n)).toBe(0n);
  });
});
