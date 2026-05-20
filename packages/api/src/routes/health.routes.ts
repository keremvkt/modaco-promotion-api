import { Router, type Request, type Response } from 'express';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';

export function healthRouter(deps: { pool: Pool; redis: Redis }): Router {
  const router = Router();

  router.get('/health', (_req: Request, res: Response) => {
    res.json({ status: 'ok' });
  });

  router.get('/ready', async (_req: Request, res: Response) => {
    const results = await Promise.allSettled([
      withTimeout(deps.pool.query('SELECT 1'), 200),
      withTimeout(deps.redis.ping(), 200),
    ]);
    const db = results[0]?.status === 'fulfilled';
    const cache = results[1]?.status === 'fulfilled';
    const code = db && cache ? 200 : 503;
    res.status(code).json({ db, cache });
  });

  return router;
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms);
    p.then((v) => {
      clearTimeout(timer);
      resolve(v);
    }).catch((err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}
