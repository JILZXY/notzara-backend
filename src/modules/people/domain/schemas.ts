import { z } from "zod";
import {
  isoDateTimeSchema,
  nullableIsoDateTimeSchema,
  uuidSchema,
} from "@/lib/http/dto-primitives";

const phoneE164Schema = z
  .string()
  .trim()
  .regex(/^\+[1-9][0-9]{7,14}$/, "Phone must be in E.164 format (+52...)");

export const consentPurposeSchema = z.enum(["codi_push", "payment_reminder", "recurring_notice"]);
export const consentChannelSchema = z.enum(["payer_link", "web", "in_person"]);

export const createPersonSchema = z
  .object({
    display_name: z.string().trim().min(1).max(120),
    phone_e164: phoneE164Schema.nullable().optional(),
    email: z.string().trim().email().nullable().optional(),
  })
  .strict();

export const updatePersonSchema = z
  .object({
    display_name: z.string().trim().min(1).max(120).optional(),
    phone_e164: phoneE164Schema.nullable().optional(),
    email: z.string().trim().email().nullable().optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.display_name !== undefined || data.phone_e164 !== undefined || data.email !== undefined,
    { message: "At least one field must be provided" },
  );

export const createConsentSchema = z
  .object({
    purpose: consentPurposeSchema,
    channel: consentChannelSchema,
    policy_version: z.string().trim().min(1).max(64),
  })
  .strict();

export type CreatePersonInput = z.infer<typeof createPersonSchema>;
export type UpdatePersonInput = z.infer<typeof updatePersonSchema>;
export type CreateConsentInput = z.infer<typeof createConsentSchema>;

export const personDtoSchema = z
  .object({
    id: uuidSchema,
    merchant_id: uuidSchema,
    display_name: z.string().min(1),
    phone_e164: z.string().nullable(),
    email: z.string().nullable(),
    anonymized_at: nullableIsoDateTimeSchema,
    version: z.number().int().min(1),
    created_at: isoDateTimeSchema,
    updated_at: isoDateTimeSchema,
  })
  .strict();

export const consentDtoSchema = z
  .object({
    id: uuidSchema,
    merchant_id: uuidSchema,
    person_id: uuidSchema,
    purpose: consentPurposeSchema,
    channel: consentChannelSchema,
    policy_version: z.string().min(1),
    granted_at: isoDateTimeSchema,
    revoked_at: nullableIsoDateTimeSchema,
    created_at: isoDateTimeSchema,
  })
  .strict();

export type PersonDto = z.infer<typeof personDtoSchema>;
export type ConsentDto = z.infer<typeof consentDtoSchema>;
