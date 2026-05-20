export type PromotionScope = 'product' | 'category';
export type PromotionDiscountType = 'percentage' | 'fixed';
export type PromotionStatus = 'active' | 'cancelled';

export const PROMOTION_PRIORITY = {
  product: 2,
  category: 1,
} as const satisfies Record<PromotionScope, number>;
