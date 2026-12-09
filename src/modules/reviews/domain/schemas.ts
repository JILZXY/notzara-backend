import { z } from "zod";
import {
  isoDateTimeSchema,
  nullableIsoDateTimeSchema,
  nullableUuidSchema,
  uuidSchema,
} from "@/lib/http/dto-primitives";

export const reviewReasonSchema = z.enum([
  "excess_payment",
  "discrepancy",
  "orphan_payment",
  "late_payment_closed",
  "cancelled_with_paid",
  "expired_with_paid",
  "creation_unknown_resolved",
]);
export type ReviewReason = z.infer<typeof reviewReasonSchema>;

export const reviewStatusSchema = z.enum(["open", "resolved"]);
export type ReviewStatus = z.infer<typeof reviewStatusSchema>;

export const reviewResolutionSchema = z.enum([
  "accepted_manual",
  "refund_offline",
  "ignored",
  "reconciled",
]);
export type ReviewResolution = z.infer<typeof reviewResolutionSchema>;

export const resolveReviewSchema = z
  .object({
    resolution: reviewResolutionSchema,
    note: z.string().trim().min(1).max(500),
  })
  .strict();

export type ResolveReviewInput = z.infer<typeof resolveReviewSchema>;

export const reviewCaseDtoSchema = z
  .object({
    id: uuidSchema,
    merchant_id: uuidSchema,
    purchase_id: nullableUuidSchema,
    contribution_id: nullableUuidSchema,
    payment_request_id: nullableUuidSchema,
    payment_tx_id: nullableUuidSchema,
    reason: reviewReasonSchema,
    status: reviewStatusSchema,
    detail: z.string(),
    resolution: reviewResolutionSchema.nullable(),
    resolution_note: z.string().nullable(),
    resolved_by_member_id: nullableUuidSchema,
    resolved_at: nullableIsoDateTimeSchema,
    created_at: isoDateTimeSchema,
    updated_at: isoDateTimeSchema,
  })
  .strict();

export type ReviewCaseDto = z.infer<typeof reviewCaseDtoSchema>;
