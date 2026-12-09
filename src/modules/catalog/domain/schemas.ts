import { z } from "zod";
import {
  centavosPositiveSchema,
  isoDateTimeSchema,
  uuidSchema,
} from "@/lib/http/dto-primitives";

export const createProductSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).nullable().optional(),
    price_centavos: centavosPositiveSchema,
    is_solidary_eligible: z.boolean().default(false),
    active: z.boolean().default(true),
  })
  .strict();

export const updateProductSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).nullable().optional(),
    price_centavos: centavosPositiveSchema.optional(),
    is_solidary_eligible: z.boolean().optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.name !== undefined ||
      data.description !== undefined ||
      data.price_centavos !== undefined ||
      data.is_solidary_eligible !== undefined ||
      data.active !== undefined,
    { message: "At least one field must be provided" },
  );

export type CreateProductInput = z.infer<typeof createProductSchema>;
export type UpdateProductInput = z.infer<typeof updateProductSchema>;

export const productDtoSchema = z
  .object({
    id: uuidSchema,
    merchant_id: uuidSchema,
    name: z.string().min(1),
    description: z.string().nullable(),
    price_centavos: centavosPositiveSchema,
    is_solidary_eligible: z.boolean(),
    active: z.boolean(),
    version: z.number().int().min(1),
    created_at: isoDateTimeSchema,
    updated_at: isoDateTimeSchema,
  })
  .strict();

export type ProductDto = z.infer<typeof productDtoSchema>;
