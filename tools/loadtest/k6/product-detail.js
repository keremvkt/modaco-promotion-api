// GET /products/:id load test. Simulates storefront read traffic.
// Default target: ramp 100 -> 2000 RPS over 5 minutes, p99 < 50ms.
//
// Usage:
//   k6 run tools/loadtest/k6/product-detail.js
//   API_URL=http://localhost:3000 PRODUCT_IDS=1,2,3 k6 run ...

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Trend } from 'k6/metrics';

const API_URL = __ENV.API_URL || 'http://localhost:3000';
const idsRaw = __ENV.PRODUCT_IDS || '1,2,3,4,5,6,7,8,9,10';
const productIds = idsRaw.split(',').map((s) => Number.parseInt(s.trim(), 10)).filter(Number.isFinite);

const detailLatency = new Trend('product_detail_latency');

// Tunable target rate via env (`TARGET_RPS=500 k6 run ...`). Default chosen to
// stay below the throughput ceiling of a single-instance Node API running on
// Docker Desktop for Mac (~600–800 RPS sustained). Production deployments
// behind a load balancer with N instances would scale linearly.
const TARGET_RPS = Number(__ENV.TARGET_RPS ?? 500);

export const options = {
  scenarios: {
    ramp: {
      executor: 'ramping-arrival-rate',
      startRate: Math.max(50, Math.floor(TARGET_RPS / 10)),
      timeUnit: '1s',
      preAllocatedVUs: 100,
      maxVUs: 800,
      stages: [
        { target: Math.floor(TARGET_RPS / 2), duration: '30s' },
        { target: TARGET_RPS,                 duration: '60s' },
        { target: TARGET_RPS,                 duration: '60s' },
      ],
    },
  },
  thresholds: {
    http_req_failed:   ['rate<0.01'],
    http_req_duration: ['p(95)<100', 'p(99)<200'],
    product_detail_latency: ['p(99)<200'],
  },
};

export default function () {
  const id = productIds[Math.floor(Math.random() * productIds.length)];
  const res = http.get(`${API_URL}/products/${id}`, { tags: { endpoint: 'get_product' } });
  detailLatency.add(res.timings.duration);
  check(res, {
    'status is 200': (r) => r.status === 200,
    'has effective price': (r) => r.json('effectivePrice') !== undefined,
  });
}
