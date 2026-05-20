# ModaCo Promotion Management API

invent.ai case study submission. **Node.js + Express + TypeScript + PostgreSQL + Redis + Drizzle ORM**, with AWS Lambda-style ingestion handlers and a one-command `docker-compose` local setup.

See [`ADR.md`](./ADR.md) for architectural decisions and trade-off discussion.  
See [`AI_APPENDIX.md`](./AI_APPENDIX.md) (Form 5 — AI usage summary) and [`Form 5_AI Appendix.docx`](./Form%205_AI%20Appendix.docx).

---

## Table of contents

1. [Prerequisites](#1-prerequisites)
2. [Setup (from scratch)](#2-setup-from-scratch)
3. [Docker — bring services up](#3-docker--bring-services-up)
4. [Database — migrate + seed](#4-database--migrate--seed)
5. [Unit tests](#5-unit-tests)
6. [Type-check](#6-type-check)
7. [Integration tests (Testcontainers)](#7-integration-tests-testcontainers)
8. [Manual API testing (curl)](#8-manual-api-testing-curl)
9. [Scenario A — ingestion smoke test](#9-scenario-a--ingestion-smoke-test)
10. [Load test (k6)](#10-load-test-k6)
11. [Troubleshooting](#11-troubleshooting)
12. [Project layout](#12-project-layout)
13. [Architecture summary (TL;DR)](#13-architecture-summary-tldr)

---

## 1) Prerequisites

- **Node.js 20+**
- **pnpm 9+** — comes via corepack
- **Docker** and **docker-compose** (v1 or v2)
- **`jq`** — optional, for reading curl output
- **k6** — optional, for load tests

Verify versions:

```bash
node --version       # v20+
corepack --version
docker --version
docker-compose --version
```

Activate pnpm via corepack (no global install needed):

```bash
corepack enable
corepack prepare pnpm@9.12.0 --activate
pnpm --version
```

---

## 2) Setup (from scratch)

```bash
cd /private/var/www/invent/modaco-promotion-api

# Install dependencies for all workspace packages
pnpm install

# Env file
[ -f .env ] || cp .env.example .env

# Build the shared package (TS project references need its emitted .d.ts files)
pnpm --filter @modaco/shared build
```

---

## 3) Docker — bring services up

Compose starts these 8 services: `postgres`, `redis`, `localstack` (S3 + SQS only), `api`, `ingestion-splitter`, and `ingestion-worker` (×4).

### docker-compose v2 (recommended — `docker compose ...`, two words)

```bash
docker compose up -d
docker compose ps
```

`deploy.replicas: 4` is honored in standalone mode; no extra flag needed.

### docker-compose v1 (legacy — `docker-compose ...`, one word)

v1 treats `deploy.replicas` as Swarm-only, so the scale flag is required:

```bash
docker-compose up -d --scale ingestion-worker=4
docker-compose ps
```

### Expected `ps` output

```
api                  Up           0.0.0.0:3000->3000/tcp
ingestion-splitter   Up
ingestion-worker_1   Up
ingestion-worker_2   Up
ingestion-worker_3   Up
ingestion-worker_4   Up
localstack           Up (healthy) 0.0.0.0:4566->4566/tcp
postgres             Up (healthy) 0.0.0.0:5432->5432/tcp
redis                Up (healthy) 0.0.0.0:6379->6379/tcp
```

### Follow logs

```bash
docker-compose logs -f --tail=50 api
docker-compose logs -f --tail=50 ingestion-splitter ingestion-worker
```

### Stop / reset services

```bash
docker-compose down              # remove containers, keep volumes
docker-compose down -v           # remove volumes too (DB is reset)
docker-compose restart api       # restart a single service
```

---

## 4) Database — migrate + seed

```bash
# Apply the schema (idempotent — safe to re-run)
pnpm db:migrate

# Seed data: 5 categories × 200 products = 1000 products
pnpm db:seed
```

Category IDs after seed:

| id  | slug        | name        |
| --- | ----------- | ----------- |
| 1   | accessories | Accessories |
| 2   | apparel     | Apparel     |
| 3   | footwear    | Footwear    |
| 4   | bags        | Bags        |
| 5   | jewelry     | Jewelry     |

Products are seeded with SKUs of the form `<CATEGORY>-00001` … `<CATEGORY>-00200`, and IDs start from 1.

Direct psql access:

```bash
docker-compose exec postgres psql -U modaco -d modaco
```

---

## 5) Unit tests

No Docker required. 43 pure-function tests.

```bash
# Whole workspace
pnpm -r test
```

Expected:

```
packages/shared:    5 files | 34 passed (money, effective-price, conflict, rules, cache keys)
packages/ingestion: 1 file  |  9 passed (chunking/line-boundary)
packages/api:       skipped (integration tests only)
```

Single package:

```bash
pnpm --filter @modaco/shared test
pnpm --filter @modaco/ingestion test
```

Single file:

```bash
pnpm --filter @modaco/shared exec vitest run src/pricing/effective-price.test.ts
```

Watch mode:

```bash
pnpm --filter @modaco/shared exec vitest --watch
```

---

## 6) Type-check

```bash
pnpm -r typecheck
```

Expected: `Done` for all 3 packages. No errors.

---

## 7) Integration tests (Testcontainers)

Vitest spins up **real Postgres + Redis** containers via Testcontainers. You do NOT need `docker-compose` to be running; Testcontainers manages its own isolated containers. Only the Docker daemon needs to be alive.

```bash
pnpm --filter @modaco/api test:integration
```

The first run may take ~30–60s to pull the images. Subsequent runs are ~10–15s startup plus a few seconds of tests.

Scenarios covered (10 tests):

- `GET /products` keyset pagination + sort by effective price + category filter
- `POST /promotions` (category scope) → discount applied to every product in the category
- Product-scope promotion overrides category-scope (priority rule)
- Overlapping promotion → 409 conflict
- Cancel → effective price reverts
- Future-dated promotion is stored but does NOT pre-apply (`affectedProducts: 0`); baseline `effective_price` unchanged
- Listing read-time safety net surfaces a category discount immediately after promotion creation, before any DB-side denormalization catches up
- `POST /products` mid-sale → newly inserted row auto-picks-up the active category promotion
- Auth → 401 without API key

Verbose mode (for troubleshooting):

```bash
pnpm --filter @modaco/api exec vitest run --reporter=verbose src/integration/promotions.integration.test.ts
```

---

## 8) Manual API testing (curl)

Complete sections [3](#3-docker--bring-services-up) and [4](#4-database--migrate--seed) first. The API listens on `http://localhost:3000`. The default API key for mutating endpoints is `dev-key` (override via `.env`).

### 8.1) Health & ready

```bash
curl -s http://localhost:3000/health | jq
# {"status":"ok"}

curl -s http://localhost:3000/ready | jq
# {"db":true,"cache":true}
```

### 8.2) Listing — filter + sort + keyset pagination

```bash
# Accessories, effective_price ascending, first 5
curl -s 'http://localhost:3000/products?category=accessories&limit=5&sort=effective_price' | jq

# Descending order
curl -s 'http://localhost:3000/products?category=accessories&limit=5&sort=-effective_price' | jq

# Next page via cursor
CURSOR=$(curl -s 'http://localhost:3000/products?category=accessories&limit=5' | jq -r '.nextCursor')
curl -s "http://localhost:3000/products?category=accessories&limit=5&cursor=$CURSOR" \
  | jq '.items[] | {id, sku, effectivePrice}'

# No filter
curl -s 'http://localhost:3000/products?limit=10' | jq '.items | length'
```

### 8.3) Product detail (Redis cache-aside, hot path)

```bash
# First call: DB → cache write
curl -s http://localhost:3000/products/1 | jq

# Latency comparison: second call onward should be a cache hit
for i in 1 2 3 4 5; do
  curl -s -o /dev/null -w "call $i: %{time_total}s (HTTP %{http_code})\n" http://localhost:3000/products/1
done

# Non-existent product → 404
curl -s -i http://localhost:3000/products/999999 | head -5
```

### 8.4) Auth

```bash
# Missing API key → 401
curl -s -i -X POST http://localhost:3000/promotions \
  -H 'Content-Type: application/json' -d '{}' | head -3

# Wrong key → 401
curl -s -i -X POST http://localhost:3000/promotions \
  -H 'X-API-Key: wrong-key' -H 'Content-Type: application/json' -d '{}' | head -3
```

### 8.5) Create a product

```bash
curl -s -X POST http://localhost:3000/products \
  -H 'X-API-Key: dev-key' -H 'Content-Type: application/json' \
  -d '{
    "sku": "CURL-TEST-0001",
    "name": "Curl Test Item",
    "categoryId": 1,
    "basePrice": "199.90",
    "stockQuantity": 25
  }' | jq
```

### 8.6) Product-scope promotion (25% off a single product)

```bash
curl -s -X POST http://localhost:3000/promotions \
  -H 'X-API-Key: dev-key' -H 'Content-Type: application/json' \
  -d '{
    "name": "Curl Product Promo",
    "scope": "product",
    "productId": 1,
    "discountType": "percentage",
    "discountValue": "25",
    "startsAt": "2026-05-20T00:00:00Z",
    "endsAt":   "2026-05-21T00:00:00Z"
  }' | jq

# Verify
curl -s http://localhost:3000/products/1 \
  | jq '{id, basePrice, effectivePrice, promo: .activePromotion.scope}'
# effectivePrice = basePrice * 0.75, promo = "product"
```

### 8.7) Fixed-amount discount

```bash
curl -s -X POST http://localhost:3000/promotions \
  -H 'X-API-Key: dev-key' -H 'Content-Type: application/json' \
  -d '{
    "name": "Fixed 5 off",
    "scope": "product",
    "productId": 2,
    "discountType": "fixed",
    "discountValue": "5.00",
    "startsAt": "2026-05-20T00:00:00Z",
    "endsAt":   "2026-05-21T00:00:00Z"
  }' | jq

curl -s http://localhost:3000/products/2 | jq '{base: .basePrice, eff: .effectivePrice}'
```

### 8.8) Scenario B — Flash sale (category scope, 50% off)

```bash
curl -s -X POST http://localhost:3000/promotions \
  -H 'X-API-Key: dev-key' -H 'Content-Type: application/json' \
  -d '{
    "name": "Flash 50 Accessories",
    "scope": "category",
    "categoryId": 1,
    "discountType": "percentage",
    "discountValue": "50",
    "startsAt": "2026-05-20T00:00:00Z",
    "endsAt":   "2026-05-20T23:59:59Z"
  }' | jq

# Conflict rule:
# - Product 1 still product-scope (from previous promo) → priority wins
curl -s http://localhost:3000/products/1 | jq '{id, eff: .effectivePrice, promo: .activePromotion.scope}'

# - Product 3 took the category promo (no product-scope promo of its own)
curl -s http://localhost:3000/products/3 \
  | jq '{id, base: .basePrice, eff: .effectivePrice, promo: .activePromotion.scope}'

# Listing now reflects the discount
curl -s 'http://localhost:3000/products?category=accessories&limit=5&sort=effective_price' \
  | jq '.items[] | {sku, base: .basePrice, eff: .effectivePrice}'
```

### 8.9) New product added while a flash sale is active (auto-applied discount)

```bash
curl -s -X POST http://localhost:3000/products \
  -H 'X-API-Key: dev-key' -H 'Content-Type: application/json' \
  -d '{
    "sku": "MID-SALE-NEW",
    "name": "Added during flash sale",
    "categoryId": 1,
    "basePrice": "100.00",
    "stockQuantity": 10
  }' | jq '{id, basePrice, effectivePrice, promo: .activePromotion.scope}'
# effectivePrice = "50.00", promo = "category"
```

### 8.10) Conflict — overlapping promotion (409)

```bash
curl -s -i -X POST http://localhost:3000/promotions \
  -H 'X-API-Key: dev-key' -H 'Content-Type: application/json' \
  -d '{
    "name": "Overlap Test",
    "scope": "category",
    "categoryId": 1,
    "discountType": "percentage",
    "discountValue": "30",
    "startsAt": "2026-05-20T06:00:00Z",
    "endsAt":   "2026-05-20T22:00:00Z"
  }' | head -10
# HTTP/1.1 409 Conflict
```

### 8.11) Validation errors (zod)

```bash
# scope=category but productId provided
curl -s -X POST http://localhost:3000/promotions \
  -H 'X-API-Key: dev-key' -H 'Content-Type: application/json' \
  -d '{
    "name": "Bad scope",
    "scope": "category",
    "categoryId": 2,
    "productId": 1,
    "discountType": "percentage",
    "discountValue": "10",
    "startsAt": "2026-05-20T00:00:00Z",
    "endsAt":   "2026-05-21T00:00:00Z"
  }' | jq

# endsAt < startsAt
curl -s -X POST http://localhost:3000/promotions \
  -H 'X-API-Key: dev-key' -H 'Content-Type: application/json' \
  -d '{
    "name": "Bad window",
    "scope": "category",
    "categoryId": 2,
    "discountType": "fixed",
    "discountValue": "5",
    "startsAt": "2026-05-21T00:00:00Z",
    "endsAt":   "2026-05-20T00:00:00Z"
  }' | jq

# Percentage above 100
curl -s -X POST http://localhost:3000/promotions \
  -H 'X-API-Key: dev-key' -H 'Content-Type: application/json' \
  -d '{
    "name": "150% off",
    "scope": "product",
    "productId": 5,
    "discountType": "percentage",
    "discountValue": "150",
    "startsAt": "2026-05-20T00:00:00Z",
    "endsAt":   "2026-05-21T00:00:00Z"
  }' | jq

# Invalid cursor
curl -s 'http://localhost:3000/products?cursor=invalid-base64' | jq
```

### 8.12) Cancel a promotion

```bash
# Find the active promo id from the product detail
PROMO_ID=$(curl -s http://localhost:3000/products/3 | jq -r '.activePromotion.id')
echo "cancelling promotion $PROMO_ID"

curl -s -X DELETE "http://localhost:3000/promotions/$PROMO_ID" \
  -H 'X-API-Key: dev-key' | jq

# Verify: effective_price has reverted to base
curl -s http://localhost:3000/products/3 \
  | jq '{base: .basePrice, eff: .effectivePrice, promo: .activePromotion}'

# Cancelling the same promo again → 409 (not active anymore)
curl -s -i -X DELETE "http://localhost:3000/promotions/$PROMO_ID" \
  -H 'X-API-Key: dev-key' | head -3
```

---

## 9) Scenario A — ingestion smoke test

Exercise the serverless Lambda-style ingestion flow (splitter + SQS + workers) on a 500k-row vendor CSV.

```bash
# 1) Generate a sample CSV (streamed to disk; never loaded fully into RAM)
pnpm samples:generate 10000          # quick smoke
# pnpm samples:generate 500000       # full scenario

# 2) Upload to LocalStack S3 — the bucket notification triggers the splitter
pnpm ingest:upload ./samples/products-10000.csv

# 3) Watch the workers process chunks in parallel
docker-compose logs -f --tail=20 ingestion-splitter ingestion-worker

# Expected log lines:
#   splitter: computed chunks { fileSize, totalChunks }
#   worker:   chunk processed { rows }
#   worker:   chunk already processed   ← idempotency
```

Verify results:

```bash
# Vendor SKUs are prefixed with VND-
docker-compose exec postgres psql -U modaco -d modaco -c \
  "SELECT count(*) FROM products WHERE sku LIKE 'VND-%';"

# Chunk tracking table
docker-compose exec postgres psql -U modaco -d modaco -c \
  "SELECT file_id, count(*) AS chunks, sum(rows_inserted) AS rows
   FROM ingestion_chunks GROUP BY file_id ORDER BY file_id DESC LIMIT 5;"
```

Inspect the SQS queues inside LocalStack:

```bash
# Pending messages (should be 0 once drained)
docker-compose exec localstack awslocal sqs get-queue-attributes \
  --queue-url http://localhost:4566/000000000000/chunk-queue \
  --attribute-names ApproximateNumberOfMessages

# DLQ — any poison messages?
docker-compose exec localstack awslocal sqs get-queue-attributes \
  --queue-url http://localhost:4566/000000000000/chunk-dlq \
  --attribute-names ApproximateNumberOfMessages
```

List uploaded S3 objects:

```bash
docker-compose exec localstack awslocal s3 ls s3://modaco-ingest/vendor/
```

---

## 10) Load test (k6)

Install k6 (macOS: `brew install k6`; Linux: see [k6.io/docs/get-started/installation](https://k6.io/docs/get-started/installation/)).

### 10.1) Hot path — `GET /products/:id`

```bash
# Default: 500 RPS, p95 < 100ms / p99 < 200ms thresholds
k6 run tools/loadtest/k6/product-detail.js

# Specific RPS
TARGET_RPS=700 k6 run tools/loadtest/k6/product-detail.js

# Target specific product IDs (default rotates 1..10)
PRODUCT_IDS=1,2,3,4,5 API_URL=http://localhost:3000 \
  k6 run tools/loadtest/k6/product-detail.js
```

### 10.2) Flash sale storm

```bash
API_KEY=dev-key CATEGORY_ID=2 PRODUCT_IDS=201,202,203,204,205 \
  k6 run tools/loadtest/k6/flash-sale.js

# Tunable read load (default 500 RPS, matches the local single-instance ceiling)
READ_RPS=300 k6 run tools/loadtest/k6/flash-sale.js
```

A read storm runs continuously while a category promotion is created at t=10s. The script's `setup()` cancels any pre-existing overlapping promotion on the target category so each run is idempotent. Healthy result: `discount_visible ≥ 80%` and `flash_read_latency p95 < 400ms / p99 < 1s`. Thresholds are looser than §10.1 because the test deliberately invalidates the cache mid-run — see [`ADR.md`](./ADR.md) §7 for the rationale.

### 10.3) Smoke check (autocannon as a k6 alternative)

```bash
# Walk the concurrency ladder to find where latency starts to climb
npx autocannon -c 50  -d 15 http://localhost:3000/products/1
npx autocannon -c 200 -d 15 http://localhost:3000/products/1
npx autocannon -c 500 -d 15 http://localhost:3000/products/1
```

Watch resource usage in a second terminal while a load test runs:

```bash
docker stats modaco-promotion-api_api_1 \
             modaco-promotion-api_redis_1 \
             modaco-promotion-api_postgres_1
```

If the `api` container saturates a CPU core (≈100%) while Redis and Postgres sit near idle, the bottleneck is the single Node process, not the data tier — that ceiling moves up linearly by adding API replicas behind a load balancer.

---

## 11) Troubleshooting

### Type errors — `@modaco/shared` module not found

The shared package's emitted `.d.ts` files don't exist yet (TypeScript project references rely on them):

```bash
pnpm --filter @modaco/shared build
pnpm -r typecheck
```

### Ingestion workers are not consuming messages

```bash
# Did the splitter actually publish to the chunk queue?
docker-compose exec localstack awslocal sqs get-queue-attributes \
  --queue-url http://localhost:4566/000000000000/chunk-queue \
  --attribute-names ApproximateNumberOfMessages ApproximateNumberOfMessagesNotVisible

# Worker logs should show "worker poller started" then "chunk processed"
docker-compose logs ingestion-worker | grep -iE "started|chunk processed|error" | tail -20

# Any poison messages?
docker-compose exec localstack awslocal sqs get-queue-attributes \
  --queue-url http://localhost:4566/000000000000/chunk-dlq \
  --attribute-names ApproximateNumberOfMessages
```

---

## 12) Project layout

```
modaco-promotion-api/
├── docker-compose.yml
├── .env.example
├── ADR.md                              # Architecture Decision Record
├── README.md                           # this file
├── package.json                        # pnpm workspaces root
├── pnpm-workspace.yaml
├── tsconfig.base.json
│
├── packages/
│   ├── shared/                         # @modaco/shared
│   │   ├── src/
│   │   │   ├── db/                     # Drizzle schema + DDL migrations + pg pool
│   │   │   │   └── migrations/0000_initial.sql   ← DDL submission file
│   │   │   ├── pricing/                # money, effective-price, conflict, rules (pure)
│   │   │   ├── cache/                  # redis, versioned keys, invalidation, singleflight
│   │   │   ├── repos/                  # product.repo, promotion.repo
│   │   │   ├── env.ts                  # env var loader
│   │   │   ├── logger.ts               # pino factory
│   │   │   └── types.ts                # PROMOTION_PRIORITY, scope/status enums
│   │   └── drizzle.config.ts
│   │
│   ├── api/                            # @modaco/api (Express)
│   │   ├── src/
│   │   │   ├── server.ts               # boot + graceful shutdown
│   │   │   ├── app.ts                  # express app factory
│   │   │   ├── routes/                 # products, promotions, health
│   │   │   ├── controllers/
│   │   │   ├── services/               # cache-aside + repo composition
│   │   │   ├── middleware/             # api-key, request-id, error-handler
│   │   │   ├── validation/             # zod schemas
│   │   │   └── integration/            # Testcontainers-driven tests
│   │   └── Dockerfile
│   │
│   └── ingestion/                      # @modaco/ingestion (AWS Lambda style)
│       ├── src/
│       │   ├── handlers/
│       │   │   ├── splitter.ts         # S3 event → SQS chunks
│       │   │   └── worker.ts           # SQS event → bulk upsert
│       │   ├── chunking/               # byte-range line-boundary alignment
│       │   ├── parsing/                # streaming CSV
│       │   ├── local/                  # Node-process pollers for LocalStack
│       │   └── aws/                    # S3/SQS client factories
│       └── Dockerfile
│
├── scripts/
│   ├── localstack-init.sh              # bucket + queues + S3 notification setup
│   ├── generate-sample-csv.ts          # generates a 500k-row CSV via streaming
│   └── upload-sample.ts                # uploads to LocalStack S3, triggers the splitter
│
└── tools/loadtest/k6/
    ├── product-detail.js
    └── flash-sale.js
```

---

## 13) Architecture summary (TL;DR)

- **Effective price is denormalized** on every product row. The composite index `(category_id, effective_price, id)` powers filter + sort + keyset pagination in a single O(log n) range scan.
- **Cache invalidation is O(1)**: per-category and per-product integer version counters in Redis (`INCR cat:{id}:ver`). The cached product-detail envelope carries the version stamps inline; on read we `GET` the envelope and `MGET` the live counters, and if they match the cached payload is fresh. A flash sale is one `INCR` instead of N `DEL`s.
- **Hot path has zero DB**: a warm `GET /products/:id` costs one Redis `GET` + one `MGET` (~1–2ms median in load tests). Singleflight + a Redis-backed lock collapse the cache-miss tsunami after a version bump into one DB query per product.
- **Read-time safety net on BOTH endpoints**: detail (`ProductsService.buildDetail`) and listing (`ProductsService.list`) both re-resolve the active promotion at read time. Listing batches the lookup for the whole page (two queries regardless of page size: `activeForProducts` + `activeForCategories`), recomputes per row, and re-sorts.
- **Scenario A**: the splitter computes byte-range chunks with O(1) memory (the header is read only once, boundaries are aligned via small 512-byte peek requests), and each worker streams + bulk-upserts with a ~250 KB working set; idempotent claims via the `ingestion_chunks` table make retries safe. Vendor rows pass through env-driven dynamic pricing rules (`PRICING_CATEGORY_MARKUP_JSON` markup % per category + `PRICING_MIN_MARGIN_CENTS` floor) before persistence.
- **Scenario B**: a category promotion first bumps the cache version (instant invalidation), then runs a chunked `UPDATE` in 5k-row batches; the read-time safety net keeps both detail and listing correct throughout the rollout window. Future-dated promos are persisted but the rollout is deferred — the safety net activates them lazily once `startsAt` is reached.
- **Conflict rule**: product-scope promotions always override category-scope (priority column + a one-line resolver).

Full discussion, rejected alternatives, and trade-offs: [`ADR.md`](./ADR.md).
