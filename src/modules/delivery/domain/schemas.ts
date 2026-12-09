import { z } from "zod";
import {
  isoDateTimeSchema,
  nullableIsoDateTimeSchema,
  nullableUuidSchema,
  uuidSchema,
} from "@/lib/http/dto-primitives";
import { purchaseStatusSchema } from "@/modules/purchases/domain/schemas";

export const registerDeliverySchema = z
  .object({
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .strict()
  .default({});

export type RegisterDeliveryInput = z.infer<typeof registerDeliverySchema>;

export const solidaryUnitStatusSchema = z.enum(["available", "redeemed", "void"]);
export type SolidaryUnitStatus = z.infer<typeof solidaryUnitStatusSchema>;

export const redeemSolidaryUnitSchema = z
  .object({
    code: z.string().trim().min(1).max(64),
  })
  .strict();

export type RedeemSolidaryUnitInput = z.infer<typeof redeemSolidaryUnitSchema>;

export const voidSolidaryUnitSchema = z
  .object({
    reason: z.string().trim().min(1).max(240).optional(),
  })
  .strict()
  .default({});

export type VoidSolidaryUnitInput = z.infer<typeof voidSolidaryUnitSchema>;

export const deliveryDtoSchema = z
  .object({
    id: uuidSchema,
    merchant_id: uuidSchema,
    purchase_id: uuidSchema,
    delivered_by_member_id: uuidSchema,
    notes: z.string().nullable(),
    delivered_at: isoDateTimeSchema,
    created_at: isoDateTimeSchema,
  })
  .strict();

export const registerDeliveryResultDtoSchema = z
  .object({
    delivery: deliveryDtoSchema,
    purchase_status: purchaseStatusSchema,
    created: z.boolean(),
  })
  .strict();

export const solidaryUnitDtoSchema = z
  .object({
    id: uuidSchema,
    merchant_id: uuidSchema,
    purchase_id: uuidSchema,
    code: z.string().min(1),
    status: solidaryUnitStatusSchema,
    redeemed_by_member_id: nullableUuidSchema,
    redeemed_at: nullableIsoDateTimeSchema,
    voided_at: nullableIsoDateTimeSchema,
    created_at: isoDateTimeSchema,
    updated_at: isoDateTimeSchema,
  })
  .strict();

export type DeliveryDto = z.infer<typeof deliveryDtoSchema>;
export type RegisterDeliveryResultDto = z.infer<typeof registerDeliveryResultDtoSchema>;
export type SolidaryUnitDto = z.infer<typeof solidaryUnitDtoSchema>;
