import { z } from "zod";
import {
  isoDateTimeSchema,
  nullableUuidSchema,
  uuidSchema,
} from "@/lib/http/dto-primitives";

export const exportPaymentsQuerySchema = z
  .object({
    period: z
      .string()
      .regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/, "period must match YYYY-MM")
      .optional(),
    from: z
      .string()
      .regex(/^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/, "from must match YYYY-MM-DD")
      .optional(),
    to: z
      .string()
      .regex(/^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$/, "to must match YYYY-MM-DD")
      .optional(),
  })
  .strict();

export type ExportPaymentsQueryInput = z.infer<typeof exportPaymentsQuerySchema>;

export interface PaymentCsvRow {
  payment_tx_id: string;
  confirmed_at: string;
  classification: string;
  amount_centavos: number;
  purchase_id: string | null;
  purchase_kind: string | null;
  purchase_status: string | null;
  contribution_id: string | null;
  sequence_no: number | null;
  concept: string;
}

export const auditChainVerificationDtoSchema = z
  .object({
    valid: z.boolean(),
    total_events: z.number().int().min(0),
    broken_seq: z.number().int().nullable(),
  })
  .strict();

export const operationalHealthDtoSchema = z
  .object({
    merchant_id: uuidSchema,
    open_review_cases: z.number().int().min(0),
    unknown_payment_requests: z.number().int().min(0),
    outbox: z
      .object({
        pending: z.number().int().min(0),
        processing: z.number().int().min(0),
        dead: z.number().int().min(0),
      })
      .strict(),
    webhooks: z
      .object({
        received: z.number().int().min(0),
        unmatched: z.number().int().min(0),
        invalid: z.number().int().min(0),
        failed: z.number().int().min(0),
        pending_purge: z.number().int().min(0),
      })
      .strict(),
    audit_chain: auditChainVerificationDtoSchema,
  })
  .strict();

export const auditEventDtoSchema = z
  .object({
    id: uuidSchema,
    merchant_id: uuidSchema,
    seq: z.number().int().min(1),
    actor_type: z.string().min(1),
    actor_id: nullableUuidSchema,
    action: z.string().min(1),
    entity_type: z.string().min(1),
    entity_id: uuidSchema,
    detail: z.record(z.unknown()),
    prev_hash: z.string().min(1),
    event_hash: z.string().min(1),
    created_at: isoDateTimeSchema,
  })
  .strict();

export type AuditChainVerificationDto = z.infer<typeof auditChainVerificationDtoSchema>;
export type OperationalHealthDto = z.infer<typeof operationalHealthDtoSchema>;
export type AuditEventDto = z.infer<typeof auditEventDtoSchema>;
