# Form 5 — AI Appendix · ModaCo Promotion Management API

> invent.ai case study · markdown companion to `[Form 5_AI Appendix.docx](./Form%205_AI%20Appendix.docx)`.
> Sections 1–4 mirror the official Form 5 fields; sections 5–6 cover the additional submission items called out in the case study PDF.

---

# Part A — Form 5 (matches the official attachment)

## 1. Tool Manifest


| Model / Tool                                           | Primary Purpose of Use                                                                                                                                                               | Effectiveness (1–5) & Brief Why                                                                                                                                    |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Claude Opus 4.7** (Anthropic, via Claude Code CLI)   | Case analysis, requirement mapping, architecture options (PostgreSQL + denormalized `effective_price`, Lambda splitter + SQS fan-out, Redis version-based invalidation), ADR outline | **5** — Correctly framed Scenario A/B constraints (timeout, memory, stateless Lambdas) and compared alternatives (e.g. Step Functions, tag-based `DEL`).           |
| **Claude Sonnet 4.6** (Anthropic, via Claude Code CLI) | Majority of implementation: REST API, Drizzle schema, ingestion handlers, cache-aside, unit/integration tests, README and k6 scripts                                                 | **4** — Fast, consistent TypeScript; occasionally suggested hot-path patterns that needed load-test validation (e.g. cache key design, LocalStack/AWS SDK quirks). |
| **Cursor** (Claude-backed agent, in-IDE)               | Cross-checks against case requirements, targeted Q&A, small fixes, second opinion on trade-offs                                                                                      | **4** — Good with repo context for verification; final architectural calls and measured iterations remained human-driven.                                          |


---

## 2. AI Tool Usage Approach


| Phase / Specific Task                        | Prompting Strategy & Context Provided                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Human Refinement (How did you edit or iterate?)                                                                                          |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| **Initial planning & architecture (Opus)**   | Case PDF **plus**: hot read paths (`GET /products`, `GET /products/:id`) must stay **low-latency under high traffic**; listing must **filter/sort by effective price at scale**; flash sales = **heavy reads + mass writes at the same time**; ingestion = **Lambda timeout/memory limits**, **stateless**, no full-file load; **one active promo per product**, **product beats category**, prices must stay **correct during rollout**; full stack **runnable locally via Docker** (Postgres, Redis, LocalStack for S3/SQS, ingestion workers) so scenarios can be simulated on a laptop without cloud deploy. | Picked PG + denormalized price, Redis version invalidation, splitter/SQS workers; trimmed CRUD-only ideas; updated ADR after load tests. |
| **Core API & data model (Sonnet)**           | Case requirements **plus**: **keyset pagination** on effective price, **decimal-safe** money, **deterministic conflict rule**, **chunked** bulk updates, thin API + shared pricing layer.                                                                                                                                                                                                                                                                                                                                                                                                                        | Adjusted repos/schemas/tests; removed extra abstraction.                                                                                 |
| **Scenario A — ingestion (Sonnet)**          | Case Scenario A **plus**: **stream** rows (no OOM), **parallel chunks**, **idempotent** retries, **pricing rules before DB**, batched upserts.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Claim table, DLQ, LocalStack fixes; validated 500k-row run.                                                                              |
| **Scenario B — flash sale & cache (Sonnet)** | Case Scenario B **plus**: **O(1) cache invalidation** (no 50k DELs), **no DB on warm reads**, handle **cache stampede**, stay **correct while UPDATE is still running**, new products **inherit** active category promo.                                                                                                                                                                                                                                                                                                                                                                                         | Dropped version-in-key after k6; used envelope + `MGET`; added read-time safety net on list/detail.                                      |
| **Verification (Cursor + manual)**           | Case checklist **plus**: target **p95 latency** on detail endpoint, discount visible **right after** promo create, ingestion **bounded memory/time** per chunk.                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Tests, typecheck, curl, k6; README/ADR numbers from real runs.                                                                           |


---

## 3. Judgement, Challenges & Verification


| Challenge Encountered                                                                                                                                               | Judgement / Verification (How did you fact-check?)                                                                                                          | Resolution (How did you fix the issue?)                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Hot-path cache design (Scenario B):** AI suggested embedding version stamps in the Redis key, which implied a DB lookup for `categoryId` before every cache read. | k6 on `GET /products/:id` at ~500 RPS; warm reads should not hit PostgreSQL. Measured **p95 ~1.4s** — incompatible with the low-latency goal from planning. | Switched to a **stable key** + JSON **envelope** (`pv`, `cv`, `categoryId`); validate with `GET` + `MGET`. Invalidation stays `**INCR` only**. Remeasured **p95 ~28ms** on warm path (ADR §2). |


---

## 4. Overall Reflection

**Estimated ratio:** ~**65% AI-generated** / ~**35% human-directed and edited**

**Key takeaway:** AI turned weeks of scaffolding and implementation into hours, which was real and valuable. But high-traffic, low-latency, and concurrency behavior is often **specific to the product**—flash-sale read/write storms, cache invalidation at 50k scale, rollout correctness—so those areas still needed human direction and verification. I used AI for breadth and speed; I focused my own effort on traffic, latency, concurrency, and verification (tests + k6).

---

---

# Part B — Additional Context (per Case Study PDF "Submission" requirements)

> These two sections cover the case study PDF's explicit asks ("2 most critical prompts" and "error correction"), which are not fields on the Form 5 DOCX itself.

## 5. Two Most Critical Prompts

### Prompt 1 — Architecture planning (Claude Opus)

```
ModaCo case study: Node.js + Express + TypeScript promotion management API.

Must-haves:
- List products with category filter, keyset pagination, sort by effective price
- GET /products and GET /products/:id as high-traffic, low-latency read paths
- Promotion create/cancel/assign with logical conflict handling (at most one active
  promotion per product; product scope beats category scope)

Scenario A: Weekly vendor files with 500,000+ rows. Every row must pass application-layer
dynamic pricing rules before persistence. Ingestion must run on a serverless consumption
plan (AWS Lambda): strict timeout, limited memory, stateless. Design fan-out ingestion
without OOM or mid-run cutoff.

Scenario B: Flash sales (e.g. 50% off a category) affecting 50,000+ products instantly,
with massive read traffic while writes run. New products added to the category during an
active sale must receive the discount immediately. Prices must stay correct during rollout.

Also: full stack runnable locally via Docker (Postgres, Redis, LocalStack for S3/SQS,
ingestion workers) for end-to-end simulation without cloud deploy.

Deliver: recommended stack, data model, cache invalidation strategy, and trade-offs for an ADR.
Do not propose CRUD-only solutions.
```

### Prompt 2 — Hot-path cache (Claude Sonnet)

```
Implement GET /products/:id with Redis cache-aside for ModaCo.

Constraints:
- After a category-scoped promotion is created, cache invalidation must be O(1) —
  no per-product DEL across ~50k keys
- Use version counters: cat:{categoryId}:ver and prod:{productId}:ver
- Warm reads must avoid PostgreSQL
- Use singleflight (and a short Redis lock if needed) to collapse cache-miss storms
  after a version bump
- Stay correct while chunked category UPDATEs are still in flight

If you embed version numbers in the Redis cache key, explain how you avoid a DB lookup
to obtain categoryId before reading the cache.

Provide TypeScript for ProductsService.getById including envelope validation via MGET.
```

---

## 6. Biggest Architectural / Logical Mistake — and Correction

**Mistake:** For Scenario B, AI proposed storing product/category **version stamps inside the Redis cache key** (e.g. `prod:{id}:p{pv}:c{cv}`). That forced a **database lookup on every request** to resolve `categoryId` before the cache could be read—defeating caching on the system's hottest endpoint.

**How I noticed it:** k6 load test on `GET /products/:id` at ~500 RPS showed **p95 latency ~1.4 seconds** with the key-based approach—unacceptable given the low-latency requirement stated in planning.

**Fix:** Single stable key per product (`prod:{id}:detail`) holding a JSON **envelope**: `{ detail, meta: { pv, cv, categoryId } }`. On read: `GET` the envelope, then `MGET` live version counters; if embedded `pv`/`cv` match, return cached detail with **zero DB queries**. Invalidation remains **one `INCR`** per affected scope. Remeasured **p95 ~28 ms** on warm path (median ~1.4 ms). Documented in [ADR.md](./ADR.md) §2.

**Verification:** unit and integration tests for promotion rules; k6 `product-detail.js` and `flash-sale.js`; local Docker + LocalStack pipeline for ingestion.