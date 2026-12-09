import { z } from "zod";
import {
  centavosPositiveSchema,
  isoDateTimeSchema,
  nullableIsoDateTimeSchema,
  uuidSchema,
} from "@/lib/http/dto-primitives";
import { consentPurposeSchema } from "@/modules/people/domain/schemas";
import {
  contributionStatusSchema,
  purchaseKindSchema,
  purchaseStatusSchema,
} from "@/modules/purchases/domain/schemas";

export const createPayerLinkSchema = z
  .object({
    expires_in_seconds: z.number().int().min(360).max(604800).default(86400),
  })
  .strict();

export const publicConsentSchema = z
  .object({
    purpose: consentPurposeSchema,
    policy_version: z.string().trim().min(1).max(64),
    display_name: z.string().trim().min(1).max(120).optional(),
    phone_e164: z
      .string()
      .trim()
      .regex(/^\+[1-9][0-9]{7,14}$/, "Phone must be in E.164 format (+52...)")
      .nullable()
      .optional(),
  })
  .strict();

export type CreatePayerLinkInput = z.infer<typeof createPayerLinkSchema>;
export type PublicConsentInput = z.infer<typeof publicConsentSchema>;

const payerLinkDtoShape = {
  id: uuidSchema,
  merchant_id: uuidSchema,
  contribution_id: uuidSchema,
  expires_at: isoDateTimeSchema,
  revoked_at: nullableIsoDateTimeSchema,
  last_opened_at: nullableIsoDateTimeSchema,
  created_at: isoDateTimeSchema,
};

export const payerLinkDtoSchema = z.object(payerLinkDtoShape).strict();

export const issuedPayerLinkDtoSchema = z
  .object({
    ...payerLinkDtoShape,
    token: z.string().min(1),
    pay_url: z.string().url(),
  })
  .strict();

export const publicPayerLinkViewDtoSchema = z
  .object({
    payer_link_id: uuidSchema,
    merchant_name: z.string().min(1),
    purchase_id: uuidSchema,
    purchase_kind: purchaseKindSchema,
    purchase_status: purchaseStatusSchema,
    purchase_concept: z.string().min(1),
    purchase_expires_at: isoDateTimeSchema,
    contribution_id: uuidSchema,
    contribution_sequence_no: z.number().int().min(1),
    contribution_amount_centavos: centavosPositiveSchema,
    contribution_concept: z.string().min(1),
    contribution_status: contributionStatusSchema,
    contribution_paid_at: nullableIsoDateTimeSchema,
    has_codi_push_consent: z.boolean(),
    link_expires_at: isoDateTimeSchema,
    last_opened_at: nullableIsoDateTimeSchema,
  })
  .strict();

export const publicReceiptDtoSchema = z
  .object({
    receipt_number: z.string().min(1),
    merchant_name: z.string().min(1),
    purchase_id: uuidSchema,
    purchase_concept: z.string().min(1),
    contribution_id: uuidSchema,
    sequence_no: z.number().int().min(1),
    amount_centavos: centavosPositiveSchema,
    paid_at: isoDateTimeSchema,
    confirmed_at: isoDateTimeSchema,
    issued_at: isoDateTimeSchema,
  })
  .strict();

export type PayerLinkDto = z.infer<typeof payerLinkDtoSchema>;
export type IssuedPayerLinkDto = z.infer<typeof issuedPayerLinkDtoSchema>;
export type PublicPayerLinkViewDto = z.infer<typeof publicPayerLinkViewDtoSchema>;
export type PublicReceiptDto = z.infer<typeof publicReceiptDtoSchema>;
