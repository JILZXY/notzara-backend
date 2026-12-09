import { z } from "zod";
import { purchaseStatusSchema } from "@/modules/purchases/domain/schemas";

export const webhookAckStatusSchema = z.enum(["processed", "duplicate", "unmatched", "received"]);
export type WebhookAckStatus = z.infer<typeof webhookAckStatusSchema>;

export const paymentTxClassificationSchema = z.enum([
  "applied",
  "excess",
  "orphan",
  "discrepancy",
]);
export type PaymentTxClassification = z.infer<typeof paymentTxClassificationSchema>;

export const webhookAckResponseDtoSchema = z
  .object({
    webhook_id: z.string().min(1),
    status: webhookAckStatusSchema,
    classification: paymentTxClassificationSchema.nullable(),
    purchase_status: purchaseStatusSchema.nullable(),
  })
  .strict();

export type WebhookAckResponseDto = z.infer<typeof webhookAckResponseDtoSchema>;
