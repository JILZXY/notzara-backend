import { getSystemPrisma } from "@/lib/db";
import type {
  PaymentTxClassification,
  WebhookAckResponseDto,
  WebhookAckStatus,
} from "@/modules/webhooks/domain/schemas";

export interface ApplyPaymentEventInput {
  webhookId: string;
  eventType: string;
  peyResourceId: string | null;
  peyTransactionId: string;
  amountCentavos: number;
  numRef: string | null;
  peyBankAccountId: string | null;
  rawPayload: Record<string, unknown> | null;
  confirmedAt?: Date | null;
}

export interface ApplyPaymentEventResult {
  webhook_status: WebhookAckStatus;
  classification: PaymentTxClassification | null;
  payment_tx_id: string | null;
  purchase_id: string | null;
  purchase_status: WebhookAckResponseDto["purchase_status"];
}

export async function callApplyPaymentEvent(
  input: ApplyPaymentEventInput,
): Promise<ApplyPaymentEventResult> {
  const systemPrisma = getSystemPrisma();
  const payloadJson = input.rawPayload ? JSON.stringify(input.rawPayload) : null;
  const confirmedAt = input.confirmedAt ?? new Date();

  const rows = await systemPrisma.$queryRaw<ApplyPaymentEventResult[]>`
    SELECT
      webhook_status::text AS webhook_status,
      classification::text AS classification,
      payment_tx_id,
      purchase_id,
      purchase_status::text AS purchase_status
    FROM app.apply_payment_event(
      ${input.webhookId},
      ${input.eventType},
      ${input.peyResourceId},
      ${input.peyTransactionId},
      ${BigInt(input.amountCentavos)},
      ${input.numRef},
      ${input.peyBankAccountId},
      ${payloadJson}::jsonb,
      ${confirmedAt}::timestamptz
    )
  `;

  const first = rows[0];
  if (!first) {
    throw new Error("apply_payment_event returned no rows");
  }
  return first;
}

export async function callRecordDeferredWebhook(input: {
  webhookId: string;
  eventType: string;
  peyResourceId: string | null;
  peyTransactionId: string | null;
  status: "received" | "processed";
  rawPayload: Record<string, unknown>;
  nextRetrySeconds?: number;
}): Promise<{ id: string; webhook_status: WebhookAckStatus; already_exists: boolean }> {
  const systemPrisma = getSystemPrisma();
  const payloadJson = JSON.stringify(input.rawPayload);
  const delaySecs = input.nextRetrySeconds ?? 2;

  const rows = await systemPrisma.$queryRaw<
    Array<{ id: string; webhook_status: WebhookAckStatus; already_exists: boolean }>
  >`
    SELECT id, webhook_status, already_exists
    FROM app.record_deferred_webhook(
      ${input.webhookId},
      ${input.eventType},
      ${input.peyResourceId},
      ${input.peyTransactionId},
      ${input.status}::app.webhook_event_status,
      ${payloadJson}::jsonb,
      ${delaySecs}::int
    )
  `;

  const first = rows[0];
  if (!first) {
    throw new Error("record_deferred_webhook returned no rows");
  }
  return first;
}
