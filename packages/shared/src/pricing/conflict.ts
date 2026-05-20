import type { Promotion } from '../db/schema.js';

// Conflict rule: product-scope promotions ALWAYS beat category-scope. This
// function expects the caller to pass at most one active promotion per scope
// (the repository selectors enforce that via `ORDER BY created_at DESC LIMIT
// 1`), so the resolver itself is just a priority pick.
export function resolveActivePromotion(
  productPromo: Promotion | null | undefined,
  categoryPromo: Promotion | null | undefined,
): Promotion | null {
  if (productPromo && productPromo.status === 'active') return productPromo;
  if (categoryPromo && categoryPromo.status === 'active') return categoryPromo;
  return null;
}

export function isWithinWindow(p: Pick<Promotion, 'startsAt' | 'endsAt'>, now: Date): boolean {
  return p.startsAt.getTime() <= now.getTime() && now.getTime() < p.endsAt.getTime();
}
