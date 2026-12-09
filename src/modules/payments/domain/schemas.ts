import { z } from "zod";
import {
  centavosPositiveSchema,
  isoDateTimeSchema,
  nullableIsoDateTimeSchema,
  uuidSchema,
} from "@/lib/http/dto-primitives";
import { paymentTxClassificationSchema } from "@/modules/webhooks/domain/schemas";

export const createPaymentChannelSchema = z.enum(["qr", "push"]);
export type CreatePaymentChannel = z.infer<typeof createPaymentChannelSchema>;

export const paymentChannelSchema = z.enum(["qr", "push", "link"]);
export type PaymentChannel = z.infer<typeof paymentChannelSchema>;

export const paymentRequestStatusSchema = z.enum([
  "pending",
  "requested",
  "creation_unknown",
  "paid",
  "expired",
  "review",
  "cancelled",
]);
export type PaymentRequestStatus = z.infer<typeof paymentRequestStatusSchema>;

export const createPaymentRequestSchema = z
  .object({
    channel: createPaymentChannelSchema.default("qr"),
    expiration_seconds: z
      .number()
      .int()
      .refine((value) => value === 0 || value >= 360, {
        message: "expiration_seconds must be 0 or at least 360 seconds",
      })
      .default(600),
  })
  .strict()
  .default({
    channel: "qr",
    expiration_seconds: 600,
  });

export type CreatePaymentRequestInput = z.infer<typeof createPaymentRequestSchema>;

export const paymentRequestDtoSchema = z
  .object({
    id: uuidSchema,
    merchant_id: uuidSchema,
    contribution_id: uuidSchema,
    bank_account_id: uuidSchema,
    channel: paymentChannelSchema,
    amount_centavos: centavosPositiveSchema,
    num_ref: z.string().regex(/^[0-9]{1,7}$/),
    expiration_seconds: z.number().int().min(0),
    status: paymentRequestStatusSchema,
    qr_string: z.string().nullable(),
    payment_url: z.string().nullable(),
    expires_at: isoDateTimeSchema,
    requested_at: nullableIsoDateTimeSchema,
    unknown_reason: z.string().nullable(),
    created_at: isoDateTimeSchema,
    updated_at: isoDateTimeSchema,
  })
  .strict();

export const publicPaymentRequestDtoSchema = z
  .object({
    id: uuidSchema,
    contribution_id: uuidSchema,
    channel: paymentChannelSchema,
    amount_centavos: centavosPositiveSchema,
    num_ref: z.string().regex(/^[0-9]{1,7}$/),
    expiration_seconds: z.number().int().min(0),
    status: paymentRequestStatusSchema,
    qr_string: z.string().nullable(),
    payment_url: z.string().nullable(),
    expires_at: isoDateTimeSchema,
    requested_at: nullableIsoDateTimeSchema,
    created_at: isoDateTimeSchema,
    updated_at: isoDateTimeSchema,
  })
  .strict();

export const reminderResultDtoSchema = z
  .object({
    contribution_id: uuidSchema,
    reminder_count: z.number().int().min(1).max(3),
    remaining_reminders: z.number().int().min(0).max(2),
    last_reminded_at: isoDateTimeSchema,
    outbox_id: uuidSchema,
  })
  .strict();

export const reconcileOutcomeSchema = z.enum([
  "requested",
  "paid",
  "cancelled",
  "still_unknown",
  "already_final",
]);
export type ReconcileOutcome = z.infer<typeof reconcileOutcomeSchema>;

export const reconcilePaymentRequestResultDtoSchema = z
  .object({
    outcome: reconcileOutcomeSchema,
    payment_request: paymentRequestDtoSchema,
    classification: paymentTxClassificationSchema.nullable(),
  })
  .strict();

export type PaymentRequestDto = z.infer<typeof paymentRequestDtoSchema>;
export type PublicPaymentRequestDto = z.infer<typeof publicPaymentRequestDtoSchema>;
export type ReminderResultDto = z.infer<typeof reminderResultDtoSchema>;
export type ReconcilePaymentRequestResultDto = z.infer<
  typeof reconcilePaymentRequestResultDtoSchema
>;
