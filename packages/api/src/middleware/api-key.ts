import type { Request, Response, NextFunction } from 'express';
import { env } from '@modaco/shared/env';

export function apiKey() {
  const expected = env.API_KEY;
  return (req: Request, res: Response, next: NextFunction): void => {
    const provided = req.header('x-api-key');
    if (!provided || provided !== expected) {
      res.status(401).json({ error: { code: 'unauthorized', message: 'invalid api key' } });
      return;
    }
    next();
  };
}
