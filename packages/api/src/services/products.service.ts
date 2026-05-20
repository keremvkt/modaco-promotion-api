import { sql } from 'drizzle-orm';
import { eq } from 'drizzle-orm';
import type { Db } from '@modaco/shared/db';
import { categories, products } from '@modaco/shared/db';
import { ProductRepo, PromotionRepo, type ListCursor } from '@modaco/shared/repos';
import {
  computeEffectivePrice,
  resolveActivePromotion,
} from '@modaco/shared/pricing';
import {
  categoryVersionKey,
  productVersionKey,
  singleflight,
  singleflightLockKey,
  tryAcquireLock,
  releaseLock,
} from '@modaco/shared/cache';
import type { Redis } from 'ioredis';
import { env } from '@modaco/shared/env';
import { HttpError } from '../middleware/error-handler.js';
import type { CreateProductBody } from '../validation/schemas.js';

export interface ProductDetailResponse {
  id: number;
  sku: string;
  name: string;
  basePrice: string;
  effectivePrice: string;
  stockQuantity: number;
  category: { id: number; slug: string; name: string };
  activePromotion: {
    id: number;
    name: string;
    scope: 'product' | 'category';
    discountType: 'percentage' | 'fixed';
    discountValue: string;
    endsAt: string;
  } | null;
}

// Inline cache envelope: detail + the version counters that were current when
// it was last written. On read we compare the embedded versions against the
// live counters; if they match, the cached payload is fresh. This shape
// avoids a DB lookup on the hot path because we no longer need the product's
// categoryId before checking the cache.
interface CachedDetail {
  detail: ProductDetailResponse;
  meta: {
    pv: number;
    cv: number;
    categoryId: number;
  };
}

function productCacheKey(productId: number): string {
  return `prod:${productId}:detail`;
}

export class ProductsService {
  private readonly products: ProductRepo;
  private readonly promotions: PromotionRepo;

  constructor(
    private readonly db: Db,
    private readonly redis: Redis,
  ) {
    this.products = new ProductRepo(db);
    this.promotions = new PromotionRepo(db);
  }

  async list(args: {
    categorySlug?: string;
    cursor?: string;
    limit: number;
    sort: 'effective_price' | '-effective_price';
  }) {
    const direction = args.sort.startsWith('-') ? 'desc' : 'asc';
    const cursor = args.cursor ? decodeCursor(args.cursor) : undefined;
    const items = await this.products.list({
      categorySlug: args.categorySlug,
      limit: args.limit,
      cursor,
      direction,
    });

    if (items.length === 0) {
      return { items: [], nextCursor: null };
    }

    // Read-time safety net for the listing endpoint: while a category
    // promotion rollout is in flight (or a future-dated promotion hasn't yet
    // been pre-applied), the denormalized `effective_price` on a row can lag
    // the resolved active promotion. We batch-fetch active promos for the
    // page and recompute each row before responding. Two queries total (one
    // for product-scope, one for category-scope) regardless of page size.
    const now = new Date();
    const productIds = items.map((p) => p.id);
    const categoryIds = Array.from(new Set(items.map((p) => p.categoryId)));
    const [productPromos, categoryPromos] = await Promise.all([
      this.promotions.activeForProducts(productIds, now),
      this.promotions.activeForCategories(categoryIds, now),
    ]);

    const corrected = items.map((p) => {
      const resolved = resolveActivePromotion(
        productPromos.get(p.id) ?? null,
        categoryPromos.get(p.categoryId) ?? null,
      );
      const { effectivePrice, activePromotionId } = computeEffectivePrice(
        p.basePrice,
        resolved,
      );
      return {
        id: p.id,
        sku: p.sku,
        name: p.name,
        category: { id: p.categoryId, slug: p.categorySlug },
        basePrice: p.basePrice,
        effectivePrice,
        stockQuantity: p.stockQuantity,
        activePromotionId,
      };
    });

    // Recompute may have changed effective_price for some rows; re-sort the
    // page so the response respects the requested ordering even when the
    // DB-side denormalized sort was momentarily stale.
    corrected.sort((a, b) => {
      const ap = Number.parseFloat(a.effectivePrice);
      const bp = Number.parseFloat(b.effectivePrice);
      if (ap !== bp) return direction === 'asc' ? ap - bp : bp - ap;
      return direction === 'asc' ? a.id - b.id : b.id - a.id;
    });

    const last = corrected[corrected.length - 1];
    const nextCursor =
      corrected.length === args.limit && last
        ? encodeCursor({ effectivePrice: last.effectivePrice, id: last.id })
        : null;
    return { items: corrected, nextCursor };
  }

  // Hot path. Cache-aside without a DB precheck: we read the cached envelope
  // first (1 Redis GET), then validate its embedded versions against the live
  // counters (1 MGET). If both match, we return immediately — zero DB ops on
  // a warm cache. On miss/stale we recompute via DB and re-cache with the
  // current version stamps.
  async getById(id: number): Promise<ProductDetailResponse> {
    const cacheKey = productCacheKey(id);
    const cached = await this.redis.get(cacheKey);
    if (cached) {
      try {
        const envelope = JSON.parse(cached) as CachedDetail;
        const versionsRaw = await this.redis.mget(
          productVersionKey(id),
          categoryVersionKey(envelope.meta.categoryId),
        );
        const currentPv = Number(versionsRaw[0] ?? 0);
        const currentCv = Number(versionsRaw[1] ?? 0);
        if (envelope.meta.pv === currentPv && envelope.meta.cv === currentCv) {
          return envelope.detail;
        }
      } catch {
        // malformed cache entry; fall through to recompute
      }
    }

    return singleflight(cacheKey, async () => {
      // Re-check after acquiring the in-process latch: another caller in the
      // same process may have just populated the entry.
      const peek = await this.redis.get(cacheKey);
      if (peek) {
        try {
          const envelope = JSON.parse(peek) as CachedDetail;
          const versionsRaw = await this.redis.mget(
            productVersionKey(id),
            categoryVersionKey(envelope.meta.categoryId),
          );
          if (
            envelope.meta.pv === Number(versionsRaw[0] ?? 0) &&
            envelope.meta.cv === Number(versionsRaw[1] ?? 0)
          ) {
            return envelope.detail;
          }
        } catch {
          // ignore and recompute
        }
      }

      const lockKey = singleflightLockKey(id);
      const acquired = await tryAcquireLock(this.redis, lockKey, 5);
      if (!acquired) {
        await delay(50);
        const winnerWrote = await this.redis.get(cacheKey);
        if (winnerWrote) {
          try {
            const envelope = JSON.parse(winnerWrote) as CachedDetail;
            return envelope.detail;
          } catch {
            // fall through and recompute
          }
        }
      }

      try {
        const detail = await this.buildDetail(id);
        const versionsRaw = await this.redis.mget(
          productVersionKey(id),
          categoryVersionKey(detail.category.id),
        );
        const envelope: CachedDetail = {
          detail,
          meta: {
            pv: Number(versionsRaw[0] ?? 0),
            cv: Number(versionsRaw[1] ?? 0),
            categoryId: detail.category.id,
          },
        };
        const ttl = computeTtl(detail.activePromotion?.endsAt);
        await this.redis.set(cacheKey, JSON.stringify(envelope), 'EX', ttl);
        return detail;
      } finally {
        if (acquired) await releaseLock(this.redis, lockKey);
      }
    });
  }

  async create(body: CreateProductBody): Promise<ProductDetailResponse> {
    const cat = await this.db
      .select()
      .from(categories)
      .where(eq(categories.id, body.categoryId))
      .limit(1);
    if (cat.length === 0) {
      throw new HttpError(400, 'invalid_category', `category ${body.categoryId} not found`);
    }

    const now = new Date();
    const categoryPromo = await this.promotions.activeForCategory(body.categoryId, now);
    const active = resolveActivePromotion(null, categoryPromo);
    const { effectivePrice, activePromotionId } = computeEffectivePrice(
      body.basePrice,
      active,
    );

    const inserted = await this.db
      .insert(products)
      .values({
        sku: body.sku,
        name: body.name,
        categoryId: body.categoryId,
        basePrice: body.basePrice,
        stockQuantity: body.stockQuantity,
        effectivePrice,
        activePromotionId,
      })
      .returning();

    const row = inserted[0];
    if (!row) throw new HttpError(500, 'insert_failed', 'product insert returned no row');
    return this.buildDetail(row.id);
  }

  // Read-time recompute safety net: even if the background category-promotion
  // batched UPDATE hasn't reached this row yet, surface the correct discounted
  // price by recomputing on the fly when an active category promotion exists.
  async buildDetail(productId: number): Promise<ProductDetailResponse> {
    const row = await this.db
      .select({
        p: products,
        c: { id: categories.id, slug: categories.slug, name: categories.name },
      })
      .from(products)
      .innerJoin(categories, eq(products.categoryId, categories.id))
      .where(eq(products.id, productId))
      .limit(1);
    const first = row[0];
    if (!first) throw new HttpError(404, 'product_not_found', `product ${productId} not found`);

    const now = new Date();
    const productPromo = await this.promotions.activeForProduct(first.p.id, now);
    const categoryPromo = await this.promotions.activeForCategory(first.p.categoryId, now);
    const active = resolveActivePromotion(productPromo, categoryPromo);

    let effectivePrice = first.p.effectivePrice;
    let activePromotionId = first.p.activePromotionId;

    if (active && active.id !== first.p.activePromotionId) {
      const recomputed = computeEffectivePrice(first.p.basePrice, active);
      effectivePrice = recomputed.effectivePrice;
      activePromotionId = recomputed.activePromotionId;
    } else if (!active && first.p.activePromotionId !== null) {
      // promotion expired but row not yet rolled back
      effectivePrice = first.p.basePrice;
      activePromotionId = null;
    }

    return {
      id: first.p.id,
      sku: first.p.sku,
      name: first.p.name,
      basePrice: first.p.basePrice,
      effectivePrice,
      stockQuantity: first.p.stockQuantity,
      category: first.c,
      activePromotion: active
        ? {
            id: active.id,
            name: active.name,
            scope: active.scope,
            discountType: active.discountType,
            discountValue: active.discountValue,
            endsAt: active.endsAt.toISOString(),
          }
        : null,
    };
  }
}

function encodeCursor(c: ListCursor): string {
  return Buffer.from(JSON.stringify(c), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): ListCursor {
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    const parsed = JSON.parse(decoded);
    if (
      typeof parsed?.id === 'number' &&
      typeof parsed?.effectivePrice === 'string' &&
      /^-?\d+(\.\d{1,2})?$/.test(parsed.effectivePrice)
    ) {
      return parsed;
    }
  } catch {
    /* fallthrough */
  }
  throw new HttpError(400, 'invalid_cursor', 'cursor is malformed');
}

function computeTtl(endsAtIso?: string): number {
  const maxTtl = env.CACHE_TTL_SECONDS;
  if (!endsAtIso) return maxTtl;
  const remaining = Math.floor((new Date(endsAtIso).getTime() - Date.now()) / 1000);
  if (remaining <= 0) return Math.min(maxTtl, 60);
  return Math.min(maxTtl, Math.max(remaining, 60));
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
