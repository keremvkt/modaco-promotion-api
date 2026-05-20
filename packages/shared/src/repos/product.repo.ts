import { and, asc, desc, eq, gt, lt, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { categories, products, promotions } from '../db/schema.js';
import type { Product } from '../db/schema.js';

export interface ListCursor {
  effectivePrice: string;
  id: number;
}

export interface ListProductsArgs {
  categorySlug?: string;
  limit: number;
  cursor?: ListCursor;
  direction: 'asc' | 'desc';
}

export interface ProductListItem {
  id: number;
  sku: string;
  name: string;
  categoryId: number;
  categorySlug: string;
  basePrice: string;
  effectivePrice: string;
  activePromotionId: number | null;
  stockQuantity: number;
}

export class ProductRepo {
  constructor(private readonly db: Db) {}

  async findById(id: number): Promise<Product | null> {
    const rows = await this.db.select().from(products).where(eq(products.id, id)).limit(1);
    return rows[0] ?? null;
  }

  async findBySku(sku: string): Promise<Product | null> {
    const rows = await this.db.select().from(products).where(eq(products.sku, sku)).limit(1);
    return rows[0] ?? null;
  }

  async list(args: ListProductsArgs): Promise<ProductListItem[]> {
    const orderExpr = args.direction === 'asc'
      ? [asc(products.effectivePrice), asc(products.id)]
      : [desc(products.effectivePrice), desc(products.id)];

    const conditions = [] as ReturnType<typeof eq>[];
    if (args.categorySlug) {
      conditions.push(eq(categories.slug, args.categorySlug));
    }
    if (args.cursor) {
      // keyset: (effective_price, id) > (cursor.price, cursor.id)
      const ep = sql.raw(args.direction === 'asc' ? '>' : '<');
      conditions.push(
        sql`(${products.effectivePrice}, ${products.id}) ${ep} (${args.cursor.effectivePrice}::numeric, ${args.cursor.id})` as never,
      );
    }

    const where = conditions.length ? and(...conditions) : undefined;

    const rows = await this.db
      .select({
        id: products.id,
        sku: products.sku,
        name: products.name,
        categoryId: products.categoryId,
        categorySlug: categories.slug,
        basePrice: products.basePrice,
        effectivePrice: products.effectivePrice,
        activePromotionId: products.activePromotionId,
        stockQuantity: products.stockQuantity,
      })
      .from(products)
      .innerJoin(categories, eq(products.categoryId, categories.id))
      .where(where)
      .orderBy(...orderExpr)
      .limit(args.limit);

    return rows;
  }

  // Apply (or re-apply) a category promotion to all products in that category
  // that do NOT already have a product-scoped active promotion. Used both by
  // the API flash-sale path and by ingestion when a new row enters the
  // category mid-promotion.
  async applyCategoryPromotion(args: {
    categoryId: number;
    promotionId: number;
    discountType: 'percentage' | 'fixed';
    discountValue: string;
    chunkSize: number;
  }): Promise<number> {
    // Postgres-side compute keeps the 50k-row update single-pass per chunk.
    // We chunk by id range to keep each transaction short (lock fewer rows).
    const minMaxRow = await this.db
      .select({
        min: sql<number>`MIN(${products.id})`,
        max: sql<number>`MAX(${products.id})`,
      })
      .from(products)
      .where(
        and(
          eq(products.categoryId, args.categoryId),
          sql`${products.activePromotionId} IS NULL`,
        ),
      );

    const minMax = minMaxRow[0];
    if (!minMax?.min || !minMax.max) return 0;

    const discountExpr =
      args.discountType === 'percentage'
        ? sql`ROUND(${products.basePrice} * (1 - ${args.discountValue}::numeric / 100), 2)`
        : sql`GREATEST(${products.basePrice} - ${args.discountValue}::numeric, 0)`;

    let touched = 0;
    let lo = minMax.min;
    while (lo <= minMax.max) {
      const hi = lo + args.chunkSize - 1;
      const result = await this.db
        .update(products)
        .set({
          effectivePrice: discountExpr as never,
          activePromotionId: args.promotionId,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(products.categoryId, args.categoryId),
            sql`${products.activePromotionId} IS NULL`,
            sql`${products.id} BETWEEN ${lo} AND ${hi}`,
          ),
        );
      touched += result.rowCount ?? 0;
      lo = hi + 1;
    }
    return touched;
  }

  // Reverse a category promotion: set effective_price back to base for all
  // products currently bound to it.
  async revertCategoryPromotion(args: {
    promotionId: number;
    chunkSize: number;
  }): Promise<number> {
    const minMaxRow = await this.db
      .select({
        min: sql<number>`MIN(${products.id})`,
        max: sql<number>`MAX(${products.id})`,
      })
      .from(products)
      .where(eq(products.activePromotionId, args.promotionId));

    const minMax = minMaxRow[0];
    if (!minMax?.min || !minMax.max) return 0;

    let touched = 0;
    let lo = minMax.min;
    while (lo <= minMax.max) {
      const hi = lo + args.chunkSize - 1;
      const result = await this.db
        .update(products)
        .set({
          effectivePrice: sql`${products.basePrice}` as never,
          activePromotionId: null,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(products.activePromotionId, args.promotionId),
            sql`${products.id} BETWEEN ${lo} AND ${hi}`,
          ),
        );
      touched += result.rowCount ?? 0;
      lo = hi + 1;
    }
    return touched;
  }

  async applyProductPromotion(args: {
    productId: number;
    promotionId: number;
    effectivePrice: string;
  }): Promise<boolean> {
    const result = await this.db
      .update(products)
      .set({
        effectivePrice: args.effectivePrice,
        activePromotionId: args.promotionId,
        updatedAt: new Date(),
      })
      .where(eq(products.id, args.productId));
    return (result.rowCount ?? 0) > 0;
  }

  async revertProductPromotion(args: { promotionId: number }): Promise<number> {
    const result = await this.db
      .update(products)
      .set({
        effectivePrice: sql`${products.basePrice}` as never,
        activePromotionId: null,
        updatedAt: new Date(),
      })
      .where(eq(products.activePromotionId, args.promotionId));
    return result.rowCount ?? 0;
  }
}
