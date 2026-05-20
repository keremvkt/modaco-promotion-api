import type { Request, Response, NextFunction } from 'express';
import { v4 as uuid } from 'uuid';

const HEADER = 'x-request-id';

export function requestId() {
  return (req: Request, res: Response, next: NextFunction): void => {
    const incoming = req.header(HEADER);
    const id = incoming && incoming.length <= 80 ? incoming : uuid();
    (req as Request & { id: string }).id = id;
    res.setHeader(HEADER, id);
    next();
  };
}
