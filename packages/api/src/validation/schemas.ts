import { z } from 'zod';

const isoDate = z.string().datetime({ offset: true });

export const listProductsQuery = z.object({
  category: z.string().min(1).max(120).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.enum(['effective_price', '-effective_price']).default('effective_price'),
});
export type ListProductsQuery = z.infer<typeof listProductsQuery>;

export const productIdParam = z.object({
  id: z.coerce.number().int().positive(),
});

export const createProductBody = z.object({
  sku: z.string().min(1).max(64),
  name: z.string().min(1).max(255),
  categoryId: z.number().int().positive(),
  basePrice: z
    .union([z.string(), z.number()])
    .transform((v) => (typeof v === 'number' ? v.toFixed(2) : v))
    .refine((v) => /^-?\d+(\.\d{1,2})?$/.test(v), 'must be a decimal with up to 2 digits'),
  stockQuantity: z.number().int().min(0).default(0),
});
export type CreateProductBody = z.infer<typeof createProductBody>;

export const createPromotionBody = z
  .object({
    name: z.string().min(1).max(255),
    scope: z.enum(['product', 'category']),
    discountType: z.enum(['percentage', 'fixed']),
    discountValue: z
      .union([z.string(), z.number()])
      .transform((v) => (typeof v === 'number' ? v.toFixed(2) : v))
      .refine((v) => /^\d+(\.\d{1,2})?$/.test(v), 'must be positive decimal with up to 2 digits'),
    productId: z.number().int().positive().optional(),
    categoryId: z.number().int().positive().optional(),
    startsAt: isoDate,
    endsAt: isoDate,
  })
  .superRefine((val, ctx) => {
    if (val.scope === 'product' && !val.productId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'productId required for product scope',
        path: ['productId'],
      });
    }
    if (val.scope === 'category' && !val.categoryId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'categoryId required for category scope',
        path: ['categoryId'],
      });
    }
    if (val.scope === 'product' && val.categoryId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'categoryId not allowed for product scope',
        path: ['categoryId'],
      });
    }
    if (val.scope === 'category' && val.productId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'productId not allowed for category scope',
        path: ['productId'],
      });
    }
    if (new Date(val.endsAt).getTime() <= new Date(val.startsAt).getTime()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'endsAt must be after startsAt',
        path: ['endsAt'],
      });
    }
    if (val.discountType === 'percentage') {
      const pct = Number(val.discountValue);
      if (pct <= 0 || pct > 100) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'percentage must be in (0,100]',
          path: ['discountValue'],
        });
      }
    }
  });
export type CreatePromotionBody = z.infer<typeof createPromotionBody>;

export const promotionIdParam = z.object({
  id: z.coerce.number().int().positive(),
});
