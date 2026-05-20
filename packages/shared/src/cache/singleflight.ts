import type { Redis } from 'ioredis';

// Per-key in-process coalescing: multiple concurrent calls for the same key
// share a single backing promise. This is the hot-path stampede shield;
// the Redis lock below is the secondary shield across multiple instances.
const inflight = new Map<string, Promise<unknown>>();

export async function singleflight<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = (async () => {
    try {
      return await fn();
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, promise);
  return promise;
}

// Cross-instance lock backed by Redis. Loser sleeps briefly and re-reads cache.
// Use only when the cost of a DB miss-storm is much higher than the small
// extra latency for losers — i.e., GET /products/:id hot path.
export async function tryAcquireLock(
  redis: Redis,
  key: string,
  ttlSeconds: number,
): Promise<boolean> {
  const result = await redis.set(key, '1', 'EX', ttlSeconds, 'NX');
  return result === 'OK';
}

export async function releaseLock(redis: Redis, key: string): Promise<void> {
  await redis.del(key);
}
