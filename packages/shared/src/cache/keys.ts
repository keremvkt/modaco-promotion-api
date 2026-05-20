// Versioned cache keys. Promotion changes bump category-/product-version
// counters in Redis; new reads compose a fresh key that misses prior entries,
// which then expire naturally via TTL. This avoids 50k DEL on flash sales.

export function categoryVersionKey(categoryId: number): string {
  return `cat:${categoryId}:ver`;
}

export function productVersionKey(productId: number): string {
  return `prod:${productId}:ver`;
}

export function productDetailKey(opts: {
  productId: number;
  productVersion: number | string;
  categoryVersion: number | string;
}): string {
  return `prod:${opts.productId}:p${opts.productVersion}:c${opts.categoryVersion}`;
}

export function activeCategoryPromotionKey(categoryId: number): string {
  return `cat:${categoryId}:active-promo`;
}

export function singleflightLockKey(productId: number): string {
  return `prod:${productId}:lock`;
}
