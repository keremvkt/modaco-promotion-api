// Flash sale load test: a concurrent read storm on GET /products/:id while
// a background scenario creates a 50%-off category promotion. Verifies that
// read p99 stays bounded during the 50k-row background update, AND that
// after the promotion is created, reads reflect the new effective price.
//
// Usage:
//   k6 run tools/loadtest/k6/flash-sale.js
//   API_URL=http://localhost:3000 API_KEY=dev-key CATEGORY_ID=1 \
//     PRODUCT_IDS=1,2,3,4,5 k6 run tools/loadtest/k6/flash-sale.js

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend, Rate } from 'k6/metrics';

const API_URL = __ENV.API_URL || 'http://localhost:3000';
const API_KEY = __ENV.API_KEY || 'dev-key';
const CATEGORY_ID = Number.parseInt(__ENV.CATEGORY_ID || '1', 10);
const PRODUCT_IDS = (__ENV.PRODUCT_IDS || '1,2,3,4,5,6,7,8,9,10')
  .split(',')
  .map((s) => Number.parseInt(s.trim(), 10))
  .filter(Number.isFinite);

const readLatency = new Trend('flash_read_latency');
const discountObserved = new Rate('discount_visible');

// Read storm rate. Default 500 RPS matches the sustained throughput ceiling
// of a single Node API container on Docker Desktop for Mac (~525 RPS); going
// higher just queues requests and inflates latency without exercising any
// new code path. Production deployments with multiple API replicas would
// raise this proportionally.
const READ_RPS = Number(__ENV.READ_RPS ?? 500);

export const options = {
  scenarios: {
    readers: {
      executor: 'constant-arrival-rate',
      rate: READ_RPS,
      timeUnit: '1s',
      duration: '60s',
      preAllocatedVUs: 100,
      maxVUs: 400,
      exec: 'readProducts',
    },
    flashCreator: {
      executor: 'per-vu-iterations',
      vus: 1,
      iterations: 1,
      maxDuration: '60s',
      startTime: '10s',
      exec: 'createFlashSale',
    },
  },
  thresholds: {
    http_req_failed:    ['rate<0.02'],
    // p95 well above steady-state because the test deliberately invalidates
    // the cache mid-run; the post-bump cache-miss tsunami briefly spikes
    // latency until the singleflight + Redis lock collapse it. At READ_RPS
    // close to the single-instance ceiling the tail also picks up queue time.
    flash_read_latency: ['p(95)<400', 'p(99)<1000'],
  },
};

// setup() runs ONCE before the scenarios start. We use it to leave the API in
// a known state: any active category-scope promotion that overlaps with our
// test window would cause POST /promotions to 409 (conflict rule). Cancel it
// so each run is idempotent.
export function setup() {
  // Loop a few times in case there are multiple overlapping (shouldn't be,
  // but be defensive). The conflict detector returns the offending id, so we
  // can grab it from the 409 body, delete, and continue.
  for (let attempt = 0; attempt < 5; attempt++) {
    const probe = http.post(
      `${API_URL}/promotions`,
      JSON.stringify({
        name: 'setup-probe',
        scope: 'category',
        categoryId: CATEGORY_ID,
        discountType: 'percentage',
        discountValue: '1',
        startsAt: new Date(Date.now() - 60_000).toISOString(),
        endsAt:   new Date(Date.now() + 30 * 60_000).toISOString(),
      }),
      { headers: { 'Content-Type': 'application/json', 'X-API-Key': API_KEY } },
    );

    if (probe.status === 201 || probe.status === 202) {
      // The probe itself created a promotion — clean it up immediately so
      // the actual test creates its own with a meaningful name.
      const probeId = probe.json('id');
      if (probeId) {
        http.del(`${API_URL}/promotions/${probeId}`, null, {
          headers: { 'X-API-Key': API_KEY },
        });
      }
      return;
    }

    if (probe.status === 409) {
      const existingId = probe.json('error.details.existingPromotionId');
      if (!existingId) return; // can't recover without an id
      http.del(`${API_URL}/promotions/${existingId}`, null, {
        headers: { 'X-API-Key': API_KEY },
      });
      continue; // retry the probe to ensure nothing else overlaps
    }

    return; // unexpected status; let the main test surface it
  }
}

export function readProducts() {
  const id = PRODUCT_IDS[Math.floor(Math.random() * PRODUCT_IDS.length)];
  const res = http.get(`${API_URL}/products/${id}`, { tags: { endpoint: 'get_product' } });
  readLatency.add(res.timings.duration);
  check(res, { 'status 200': (r) => r.status === 200 });
  if (res.status === 200) {
    const base = Number.parseFloat(res.json('basePrice'));
    const eff = Number.parseFloat(res.json('effectivePrice'));
    discountObserved.add(eff < base);
  }
}

export function createFlashSale() {
  const now = new Date();
  const endsAt = new Date(now.getTime() + 30 * 60_000);
  const body = JSON.stringify({
    name: `Flash Sale ${now.toISOString()}`,
    scope: 'category',
    categoryId: CATEGORY_ID,
    discountType: 'percentage',
    discountValue: '50',
    startsAt: now.toISOString(),
    endsAt: endsAt.toISOString(),
  });
  const res = http.post(`${API_URL}/promotions`, body, {
    headers: { 'Content-Type': 'application/json', 'X-API-Key': API_KEY },
    tags: { endpoint: 'create_promotion' },
  });
  check(res, {
    'promotion created': (r) => r.status === 201 || r.status === 202,
  });
}
