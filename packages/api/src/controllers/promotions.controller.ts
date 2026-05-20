import type { Request, Response, NextFunction } from 'express';
import { createPromotionBody, promotionIdParam } from '../validation/schemas.js';
import type { PromotionsService } from '../services/promotions.service.js';

export class PromotionsController {
  constructor(private readonly service: PromotionsService) {}

  create = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const body = createPromotionBody.parse(req.body);
      const result = await this.service.create(body);
      res.status(result.asyncApplyInFlight ? 202 : 201).json(result);
    } catch (err) {
      next(err);
    }
  };

  cancel = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const params = promotionIdParam.parse(req.params);
      const result = await this.service.cancel(params.id);
      res.json(result);
    } catch (err) {
      next(err);
    }
  };
}
