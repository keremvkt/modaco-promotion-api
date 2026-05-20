import express, { type Express, type Request } from 'express';
import { pinoHttp } from 'pino-http';
import type { Pool } from 'pg';
import type { Redis } from 'ioredis';
import { getLogger } from '@modaco/shared/logger';
import { getDb } from '@modaco/shared/db';
import { requestId } from './middleware/request-id.js';
import { errorHandler, notFound } from './middleware/error-handler.js';
import { ProductsService } from './services/products.service.js';
import { PromotionsService } from './services/promotions.service.js';
import { ProductsController } from './controllers/products.controller.js';
import { PromotionsController } from './controllers/promotions.controller.js';
import { productsRouter } from './routes/products.routes.js';
import { promotionsRouter } from './routes/promotions.routes.js';
import { healthRouter } from './routes/health.routes.js';

export interface AppDeps {
  pool: Pool;
  redis: Redis;
}

export function createApp(deps: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  app.use(express.json({ limit: '256kb' }));
  app.use(requestId());
  app.use(
    pinoHttp({
      logger: getLogger(),
      customProps: (req) => ({ reqId: (req as Request & { id?: string }).id }),
    }) as unknown as express.RequestHandler,
  );

  const db = getDb();
  const productsService = new ProductsService(db, deps.redis);
  const promotionsService = new PromotionsService(db, deps.redis);

  app.use('/products', productsRouter(new ProductsController(productsService)));
  app.use('/promotions', promotionsRouter(new PromotionsController(promotionsService)));
  app.use(healthRouter({ pool: deps.pool, redis: deps.redis }));

  app.use(notFound());
  app.use(errorHandler());

  return app;
}
