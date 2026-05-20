import { Router } from 'express';
import type { PromotionsController } from '../controllers/promotions.controller.js';
import { apiKey } from '../middleware/api-key.js';

export function promotionsRouter(controller: PromotionsController): Router {
  const router = Router();
  router.use(apiKey());
  router.post('/', controller.create);
  router.delete('/:id', controller.cancel);
  return router;
}
