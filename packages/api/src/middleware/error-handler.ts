import type { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import { getLogger } from '@modaco/shared/logger';

export class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export function notFound() {
  return (_req: Request, res: Response): void => {
    res.status(404).json({ error: { code: 'not_found', message: 'route not found' } });
  };
}

export function errorHandler() {
  const log = getLogger();
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    if (err instanceof ZodError) {
      res.status(400).json({
        error: {
          code: 'validation_error',
          message: 'invalid request',
          details: err.flatten(),
        },
      });
      return;
    }
    if (err instanceof HttpError) {
      res.status(err.status).json({
        error: { code: err.code, message: err.message, details: err.details },
      });
      return;
    }
    log.error({ err, reqId: (req as Request & { id?: string }).id }, 'unhandled error');
    res.status(500).json({ error: { code: 'internal', message: 'internal server error' } });
  };
}
