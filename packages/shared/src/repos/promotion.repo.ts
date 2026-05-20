import { and, eq, gte, inArray, lte, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { promotions, products } from '../db/schema.js';
import type { Promotion, PromotionInsert } from '../db/schema.js';

export class PromotionRepo {
  constructor(private readonly db: Db) {}

  async findById(id: number): Promise<Promotion | null> {
    const rows = await this.db.select().from(promotions).where(eq(promotions.id, id)).limit(1);
    return rows[0] ?? null;
  }

  async insert(row: PromotionInsert): Promise<Promotion> {
    const inserted = await this.db.insert(promotions).values(row).returning();
    const first = inserted[0];
    if (!first) throw new Error('promotion insert returned no rows');
    return first;
  }

  async cancel(id: number): Promise<Promotion | null> {
    const updated = await this.db
      .update(promotions)
      .set({ status: 'cancelled' })
      .where(and(eq(promotions.id, id), eq(promotions.status, 'active')))
      .returning();
    return updated[0] ?? null;
  }

  // Active product-scope promotion for one product (latest by id wins if
  // multiple are active — schema permits, but business rule discourages).
  async activeForProduct(productId: number, now: Date): Promise<Promotion | null> {
    const rows = await this.db
      .select()
      .from(promotions)
      .where(
        and(
          eq(promotions.productId, productId),
          eq(promotions.scope, 'product'),
          eq(promotions.status, 'active'),
          lte(promotions.startsAt, now),
          gte(promotions.endsAt, now),
        ),
      )
      .orderBy(sql`${promotions.createdAt} DESC`)
      .limit(1);
    return rows[0] ?? null;
  }

  async activeForCategory(categoryId: number, now: Date): Promise<Promotion | null> {
    const rows = await this.db
      .select()
      .from(promotions)
      .where(
        and(
          eq(promotions.categoryId, categoryId),
          eq(promotions.scope, 'category'),
          eq(promotions.status, 'active'),
          lte(promotions.startsAt, now),
          gte(promotions.endsAt, now),
        ),
      )
      .orderBy(sql`${promotions.createdAt} DESC`)
      .limit(1);
    return rows[0] ?? null;
  }

  // Batch variants for the listing safety net. A single round-trip resolves
  // all categories or all products on a page, avoiding N+1 per row.
  async activeForCategories(
    categoryIds: number[],
    now: Date,
  ): Promise<Map<number, Promotion>> {
    if (categoryIds.length === 0) return new Map();
    const rows = await this.db
      .select()
      .from(promotions)
      .where(
        and(
          inArray(promotions.categoryId, categoryIds),
          eq(promotions.scope, 'category'),
          eq(promotions.status, 'active'),
          lte(promotions.startsAt, now),
          gte(promotions.endsAt, now),
        ),
      )
      .orderBy(sql`${promotions.createdAt} DESC`);
    const out = new Map<number, Promotion>();
    for (const row of rows) {
      if (row.categoryId !== null && !out.has(row.categoryId)) {
        out.set(row.categoryId, row);
      }
    }
    return out;
  }

  async activeForProducts(
    productIds: number[],
    now: Date,
  ): Promise<Map<number, Promotion>> {
    if (productIds.length === 0) return new Map();
    const rows = await this.db
      .select()
      .from(promotions)
      .where(
        and(
          inArray(promotions.productId, productIds),
          eq(promotions.scope, 'product'),
          eq(promotions.status, 'active'),
          lte(promotions.startsAt, now),
          gte(promotions.endsAt, now),
        ),
      )
      .orderBy(sql`${promotions.createdAt} DESC`);
    const out = new Map<number, Promotion>();
    for (const row of rows) {
      if (row.productId !== null && !out.has(row.productId)) {
        out.set(row.productId, row);
      }
    }
    return out;
  }

  async findOverlappingCategory(args: {
    categoryId: number;
    startsAt: Date;
    endsAt: Date;
  }): Promise<Promotion | null> {
    const rows = await this.db
      .select()
      .from(promotions)
      .where(
        and(
          eq(promotions.categoryId, args.categoryId),
          eq(promotions.scope, 'category'),
          eq(promotions.status, 'active'),
          // overlap: existing.starts < new.ends AND existing.ends > new.starts
          sql`${promotions.startsAt} < ${args.endsAt}`,
          sql`${promotions.endsAt} > ${args.startsAt}`,
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  async findOverlappingProduct(args: {
    productId: number;
    startsAt: Date;
    endsAt: Date;
  }): Promise<Promotion | null> {
    const rows = await this.db
      .select()
      .from(promotions)
      .where(
        and(
          eq(promotions.productId, args.productId),
          eq(promotions.scope, 'product'),
          eq(promotions.status, 'active'),
          sql`${promotions.startsAt} < ${args.endsAt}`,
          sql`${promotions.endsAt} > ${args.startsAt}`,
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }
}
