import { z } from "zod";
import {
  centavosPositiveSchema,
  isoDateTimeSchema,
  nullableIsoDateTimeSchema,
  nullableUuidSchema,
  uuidSchema,
} from "@/lib/http/dto-primitives";
import { purchaseDetailDtoSchema } from "@/modules/purchases/domain/schemas";

export const subscriptionStatusSchema = z.enum(["active", "paused", "cancelled"]);

export const createPlanSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    amount_centavos: centavosPositiveSchema,
    billing_day: z.number().int().min(1).max(28),
    active: z.boolean().default(true),
  })
  .strict();

export const updatePlanSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    amount_centavos: centavosPositiveSchema.optional(),
    billing_day: z.number().int().min(1).max(28).optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.name !== undefined ||
      data.amount_centavos !== undefined ||
      data.billing_day !== undefined ||
      data.active !== undefined,
    { message: "At least one field must be provided" },
  );

export const createSubscriptionSchema = z
  .object({
    plan_id: uuidSchema,
    beneficiary_person_id: uuidSchema,
    payer_person_id: nullableUuidSchema.optional(),
  })
  .strict();

export const updateSubscriptionSchema = z
  .object({
    payer_person_id: nullableUuidSchema.optional(),
    status: subscriptionStatusSchema.optional(),
  })
  .strict()
  .refine((data) => data.payer_person_id !== undefined || data.status !== undefined, {
    message: "At least one of payer_person_id or status must be provided",
  });

export type CreatePlanInput = z.infer<typeof createPlanSchema>;
export type UpdatePlanInput = z.infer<typeof updatePlanSchema>;
export type CreateSubscriptionInput = z.infer<typeof createSubscriptionSchema>;
export type UpdateSubscriptionInput = z.infer<typeof updateSubscriptionSchema>;

export const planDtoSchema = z
  .object({
    id: uuidSchema,
    merchant_id: uuidSchema,
    name: z.string().min(1),
    amount_centavos: centavosPositiveSchema,
    billing_day: z.number().int().min(1).max(28),
    active: z.boolean(),
    version: z.number().int().min(1),
    created_at: isoDateTimeSchema,
    updated_at: isoDateTimeSchema,
  })
  .strict();

export const subscriptionDtoSchema = z
  .object({
    id: uuidSchema,
    merchant_id: uuidSchema,
    plan_id: uuidSchema,
    beneficiary_person_id: uuidSchema,
    payer_person_id: nullableUuidSchema,
    status: subscriptionStatusSchema,
    started_at: isoDateTimeSchema,
    paused_at: nullableIsoDateTimeSchema,
    cancelled_at: nullableIsoDateTimeSchema,
    created_at: isoDateTimeSchema,
    updated_at: isoDateTimeSchema,
  })
  .strict();

export type PlanDto = z.infer<typeof planDtoSchema>;
export type SubscriptionDto = z.infer<typeof subscriptionDtoSchema>;

export const generateSubscriptionInstallmentSchema = z
  .object({
    period_key: z
      .string()
      .regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/, "period_key must match YYYY-MM")
      .optional(),
  })
  .strict()
  .default({});

export type GenerateSubscriptionInstallmentInput = z.infer<
  typeof generateSubscriptionInstallmentSchema
>;

export const generateBatchInstallmentsSchema = z
  .object({
    target_date: z
      .string()
      .regex(/^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/, "target_date must match YYYY-MM-DD")
      .optional(),
  })
  .strict()
  .default({});

export type GenerateBatchInstallmentsInput = z.infer<typeof generateBatchInstallmentsSchema>;

export const generateSubscriptionInstallmentResultDtoSchema = z
  .object({
    purchase: purchaseDetailDtoSchema,
    period_key: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/),
    created: z.boolean(),
  })
  .strict();

export type GenerateSubscriptionInstallmentResultDto = z.infer<
  typeof generateSubscriptionInstallmentResultDtoSchema
>;

export const generateBatchInstallmentsResultDtoSchema = z
  .object({
    created_count: z.number().int().min(0),
    period_key: z.string().regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/),
  })
  .strict();

export type GenerateBatchInstallmentsResultDto = z.infer<
  typeof generateBatchInstallmentsResultDtoSchema
>;
