import { z } from "zod";
import {
  centavosPositiveSchema,
  isoDateTimeSchema,
  nullableIsoDateTimeSchema,
  nullableUuidSchema,
  uuidSchema,
} from "@/lib/http/dto-primitives";
import { contributionStatusSchema } from "@/modules/purchases/domain/schemas";

export const updateContributionSchema = z
  .object({
    payer_person_id: nullableUuidSchema,
  })
  .strict();

export type UpdateContributionInput = z.infer<typeof updateContributionSchema>;

export const contributionDtoSchema = z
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

export type ContributionDto = z.infer<typeof contributionDtoSchema>;
