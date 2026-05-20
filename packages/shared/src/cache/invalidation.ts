import type { Redis } from 'ioredis';
import { categoryVersionKey, productVersionKey, activeCategoryPromotionKey } from './keys.js';

// Bump per-product version: next reads compose a new key, old entry expires
// via TTL. O(1) regardless of how many cache entries exist.
export async function bumpProductVersion(redis: Redis, productId: number): Promise<number> {
  return redis.incr(productVersionKey(productId));
}

export async function bumpCategoryVersion(redis: Redis, categoryId: number): Promise<number> {
  // Pipeline: bump version AND drop the active-category-promo memo so the
  // next ingest/insert resolves a fresh value.
  const pipeline = redis.multi();
  pipeline.incr(categoryVersionKey(categoryId));
  pipeline.del(activeCategoryPromotionKey(categoryId));
  const results = await pipeline.exec();
  if (!results || results.length === 0) {
    throw new Error('bumpCategoryVersion: empty pipeline result');
  }
  const first = results[0];
  if (!first) throw new Error('bumpCategoryVersion: missing INCR result');
  const [err, value] = first;
  if (err) throw err;
  return Number(value);
}

export async function readVersions(
  redis: Redis,
  productId: number,
  categoryId: number,
): Promise<{ productVersion: number; categoryVersion: number }> {
  const [pv, cv] = await redis.mget(productVersionKey(productId), categoryVersionKey(categoryId));
  return {
    productVersion: pv ? Number(pv) : 0,
    categoryVersion: cv ? Number(cv) : 0,
  };
}
