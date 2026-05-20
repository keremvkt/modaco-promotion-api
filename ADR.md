# Architecture Decision Record — ModaCo Promotion Management API

> Status: Pending · Date: 2026-05-20

Architectural decisions behind the ModaCo promotion API, focused on the two scalability scenarios the case study singles out: **massive vendor ingestion** (Scenario A) and **flash-sale read/write storms** (Scenario B). Numbers cited come from the load-test runs captured during implementation.

---

## 1. Datastore — PostgreSQL with denormalized `effective_price`

**Decision.** PostgreSQL 16. `effective_price` and `active_promotion_id` are stored on each `products` row and recomputed on every write that affects them. Composite index `(category_id, effective_price, id)` powers filter + sort + keyset pagination as a single O(log n) index scan.

**Rejected.** Compute-on-read (CPU on hot path, expression-index headaches); generated stored columns (can't reference another table); MongoDB/DynamoDB (sort-by-computed + bulk upsert semantics weaker than PG).

**Trade-off.** Writes are heavier: a category promotion touching 50k products runs as 5k-row UPDATE batches (see §4). The "max one active promotion per product" rule is enforced in app code rather than via a `btree_gist` exclusion constraint, because the latter caused lock churn against the category rollout.

---

## 2. Cache — Redis with inline version-stamped envelope

**Decision.** Single key per product (`prod:{id}:detail`) holding an envelope that carries its own version stamps:

```
{ detail: { ...ProductDetail... }, meta: { pv, cv, categoryId } }
```

Reads do `GET envelope` + `MGET prod:{id}:ver cat:{categoryId}:ver`. If the embedded `pv`/`cv` equal the live counters, the cache is fresh. Invalidation is one `INCR` per affected scope — no `DEL` storm.

**Result.** Zero DB ops on a warm hit. Measured: `median ≈ 1.4 ms`, `p95 ≈ 28 ms` at 500 RPS sustained. Singleflight + `SET …NX EX 5` Redis lock collapses the cache-miss tsunami after a version bump into one DB query per product.

**Rejected.** Tag-based SET invalidation (still O(N) DELs, write hotspot); Pub/Sub broadcast (requires per-instance LRU); version stamps in the key (forced a DB precheck for `categoryId` → load tests showed `p95 ≈ 1.4 s` before we moved versions into the envelope).

**Trade-off.** One extra `MGET` per request (~0.5 ms via ioredis autopipelining); ~30 bytes of envelope overhead. Net win, confirmed under load.

---

## 3. Effective-price write paths

**Decision.** Three deterministic paths, all triggered only when the promotion's `startsAt <= now < endsAt`:

1. `POST /products` — resolve active category promo at insert, write discounted price on the row.
2. `POST /promotions` (product scope) — single-row UPDATE.
3. `POST /promotions` (category scope) — chunked UPDATE in 5k-row batches, only over `active_promotion_id IS NULL` (product priority preserved). Inline for ≤1,000 affected products; `setImmediate` background loop after `202 Accepted` for larger sets.

**Future-dated promotions** (`startsAt > now`) are persisted but NOT pre-applied. Without an in-process scheduler we defer to the read-time safety net (§5): once `now` enters the window, `activeForProduct` / `activeForCategory` start returning the promo, and reads on both endpoints surface the discount on the fly.

**Trade-off.** During a category-rollout window the denormalized `effective_price` column lags the resolved active promotion. The read-time safety net in §5 closes the gap on both the detail and listing endpoints — at the cost of one extra batch lookup per listing page.

---

## 4. Conflict resolution — product > category

**Decision.** Product-scope promotions always override category-scope. Stored as `priority` (`product=2, category=1`), enforced by a one-line resolver in `pricing/conflict.ts`.

**Rejected.** Highest-discount-wins (unpredictable for merchandisers; doubles compute); latest-by-created (a fresh category sale would silently erase curated product promos).

---

## 5. Read-time recompute safety net

**Decision.** Both read endpoints re-resolve the active promotion against `promotions` and override the row's denormalized values when they disagree:

- `**GET /products/:id`** — `ProductsService.buildDetail` calls `activeForProduct` + `activeForCategory` per request (only on cache miss; hits skip them).
- `**GET /products**` (listing) — `ProductsService.list` batches the lookup for the whole page via `activeForProducts(ids, now)` + `activeForCategories(ids, now)` — two queries regardless of page size — then re-resolves per row and re-sorts the result.

This closes four races: in-flight category rollout, expired-but-not-rolled-back promo, freshly created product-scope promo, and future-dated promotion whose `startsAt` has just been reached (no scheduler needed; the resolver picks it up at the next read).

**Trade-off — pagination during rollout.** The cursor is built from the corrected last item, but the next-page DB query still walks the denormalized `(category_id, effective_price, id)` index. While a rollout is in flight, the corrected effective price and the DB-side value disagree, so a row that *should* belong on page 1 (after correction) may have a denormalized price above the cursor and only surface on page 2 — or vice versa. Net effect: brief, bounded skip/duplicate risk on page boundaries until the rollout finishes (typically <500 ms for a 50k-row category). For a storefront use case this is acceptable; a stricter alternative would maintain a separate "rollout in progress" snapshot and pin pagination to it, but that adds operational complexity without changing the steady-state behavior.

**Other trade-offs.** The detail endpoint pays ~0.1 ms per build (two partial-index hits) and cache hits skip them entirely. The listing endpoint pays two batch queries per page regardless of page size.

---

## 6. Scenario A — Splitter Lambda + SQS fan-out + Worker Lambdas

**Decision.** Two AWS Lambda-style handlers connected by SQS:

- `**splitter.handler(s3Event)`** — HEADs the S3 object, reads the first ~16 KB for the CSV header, computes ~5 MB byte-range chunks aligned to the next `\n` via 512-byte peek requests. Enqueues one `ChunkMessage` per chunk. **O(1) memory**.
- `**worker.handler(sqsEvent)`** — claims the chunk via `INSERT INTO ingestion_chunks ON CONFLICT DO NOTHING`, streams the S3 byte range, runs each row through `applyVendorRules` (env-driven `RuleContext`: `PRICING_CATEGORY_MARKUP_JSON` per-category markup % and `PRICING_MIN_MARGIN_CENTS` floor) and the active-category-promo lookup, then upserts in 500-row batches via multi-row `INSERT … ON CONFLICT (sku) DO UPDATE`. Bumps per-category cache version on completion.

**Result.** 500k-row file end-to-end in **~16 s** locally with 4 worker replicas. Worker memory bound to ~250 KB (one batch). Idempotency via the claim table; failures land on `chunk-dlq` after `maxReceiveCount=5`.

**Rejected.** Step Functions Distributed Map (extra orchestration artifact, harder to test locally); self-invoking Lambda with continuation token (serial, loses fan-out, can still hit the 15-min cap).

**Trade-off.** No file-level "all done" notification today — `ingestion_chunks` is the source of truth (`COUNT(*) = totalChunks` per file).

---

## 7. Scenario B — Flash sales

**Decision.** Three coordinated mechanisms on category-scope promo creation:

1. `INCR cat:{id}:ver` BEFORE any row UPDATE — every cache read for products in that category mismatches and recomputes.
2. Chunked 5k-row UPDATE; MVCC keeps readers unblocked.
3. Read-time safety net (§5) covers rows the UPDATE hasn't reached yet.

A new product entering the category mid-sale picks up the active promotion at `POST /products` insert time via `PromotionRepo.activeForCategory`. No background polling.

**Result (load test).** 60 s of 500 RPS reads with a promotion fired at t=10 s:

- `discount_visible ≈ 80–83 %` — matches the math (first 10 s legitimately predate the promo; everything afterward reflects it).
- `flash_read_latency`: `p95 < 400 ms`, `p99 < 1 s` through the version bump, collapsed by singleflight.

**Trade-off.** The listing endpoint pays one extra batch lookup per page to honor the rollout window (§5); detail and listing are both correct throughout.

---

## 8. Operational decisions

- **Pino** structured logs with `request-id` correlation; `LOG_LEVEL=warn` during load tests to keep per-request log emission off the critical path.
- **Graceful shutdown** on SIGTERM/SIGINT: drain HTTP, close pg pool, quit Redis, 15-second forced-exit deadline.
- `**/health`** (liveness) and `**/ready**` (DB `SELECT 1` + Redis PING, 200 ms budget each).
- **API-key middleware** on mutating endpoints only; storefront reads stay anonymous.
- **LocalStack-friendly AWS SDK config**: when `AWS_ENDPOINT_URL` is set, force `responseChecksumValidation: 'WHEN_REQUIRED'` and inject `test/test` credentials — LocalStack rejects the SDK's default CRC32 checks. Production uses SDK defaults.

---

## 9. Future work

- DB-level exclusion constraint via `btree_gist` + tstzrange (revisit once the rollout sequence allows it without lock churn).
- **Scheduler for future-dated promotions.** Today they activate lazily via the read-time safety net. A periodic worker that pre-applies promos as their `startsAt` is reached would let the listing endpoint skip the per-page batch lookup for "already rolled out" categories.
- Read replica for `GET /products` once production p95 measurements indicate primary saturation.
- `ingestion_files` summary table + `GET /ingestion/files/:fileId` status endpoint.
- Optional materialized view over `(category_id, effective_price)` if the listing scan profile shifts with very large categories.

