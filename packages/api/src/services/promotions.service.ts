import { eq, sql } from 'drizzle-orm';
import type { Db } from '@modaco/shared/db';
import { categories, products } from '@modaco/shared/db';
import {
  ProductRepo,
  PromotionRepo,
} from '@modaco/shared/repos';
import {
  computeEffectivePrice,
  resolveActivePromotion,
  PROMOTION_PRIORITY,
} from '@modaco/shared/pricing';
import {
  bumpCategoryVersion,
  bumpProductVersion,
} from '@modaco/shared/cache';
import { getLogger } from '@modaco/shared/logger';
import type { Redis } from 'ioredis';
import { HttpError } from '../middleware/error-handler.js';
import type { CreatePromotionBody } from '../validation/schemas.js';

const INLINE_CATEGORY_THRESHOLD = 1000;
const CATEGORY_CHUNK_SIZE = 5000;

export class PromotionsService {
  private readonly products: ProductRepo;
  private readonly promotions: PromotionRepo;
  private readonly log = getLogger().child({ module: 'promotions.service' });

  constructor(
    private readonly db: Db,
    private readonly redis: Redis,
  ) {
    this.products = new ProductRepo(db);
    this.promotions = new PromotionRepo(db);
  }

  async create(body: CreatePromotionBody): Promise<{
    id: number;
    affectedProducts: number;
    asyncApplyInFlight: boolean;
  }> {
    const startsAt = new Date(body.startsAt);
    const endsAt = new Date(body.endsAt);

    if (body.scope === 'product') {
      const product = await this.products.findById(body.productId!);
      if (!product) {
        throw new HttpError(400, 'invalid_product', `product ${body.productId} not found`);
      }
      const overlap = await this.promotions.findOverlappingProduct({
        productId: body.productId!,
        startsAt,
        endsAt,
      });
      if (overlap) {
        throw new HttpError(409, 'promotion_conflict', 'overlapping product promotion exists', {
          existingPromotionId: overlap.id,
        });
      }
    } else {
      const cat = await this.db
        .select()
        .from(categories)
        .where(eq(categories.id, body.categoryId!))
        .limit(1);
      if (cat.length === 0) {
        throw new HttpError(400, 'invalid_category', `category ${body.categoryId} not found`);
      }
      const overlap = await this.promotions.findOverlappingCategory({
        categoryId: body.categoryId!,
        startsAt,
        endsAt,
      });
      if (overlap) {
        throw new HttpError(409, 'promotion_conflict', 'overlapping category promotion exists', {
          existingPromotionId: overlap.id,
        });
      }
    }

    const promo = await this.promotions.insert({
      name: body.name,
      scope: body.scope,
      discountType: body.discountType,
      discountValue: body.discountValue,
      productId: body.scope === 'product' ? body.productId! : null,
      categoryId: body.scope === 'category' ? body.categoryId! : null,
      startsAt,
      endsAt,
      priority: PROMOTION_PRIORITY[body.scope],
    });

    const now = new Date();
    const isActiveNow = startsAt.getTime() <= now.getTime() && now.getTime() < endsAt.getTime();

    if (body.scope === 'product') {
      const product = await this.products.findById(body.productId!);
      if (!product) throw new HttpError(404, 'product_not_found', 'product disappeared');

      // Bump versions unconditionally so stale caches recompute against the
      // new schedule on next read; the read-time safety net consults
      // activeForProduct / activeForCategory which both honor startsAt/endsAt.
      await Promise.all([
        bumpProductVersion(this.redis, product.id),
        bumpCategoryVersion(this.redis, product.categoryId),
      ]);

      // Only mutate the denormalized effective_price if the promotion is
      // currently within its window. Future-dated promotions are stored but
      // NOT rolled out; the safety net will surface them on read once active.
      if (!isActiveNow) {
        return { id: promo.id, affectedProducts: 0, asyncApplyInFlight: false };
      }

      const { effectivePrice } = computeEffectivePrice(product.basePrice, promo);
      await this.products.applyProductPromotion({
        productId: product.id,
        promotionId: promo.id,
        effectivePrice,
      });
      return { id: promo.id, affectedProducts: 1, asyncApplyInFlight: false };
    }

    // Category scope: bump version BEFORE running the batched UPDATE so that
    // any read landing during the rollout already misses old cache and is
    // served the recomputed price via the read-time safety net.
    await bumpCategoryVersion(this.redis, body.categoryId!);

    // Future-dated category promotions are persisted but the rollout is
    // deferred. They will become visible on read via the safety net once
    // their startsAt timestamp is reached. Without an in-process scheduler
    // we lean on the per-request resolver instead of pre-applying.
    if (!isActiveNow) {
      return { id: promo.id, affectedProducts: 0, asyncApplyInFlight: false };
    }

    // Decide inline vs background based on category size. Small category =>
    // inline keeps the API call observably consistent. Large => fire-and-forget.
    const sizeRow = await this.db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(products)
      .where(eq(products.categoryId, body.categoryId!));
    const total = Number(sizeRow[0]?.count ?? 0);

    if (total <= INLINE_CATEGORY_THRESHOLD) {
      const touched = await this.products.applyCategoryPromotion({
        categoryId: body.categoryId!,
        promotionId: promo.id,
        discountType: body.discountType,
        discountValue: body.discountValue,
        chunkSize: CATEGORY_CHUNK_SIZE,
      });
      return { id: promo.id, affectedProducts: touched, asyncApplyInFlight: false };
    }

    // Background path. Use setImmediate so the HTTP response can flush first.
    setImmediate(() => {
      void this.products
        .applyCategoryPromotion({
          categoryId: body.categoryId!,
          promotionId: promo.id,
          discountType: body.discountType,
          discountValue: body.discountValue,
          chunkSize: CATEGORY_CHUNK_SIZE,
        })
        .then((touched) =>
          this.log.info({ promoId: promo.id, touched }, 'category promotion applied'),
        )
        .catch((err) =>
          this.log.error({ err, promoId: promo.id }, 'category promotion apply failed'),
        );
    });

    return { id: promo.id, affectedProducts: 0, asyncApplyInFlight: true };
  }

  async cancel(id: number): Promise<{ id: number; reverted: number }> {
    const promo = await this.promotions.findById(id);
    if (!promo) throw new HttpError(404, 'promotion_not_found', `promotion ${id} not found`);
    if (promo.status !== 'active') {
      throw new HttpError(409, 'promotion_not_active', 'promotion is not active');
    }

    const cancelled = await this.promotions.cancel(id);
    if (!cancelled) {
      throw new HttpError(409, 'promotion_not_active', 'promotion could not be cancelled');
    }

    if (promo.scope === 'product' && promo.productId) {
      const reverted = await this.products.revertProductPromotion({ promotionId: promo.id });
      const product = await this.products.findById(promo.productId);
      await Promise.all([
        bumpProductVersion(this.redis, promo.productId),
        product ? bumpCategoryVersion(this.redis, product.categoryId) : Promise.resolve(0),
      ]);
      return { id: promo.id, reverted };
    }

    // category cancel
    const reverted = await this.products.revertCategoryPromotion({
      promotionId: promo.id,
      chunkSize: CATEGORY_CHUNK_SIZE,
    });
    if (promo.categoryId) await bumpCategoryVersion(this.redis, promo.categoryId);
    return { id: promo.id, reverted };
  }
}

