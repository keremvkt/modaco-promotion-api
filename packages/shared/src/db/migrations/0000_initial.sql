CREATE TYPE "promotion_scope" AS ENUM ('product', 'category');
--> statement-breakpoint
CREATE TYPE "promotion_disc" AS ENUM ('percentage', 'fixed');
--> statement-breakpoint
CREATE TYPE "promotion_status" AS ENUM ('active', 'cancelled');
--> statement-breakpoint
CREATE TABLE "categories" (
  "id" BIGSERIAL PRIMARY KEY,
  "slug" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX "idx_categories_slug" ON "categories" ("slug");
--> statement-breakpoint
CREATE TABLE "products" (
  "id" BIGSERIAL PRIMARY KEY,
  "sku" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "category_id" BIGINT NOT NULL REFERENCES "categories"("id"),
  "base_price" NUMERIC(12,2) NOT NULL,
  "stock_quantity" INTEGER NOT NULL DEFAULT 0,
  "effective_price" NUMERIC(12,2) NOT NULL,
  "active_promotion_id" BIGINT,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "products_base_price_nonneg" CHECK ("base_price" >= 0),
  CONSTRAINT "products_stock_nonneg" CHECK ("stock_quantity" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "idx_products_sku" ON "products" ("sku");
--> statement-breakpoint
CREATE INDEX "idx_products_category_eff_price_id" ON "products" ("category_id", "effective_price", "id");
--> statement-breakpoint
CREATE TABLE "promotions" (
  "id" BIGSERIAL PRIMARY KEY,
  "name" TEXT NOT NULL,
  "scope" "promotion_scope" NOT NULL,
  "discount_type" "promotion_disc" NOT NULL,
  "discount_value" NUMERIC(12,2) NOT NULL,
  "product_id" BIGINT REFERENCES "products"("id"),
  "category_id" BIGINT REFERENCES "categories"("id"),
  "starts_at" TIMESTAMPTZ NOT NULL,
  "ends_at" TIMESTAMPTZ NOT NULL,
  "status" "promotion_status" NOT NULL DEFAULT 'active',
  "priority" SMALLINT NOT NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT "promotions_window" CHECK ("ends_at" > "starts_at"),
  CONSTRAINT "promotions_value_positive" CHECK ("discount_value" > 0),
  CONSTRAINT "promotions_scope_exclusive" CHECK (
    ("scope" = 'product' AND "product_id" IS NOT NULL AND "category_id" IS NULL)
    OR ("scope" = 'category' AND "category_id" IS NOT NULL AND "product_id" IS NULL)
  ),
  CONSTRAINT "promotions_priority_matches_scope" CHECK (
    ("scope" = 'product' AND "priority" = 2)
    OR ("scope" = 'category' AND "priority" = 1)
  )
);
--> statement-breakpoint
ALTER TABLE "products"
  ADD CONSTRAINT "fk_active_promotion"
  FOREIGN KEY ("active_promotion_id") REFERENCES "promotions"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX "idx_promotions_active_window" ON "promotions" ("status", "starts_at", "ends_at") WHERE "status" = 'active';
--> statement-breakpoint
CREATE INDEX "idx_promotions_category_active" ON "promotions" ("category_id", "starts_at", "ends_at") WHERE "status" = 'active' AND "scope" = 'category';
--> statement-breakpoint
CREATE INDEX "idx_promotions_product_active" ON "promotions" ("product_id", "starts_at", "ends_at") WHERE "status" = 'active' AND "scope" = 'product';
--> statement-breakpoint
CREATE TABLE "ingestion_chunks" (
  "file_id" TEXT NOT NULL,
  "chunk_index" INTEGER NOT NULL,
  "rows_inserted" INTEGER NOT NULL DEFAULT 0,
  "processed_at" TIMESTAMPTZ NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE UNIQUE INDEX "ingestion_chunks_pk" ON "ingestion_chunks" ("file_id", "chunk_index");
