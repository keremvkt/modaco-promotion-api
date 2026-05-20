import { GetObjectCommand } from '@aws-sdk/client-s3';
import type { Readable } from 'node:stream';
import type { SQSEvent } from 'aws-lambda';
import { and, eq, sql } from 'drizzle-orm';
import { getLogger } from '@modaco/shared/logger';
import { env } from '@modaco/shared/env';
import { getDb, schema } from '@modaco/shared/db';
import { PromotionRepo } from '@modaco/shared/repos';
import {
  applyVendorRules,
  computeEffectivePrice,
  resolveActivePromotion,
  type RuleContext,
} from '@modaco/shared/pricing';
import { bumpCategoryVersion, getRedis } from '@modaco/shared/cache';
import { getS3 } from '../aws/s3-client.js';
import { streamCsvRows } from '../parsing/csv-stream.js';
import type { ChunkMessage } from '../types.js';

const log = getLogger().child({ module: 'worker' });

const REQUIRED_COLUMNS = ['sku', 'name', 'category_slug', 'base_price', 'stock_quantity'];

// Resolved once per Lambda invocation (or local poller boot). Both fields are
// optional — missing config means the corresponding rule is a no-op.
const PRICING_RULES: RuleContext = (() => {
  const ctx: RuleContext = {};
  if (env.PRICING_CATEGORY_MARKUP_JSON) {
    try {
      const parsed = JSON.parse(env.PRICING_CATEGORY_MARKUP_JSON);
      if (parsed && typeof parsed === 'object') {
        ctx.categoryMarkupPct = parsed as Record<string, number>;
      }
    } catch (err) {
      log.warn({ err }, 'invalid PRICING_CATEGORY_MARKUP_JSON, ignoring');
    }
  }
  if (env.PRICING_MIN_MARGIN_CENTS) {
    const parsed = BigInt(env.PRICING_MIN_MARGIN_CENTS);
    if (parsed >= 0n) ctx.minimumMarginCents = parsed;
  }
  return ctx;
})();

export interface WorkerSummary {
  fileId: string;
  chunkIndex: number;
  rowsInserted: number;
  skipped: boolean;
}

export async function handler(event: SQSEvent): Promise<WorkerSummary[]> {
  const out: WorkerSummary[] = [];
  for (const record of event.Records) {
    const msg: ChunkMessage = JSON.parse(record.body);
    out.push(await processChunk(msg));
  }
  return out;
}

async function processChunk(msg: ChunkMessage): Promise<WorkerSummary> {
  const db = getDb();
  const redis = getRedis();
  const promoRepo = new PromotionRepo(db);

  // Idempotency: claim this chunk. If another worker already processed it,
  // INSERT returns no rows and we exit cleanly. SQS will treat it as success.
  const claim = await db
    .insert(schema.ingestionChunks)
    .values({ fileId: msg.fileId, chunkIndex: msg.chunkIndex, rowsInserted: 0 })
    .onConflictDoNothing()
    .returning({ chunkIndex: schema.ingestionChunks.chunkIndex });
  if (claim.length === 0) {
    log.info({ fileId: msg.fileId, chunkIndex: msg.chunkIndex }, 'chunk already processed');
    return { fileId: msg.fileId, chunkIndex: msg.chunkIndex, rowsInserted: 0, skipped: true };
  }

  // Category cache for THIS invocation. Lambda containers may be reused, but
  // we keep it scoped to the chunk so we don't bloat memory between calls and
  // never serve stale category data across chunks.
  const categoryCache = new Map<
    string,
    { id: number; activePromotionId: number | null; activePromotionScope: 'category' | null }
  >();
  const now = new Date();

  const s3 = getS3();
  const obj = await s3.send(
    new GetObjectCommand({
      Bucket: msg.bucket,
      Key: msg.key,
      Range: `bytes=${msg.startByte}-${msg.endByte}`,
    }),
  );
  if (!obj.Body) throw new Error('empty body from S3 getObject');

  const rowsStream = streamCsvRows(obj.Body as Readable, { header: msg.header });

  const batchSize = env.WORKER_BATCH_SIZE;
  let buffer: NormalizedInsert[] = [];
  let total = 0;
  const touchedCategoryIds = new Set<number>();

  for await (const raw of rowsStream) {
    assertColumns(raw, msg.chunkIndex);
    const normalized = await normalize(raw, {
      categoryCache,
      promoRepo,
      now,
    });
    if (!normalized) continue;
    touchedCategoryIds.add(normalized.categoryId);
    buffer.push(normalized);
    if (buffer.length >= batchSize) {
      total += await flushBatch(buffer);
      buffer = [];
    }
  }
  if (buffer.length > 0) {
    total += await flushBatch(buffer);
    buffer = [];
  }

  await db
    .update(schema.ingestionChunks)
    .set({ rowsInserted: total })
    .where(
      and(
        eq(schema.ingestionChunks.fileId, msg.fileId),
        eq(schema.ingestionChunks.chunkIndex, msg.chunkIndex),
      ),
    );

  for (const cid of touchedCategoryIds) {
    await bumpCategoryVersion(redis, cid);
  }

  log.info(
    { fileId: msg.fileId, chunkIndex: msg.chunkIndex, rows: total },
    'chunk processed',
  );
  return { fileId: msg.fileId, chunkIndex: msg.chunkIndex, rowsInserted: total, skipped: false };
}

interface NormalizedInsert {
  sku: string;
  name: string;
  categoryId: number;
  basePrice: string;
  effectivePrice: string;
  stockQuantity: number;
  activePromotionId: number | null;
}

async function normalize(
  raw: Record<string, string>,
  ctx: {
    categoryCache: Map<
      string,
      { id: number; activePromotionId: number | null; activePromotionScope: 'category' | null }
    >;
    promoRepo: PromotionRepo;
    now: Date;
  },
): Promise<NormalizedInsert | null> {
  const slug = raw.category_slug;
  if (!slug) return null;

  const cat = await resolveCategory(slug, ctx);
  if (!cat) {
    log.warn({ slug, sku: raw.sku }, 'skipping row: unknown category');
    return null;
  }

  const normalized = applyVendorRules(
    {
      sku: raw.sku!,
      name: raw.name!,
      categorySlug: slug,
      basePrice: raw.base_price!,
      stockQuantity: Number.parseInt(raw.stock_quantity ?? '0', 10) || 0,
    },
    PRICING_RULES,
  );

  const activePromo =
    cat.activePromotionId !== null
      ? await ctx.promoRepo.findById(cat.activePromotionId)
      : null;
  // ingestion path: products are new rows, so only category-level promo
  // applies (priority: a future POST /promotions on the new product would
  // override). resolveActivePromotion handles the null case cleanly.
  const resolved = resolveActivePromotion(null, activePromo);
  const { effectivePrice, activePromotionId } = computeEffectivePrice(
    normalized.basePrice,
    resolved,
  );

  return {
    sku: normalized.sku,
    name: normalized.name,
    categoryId: cat.id,
    basePrice: normalized.basePrice,
    effectivePrice,
    stockQuantity: normalized.stockQuantity,
    activePromotionId,
  };
}

async function resolveCategory(
  slug: string,
  ctx: {
    categoryCache: Map<
      string,
      { id: number; activePromotionId: number | null; activePromotionScope: 'category' | null }
    >;
    promoRepo: PromotionRepo;
    now: Date;
  },
): Promise<{ id: number; activePromotionId: number | null } | null> {
  const cached = ctx.categoryCache.get(slug);
  if (cached) return cached;

  const db = getDb();
  const rows = await db
    .select({ id: schema.categories.id })
    .from(schema.categories)
    .where(sql`${schema.categories.slug} = ${slug}`)
    .limit(1);
  if (rows.length === 0) {
    ctx.categoryCache.set(slug, { id: -1, activePromotionId: null, activePromotionScope: null });
    return null;
  }
  const id = rows[0]!.id;
  const promo = await ctx.promoRepo.activeForCategory(id, ctx.now);
  const entry = {
    id,
    activePromotionId: promo?.id ?? null,
    activePromotionScope: 'category' as const,
  };
  ctx.categoryCache.set(slug, entry);
  return entry;
}

function assertColumns(row: Record<string, string>, chunkIndex: number): void {
  for (const c of REQUIRED_COLUMNS) {
    if (!(c in row)) {
      throw new Error(
        `chunk ${chunkIndex}: missing required column "${c}". got: ${Object.keys(row).join(',')}`,
      );
    }
  }
}

async function flushBatch(batch: NormalizedInsert[]): Promise<number> {
  if (batch.length === 0) return 0;
  const db = getDb();
  // ON CONFLICT (sku) DO UPDATE — vendor files re-sync existing rows weekly.
  // active_promotion_id and effective_price are recomputed in-app so we just
  // overwrite the stored value with what we computed in this batch.
  const inserted = await db
    .insert(schema.products)
    .values(batch)
    .onConflictDoUpdate({
      target: schema.products.sku,
      set: {
        name: sql`EXCLUDED.name`,
        categoryId: sql`EXCLUDED.category_id`,
        basePrice: sql`EXCLUDED.base_price`,
        effectivePrice: sql`EXCLUDED.effective_price`,
        stockQuantity: sql`EXCLUDED.stock_quantity`,
        activePromotionId: sql`EXCLUDED.active_promotion_id`,
        updatedAt: sql`now()`,
      },
    });
  return inserted.rowCount ?? batch.length;
}
