import { z } from "zod";
import { isoDateTimeSchema, uuidSchema } from "@/lib/http/dto-primitives";

export const merchantStatusSchema = z.enum(["incomplete", "active", "suspended"]);

export const createMerchantSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    timezone: z.string().trim().min(1).max(64).default("America/Mexico_City"),
  })
  .strict();

export const updateMerchantSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
  })
  .strict()
  .refine((data) => data.name !== undefined || data.timezone !== undefined, {
    message: "At least one of name or timezone must be provided",
  });

export type CreateMerchantInput = z.infer<typeof createMerchantSchema>;
export type UpdateMerchantInput = z.infer<typeof updateMerchantSchema>;

export const merchantDtoSchema = z
  .object({
    id: uuidSchema,
    name: z.string().min(1),
    status: merchantStatusSchema,
    timezone: z.string().min(1),
    created_at: isoDateTimeSchema,
    updated_at: isoDateTimeSchema,
  })
  .strict();

export const createMerchantResponseDtoSchema = z
  .object({
    merchant: merchantDtoSchema,
    member_id: uuidSchema,
  })
  .strict();

export type MerchantDto = z.infer<typeof merchantDtoSchema>;
export type CreateMerchantResponseDto = z.infer<typeof createMerchantResponseDtoSchema>;
