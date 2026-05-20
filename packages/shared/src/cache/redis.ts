import { Redis } from 'ioredis';
import { env } from '../env.js';

let client: Redis | undefined;

export function getRedis(): Redis {
  if (client) return client;
  const next = new Redis(env.REDIS_URL, {
    lazyConnect: false,
    maxRetriesPerRequest: 3,
    enableAutoPipelining: true,
    enableOfflineQueue: true,
  });
  client = next;
  return next;
}

export async function closeRedis(): Promise<void> {
  if (client) {
    await client.quit();
    client = undefined;
  }
}

export type { Redis };
