import { z } from "zod";
import {
  centavosNonNegativeSchema,
  centavosPositiveSchema,
  isoDateTimeSchema,
  nullableIsoDateTimeSchema,
  nullableUuidSchema,
  uuidSchema,
} from "@/lib/http/dto-primitives";

export const purchaseKindInputSchema = z.enum(["standard", "solidary"]);
export const purchaseKindSchema = z.enum(["standard", "solidary", "installment"]);
export const purchaseStatusSchema = z.enum([
  "open",
  "partial",
  "paid",
  "delivered",
  "cancelled",
  "expired",
  "review",
]);
export const contributionStatusSchema = z.enum(["pending", "paid", "review", "cancelled"]);

export const purchaseItemInputSchema = z
  .object({
    product_id: uuidSchema.optional(),
    product_name: z.string().trim().min(1).max(120).optional(),
    unit_price_centavos: centavosPositiveSchema.optional(),
    quantity: z.number().int().min(1).max(1000).default(1),
  })
  .strict()
  .refine(
    (item) =>
      item.product_id !== undefined ||
      (item.product_name !== undefined && item.unit_price_centavos !== undefined),
    {
      message: "Either product_id or both product_name and unit_price_centavos are required",
    },
  );

export const createPurchaseSchema = z
  .object({
    kind: purchaseKindInputSchema.default("standard"),
    items: z.array(purchaseItemInputSchema).min(1).max(50),
    parts_count: z.number().int().min(1).max(20).default(1),
    beneficiary_person_id: nullableUuidSchema.optional(),
    payer_person_ids: z.array(nullableUuidSchema).optional(),
    concept: z.string().trim().min(1).max(120).optional(),
    expires_in_seconds: z.number().int().min(360).max(604800).default(86400),
  })
  .strict()
  .refine(
    (data) => !data.payer_person_ids || data.payer_person_ids.length <= data.parts_count,
    {
      message: "payer_person_ids cannot exceed parts_count",
      path: ["payer_person_ids"],
    },
  );

export const cancelPurchaseSchema = z
  .object({
    reason: z.string().trim().min(1).max(240).default("cancelled_by_merchant"),
  })
  .strict();

export type CreatePurchaseInput = z.infer<typeof createPurchaseSchema>;
export type CancelPurchaseInput = z.infer<typeof cancelPurchaseSchema>;

export const purchaseItemDtoSchema = z
  .object({
    id: uuidSchema,
    merchant_id: uuidSchema,
    purchase_id: uuidSchema,
    product_id: nullableUuidSchema,
    product_name: z.string().min(1),
    quantity: z.number().int().min(1),
    unit_price_centavos: centavosPositiveSchema,
    line_total_centavos: centavosPositiveSchema,
    created_at: isoDateTimeSchema,
  })
  .strict();

export const purchaseContributionDtoSchema = z
  .object({
    id: uuidSchema,
    merchant_id: uuidSchema,
    purchase_id: uuidSchema,
    payer_person_id: nullableUuidSchema,
    sequence_no: z.number().int().min(1),
    amount_centavos: centavosPositiveSchema,
    concept: z.string().min(1).max(40),
    status: contributionStatusSchema,
    paid_at: nullableIsoDateTimeSchema,
    created_at: isoDateTimeSchema,
    updated_at: isoDateTimeSchema,
  })
  .strict();

const purchaseDtoShape = {
  id: uuidSchema,
  merchant_id: uuidSchema,
  kind: purchaseKindSchema,
  status: purchaseStatusSchema,
  total_centavos: centavosPositiveSchema,
  beneficiary_person_id: nullableUuidSchema,
  subscription_id: nullableUuidSchema,
  period_key: z.string().nullable(),
  idempotency_key: z.string().nullable(),
  concept: z.string().min(1),
  expires_at: isoDateTimeSchema,
  paid_at: nullableIsoDateTimeSchema,
  delivered_at: nullableIsoDateTimeSchema,
  cancelled_at: nullableIsoDateTimeSchema,
  cancel_reason: z.string().nullable(),
  created_at: isoDateTimeSchema,
  updated_at: isoDateTimeSchema,
};

export const purchaseDtoSchema = z.object(purchaseDtoShape).strict();

export const purchaseDetailDtoSchema = z
  .object({
    ...purchaseDtoShape,
    items: z.array(purchaseItemDtoSchema),
    contributions: z.array(purchaseContributionDtoSchema),
  })
  .strict();

export const purchaseProgressDtoSchema = z
  .object({
    purchase_id: uuidSchema,
    merchant_id: uuidSchema,
    kind: purchaseKindSchema,
    status: purchaseStatusSchema,
    total_centavos: centavosPositiveSchema,
    confirmed_centavos: centavosNonNegativeSchema,
    pending_requested_centavos: centavosNonNegativeSchema,
    remaining_centavos: centavosNonNegativeSchema,
    total_contributions: z.number().int().min(0),
    paid_contributions: z.number().int().min(0),
    expires_at: isoDateTimeSchema,
    paid_at: nullableIsoDateTimeSchema,
    delivered_at: nullableIsoDateTimeSchema,
    created_at: isoDateTimeSchema,
    contributions: z.array(purchaseContributionDtoSchema),
  })
  .strict();

export const cancelPurchaseResultDtoSchema = z
  .object({
    purchase_id: uuidSchema,
    status: purchaseStatusSchema,
    review_case_id: nullableUuidSchema,
  })
  .strict();

export type PurchaseItemDto = z.infer<typeof purchaseItemDtoSchema>;
export type PurchaseContributionDto = z.infer<typeof purchaseContributionDtoSchema>;
export type PurchaseDto = z.infer<typeof purchaseDtoSchema>;
export type PurchaseDetailDto = z.infer<typeof purchaseDetailDtoSchema>;
export type PurchaseProgressDto = z.infer<typeof purchaseProgressDtoSchema>;
export type CancelPurchaseResultDto = z.infer<typeof cancelPurchaseResultDtoSchema>;
