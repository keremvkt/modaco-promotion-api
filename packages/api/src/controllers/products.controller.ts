import type { Request, Response, NextFunction } from 'express';
import {
  createProductBody,
  listProductsQuery,
  productIdParam,
} from '../validation/schemas.js';
import type { ProductsService } from '../services/products.service.js';

export class ProductsController {
  constructor(private readonly service: ProductsService) {}

  list = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const query = listProductsQuery.parse(req.query);
      const result = await this.service.list({
        categorySlug: query.category,
        cursor: query.cursor,
        limit: query.limit,
        sort: query.sort,
      });
      res.json(result);
    } catch (err) {
      next(err);
    }
  };

  get = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const params = productIdParam.parse(req.params);
      const detail = await this.service.getById(params.id);
      res.json(detail);
    } catch (err) {
      next(err);
    }
  };

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = createProductBody.parse(req.body);
      const created = await this.service.create(body);
      res.status(201).json(created);
    } catch (err) {
      next(err);
    }
  };
}
