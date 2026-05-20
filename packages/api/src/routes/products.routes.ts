import { Router } from 'express';
import type { ProductsController } from '../controllers/products.controller.js';
import { apiKey } from '../middleware/api-key.js';

export function productsRouter(controller: ProductsController): Router {
  const router = Router();
  router.get('/', controller.list);
  router.get('/:id', controller.get);
  router.post('/', apiKey(), controller.create);
  return router;
}
