import type { Pool } from "pg";
import { processOutboxBatch, type OutboxBatchStats } from "./outbox";
import {
  PeyApiError,
  PeyTimeoutError,
  parsePeyWebhookPayload,
  type PeyClient,
} from "../lib/pey";

interface UnknownRequestRow {
  id: string;
  merchant_id: string;
  contribution_id: string;
  bank_account_id: string;
  pey_bank_account_id: string;
  channel: string;
  amount_centavos: string | number;
  num_ref: string;
  concept: string;
  expiration_seconds: number;
  status: string;
  unknown_reason: string | null;
  expires_at: Date;
  created_at: Date;
}

interface RetryableWebhookRow {
  id: string;
  webhook_id: string;
  event_type: string;
  pey_resource_id: string | null;
  pey_transaction_id: string | null;
  status: string;
  raw_payload: Record<string, unknown>;
  retry_count: number;
  received_at: Date;
}

export interface ReconciliationCycleStats {
  outbox: OutboxBatchStats;
  unknownChecked: number;
  unknownResolved: number;
  webhooksRetried: number;
  webhooksProcessed: number;
  expiredRequests: number;
  expiredPurchases: number;
  reviewPurchases: number;
  installmentsGenerated: number;
  payloadsPurged: number;
}

/**
 * Runs one full worker cycle strictly via `notzara_system` functions:
 * outbox dispatch (SKIP LOCKED), creation_unknown reconciliation (never creates charges),
 * deferred/unmatched webhook retry, due expirations, installment generation, and payload purge.
 */
export async function runReconciliationCycle(
  pool: Pool,
  peyClient: PeyClient,
  options: { workerId?: string; retentionDays?: number } = {},
): Promise<ReconciliationCycleStats> {
  const workerId = options.workerId ?? "notzara-worker";
  const retentionDays = options.retentionDays ?? 30;

  const outboxStats = await processOutboxBatch(pool, workerId);

  const stats: ReconciliationCycleStats = {
    outbox: outboxStats,
    unknownChecked: 0,
    unknownResolved: 0,
    webhooksRetried: 0,
    webhooksProcessed: 0,
    expiredRequests: 0,
    expiredPurchases: 0,
    reviewPurchases: 0,
    installmentsGenerated: 0,
    payloadsPurged: 0,
  };

  // 1. Reconcile creation_unknown requests (older than 30s to avoid racing in-flight/manual flows)
  const unknownRes = await pool.query<UnknownRequestRow>(
    "SELECT * FROM app.list_unknown_requests_for_reconciliation($1, $2)",
    [30, 50],
  );

  for (const row of unknownRes.rows) {
    stats.unknownChecked += 1;
    let reconciled;
    try {
      reconciled = await peyClient.reconcileRequest({
        paymentRequestId: row.id,
        bankAccountId: row.pey_bank_account_id,
        amountCentavos: Number(row.amount_centavos),
        numRef: row.num_ref,
        concept: row.concept,
        expirationSeconds: row.expiration_seconds,
      });
    } catch (error) {
      console.warn("worker.reconcile_unknown.error", {
        paymentRequestId: row.id,
        error: error instanceof Error ? error.message : "unknown_error",
      });
      continue;
    }

    if (reconciled.state === "unknown") {
      continue;
    }

    if (reconciled.state === "not_found") {
      await pool.query("SELECT * FROM app.reconcile_unknown_request_cancel($1::uuid, $2)", [
        row.id,
        "not_found_at_provider",
      ]);
      stats.unknownResolved += 1;
      continue;
    }

    if (reconciled.state === "found_requested") {
      await pool.query(
        "SELECT * FROM app.mark_request_requested($1::uuid, $2, $3, $4, $5::timestamptz)",
        [
          row.id,
          reconciled.peyResourceId,
          reconciled.qrString,
          reconciled.paymentUrl,
          reconciled.expiresAt,
        ],
      );
      stats.unknownResolved += 1;
      continue;
    }

    if (reconciled.state === "found_paid") {
      await pool.query(
        "SELECT * FROM app.mark_request_requested($1::uuid, $2, NULL, NULL, NULL)",
        [row.id, reconciled.peyResourceId],
      );
      await pool.query(
        "SELECT * FROM app.apply_payment_event($1, $2, $3, $4, $5::bigint, $6, $7, $8::jsonb, $9::timestamptz)",
        [
          `reconcile:${reconciled.peyTransactionId}`,
          "reconciliation.paid",
          reconciled.peyResourceId,
          reconciled.peyTransactionId,
          String(reconciled.amountCentavos),
          reconciled.numRef,
          reconciled.bankAccountId,
          JSON.stringify({ source: "worker_reconcile", payment_request_id: row.id }),
          reconciled.confirmedAt ?? new Date(),
        ],
      );
      stats.unknownResolved += 1;
    }
  }

  // 2. Reprocess deferred (`received` when Pey verification timed out) or `unmatched` webhooks
  const retryRes = await pool.query<RetryableWebhookRow>(
    "SELECT * FROM app.list_retryable_webhooks($1)",
    [20],
  );

  for (const row of retryRes.rows) {
    stats.webhooksRetried += 1;

    let parsed;
    try {
      parsed = parsePeyWebhookPayload(JSON.stringify(row.raw_payload));
    } catch {
      await pool.query("SELECT app.bump_webhook_retry($1::uuid, $2, $3)", [row.id, 60, 1]);
      continue;
    }

    if (!parsed.isPaidEvent || !parsed.peyTransactionId || parsed.amountCentavos === null) {
      await pool.query("SELECT app.bump_webhook_retry($1::uuid, $2, $3)", [row.id, 60, 1]);
      continue;
    }

    let verifiedTx;
    try {
      verifiedTx = await peyClient.verifyTransaction(parsed.peyTransactionId, {
        source: "reprocess",
        hint: {
          peyResourceId: parsed.peyResourceId,
          bankAccountId: parsed.bankAccountId,
          amountCentavos: parsed.amountCentavos,
          numRef: parsed.numRef,
          confirmedAt: parsed.confirmedAt,
        },
      });
    } catch (error) {
      const isTransient =
        error instanceof PeyTimeoutError ||
        (error instanceof PeyApiError && (error.statusCode >= 500 || error.statusCode === 429));
      if (isTransient) {
        await pool.query("SELECT app.bump_webhook_retry($1::uuid, $2, $3)", [row.id, 2, 12]);
      } else {
        await pool.query("SELECT app.bump_webhook_retry($1::uuid, $2, $3)", [row.id, 60, 1]);
      }
      continue;
    }

    if (verifiedTx.status !== "paid") {
      await pool.query("SELECT app.bump_webhook_retry($1::uuid, $2, $3)", [row.id, 2, 12]);
      continue;
    }

    const applyRes = await pool.query<{ webhook_status: string }>(
      "SELECT webhook_status::text AS webhook_status FROM app.apply_payment_event($1, $2, $3, $4, $5::bigint, $6, $7, $8::jsonb, $9::timestamptz)",
      [
        row.webhook_id,
        row.event_type,
        verifiedTx.peyResourceId ?? parsed.peyResourceId,
        verifiedTx.peyTransactionId,
        String(verifiedTx.amountCentavos ?? parsed.amountCentavos),
        verifiedTx.numRef ?? parsed.numRef,
        verifiedTx.bankAccountId ?? parsed.bankAccountId,
        JSON.stringify(row.raw_payload),
        verifiedTx.confirmedAt ?? parsed.confirmedAt ?? new Date(),
      ],
    );

    const nextStatus = applyRes.rows[0]?.webhook_status;
    if (nextStatus === "unmatched") {
      await pool.query("SELECT app.bump_webhook_retry($1::uuid, $2, $3)", [row.id, 2, 12]);
    } else {
      stats.webhooksProcessed += 1;
    }
  }

  // 3. Expire due payment requests and purchases (RN-13, RN-26)
  const expRes = await pool.query<{
    expired_requests: number;
    expired_purchases: number;
    review_purchases: number;
  }>("SELECT expired_requests, expired_purchases, review_purchases FROM app.expire_due(now())");
  if (expRes.rows[0]) {
    stats.expiredRequests = Number(expRes.rows[0].expired_requests);
    stats.expiredPurchases = Number(expRes.rows[0].expired_purchases);
    stats.reviewPurchases = Number(expRes.rows[0].review_purchases);
  }

  // 4. Generate due installments idempotently for active subscriptions (Mexico City calendar date)
  const instRes = await pool.query<{ created_count: number }>(
    "SELECT app.generate_installments((now() AT TIME ZONE 'America/Mexico_City')::date) AS created_count",
  );
  if (instRes.rows[0]) {
    stats.installmentsGenerated = Number(instRes.rows[0].created_count);
  }

  // 5. Purge raw webhook payloads older than configured retention window
  const purgeRes = await pool.query<{ purged: number }>(
    "SELECT app.purge_webhook_payloads($1::int) AS purged",
    [retentionDays],
  );
  if (purgeRes.rows[0]) {
    stats.payloadsPurged = Number(purgeRes.rows[0].purged);
  }

  return stats;
}
