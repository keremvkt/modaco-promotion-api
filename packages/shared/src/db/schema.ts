import {
  bigint,
  bigserial,
  check,
  index,
  integer,
  numeric,
  pgEnum,
  pgTable,
  smallint,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const promotionScope = pgEnum('promotion_scope', ['product', 'category']);
export const promotionDisc = pgEnum('promotion_disc', ['percentage', 'fixed']);
export const promotionStatus = pgEnum('promotion_status', ['active', 'cancelled']);

export const categories = pgTable(
  'categories',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    slugIdx: uniqueIndex('idx_categories_slug').on(t.slug),
  }),
);

export const products = pgTable(
  'products',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    sku: text('sku').notNull(),
    name: text('name').notNull(),
    categoryId: bigint('category_id', { mode: 'number' })
      .notNull()
      .references(() => categories.id),
    basePrice: numeric('base_price', { precision: 12, scale: 2 }).notNull(),
    stockQuantity: integer('stock_quantity').notNull().default(0),
    effectivePrice: numeric('effective_price', { precision: 12, scale: 2 }).notNull(),
    activePromotionId: bigint('active_promotion_id', { mode: 'number' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    skuIdx: uniqueIndex('idx_products_sku').on(t.sku),
    categoryEffPriceIdx: index('idx_products_category_eff_price_id').on(
      t.categoryId,
      t.effectivePrice,
      t.id,
    ),
    basePriceCheck: check('products_base_price_nonneg', sql`${t.basePrice} >= 0`),
    stockCheck: check('products_stock_nonneg', sql`${t.stockQuantity} >= 0`),
  }),
);

export const promotions = pgTable(
  'promotions',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    name: text('name').notNull(),
    scope: promotionScope('scope').notNull(),
    discountType: promotionDisc('discount_type').notNull(),
    discountValue: numeric('discount_value', { precision: 12, scale: 2 }).notNull(),
    productId: bigint('product_id', { mode: 'number' }).references(() => products.id),
    categoryId: bigint('category_id', { mode: 'number' }).references(() => categories.id),
    startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
    endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
    status: promotionStatus('status').notNull().default('active'),
    priority: smallint('priority').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    windowCheck: check('promotions_window', sql`${t.endsAt} > ${t.startsAt}`),
    valueCheck: check('promotions_value_positive', sql`${t.discountValue} > 0`),
    scopeCheck: check(
      'promotions_scope_exclusive',
      sql`(${t.scope} = 'product' AND ${t.productId} IS NOT NULL AND ${t.categoryId} IS NULL)
          OR (${t.scope} = 'category' AND ${t.categoryId} IS NOT NULL AND ${t.productId} IS NULL)`,
    ),
    priorityCheck: check(
      'promotions_priority_matches_scope',
      sql`(${t.scope} = 'product' AND ${t.priority} = 2)
          OR (${t.scope} = 'category' AND ${t.priority} = 1)`,
    ),
    activeWindowIdx: index('idx_promotions_active_window')
      .on(t.status, t.startsAt, t.endsAt)
      .where(sql`${t.status} = 'active'`),
    categoryActiveIdx: index('idx_promotions_category_active')
      .on(t.categoryId, t.startsAt, t.endsAt)
      .where(sql`${t.status} = 'active' AND ${t.scope} = 'category'`),
    productActiveIdx: index('idx_promotions_product_active')
      .on(t.productId, t.startsAt, t.endsAt)
      .where(sql`${t.status} = 'active' AND ${t.scope} = 'product'`),
  }),
);

export const ingestionChunks = pgTable(
  'ingestion_chunks',
  {
    fileId: text('file_id').notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    rowsInserted: integer('rows_inserted').notNull().default(0),
    processedAt: timestamp('processed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => ({
    pk: uniqueIndex('ingestion_chunks_pk').on(t.fileId, t.chunkIndex),
  }),
);

export type Category = typeof categories.$inferSelect;
export type Product = typeof products.$inferSelect;
export type ProductInsert = typeof products.$inferInsert;
export type Promotion = typeof promotions.$inferSelect;
export type PromotionInsert = typeof promotions.$inferInsert;
