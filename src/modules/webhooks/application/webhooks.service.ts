import { getWebhookEnv } from "@/lib/env";
import { BadRequestError, ServiceUnavailableError, UnauthorizedError } from "@/lib/http/problem";
import {
  PeyApiError,
  PeyTimeoutError,
  classifyPeyVerificationError,
  getPeyClient,
  parsePeyWebhookPayload,
} from "@/lib/pey";
import {
  StandardWebhookVerificationError,
  verifyStandardWebhook,
} from "@/lib/webhooks/standard-webhooks";
import type { WebhookAckResponseDto } from "@/modules/webhooks/domain/schemas";
import {
  callApplyPaymentEvent,
  callRecordDeferredWebhook,
} from "@/modules/webhooks/infrastructure/webhooks.repository";

export async function handleIncomingPeyWebhook(
  request: Request,
): Promise<{ httpStatus: 200 | 202; body: WebhookAckResponseDto }> {
  const webhookEnv = getWebhookEnv();
  const rawBody = await request.text();

  // Step 1: Verify Standard Webhooks signature over exact raw bytes before touching DB
  let webhookId: string;
  try {
    const verifiedHeaders = verifyStandardWebhook({
      secret: webhookEnv.PEY_WEBHOOK_SECRET,
      headers: request.headers,
      rawBody,
      toleranceSeconds: webhookEnv.WEBHOOK_TOLERANCE_SECONDS,
    });
    webhookId = verifiedHeaders.webhookId;
  } catch (error) {
    if (error instanceof StandardWebhookVerificationError) {
      throw new UnauthorizedError("Invalid webhook signature", "INVALID_WEBHOOK_SIGNATURE");
    }
    throw error;
  }

  // Step 2: Parse Pey payload behind adapter boundary
  let parsed;
  try {
    parsed = parsePeyWebhookPayload(rawBody);
  } catch {
    throw new BadRequestError("Malformed Pey webhook payload", "INVALID_WEBHOOK_PAYLOAD");
  }

  // Non-paid lifecycle notifications are recorded idempotently without applying funds
  if (!parsed.isPaidEvent || !parsed.peyTransactionId || parsed.amountCentavos === null) {
    const recorded = await callRecordDeferredWebhook({
      webhookId,
      eventType: parsed.eventType,
      peyResourceId: parsed.peyResourceId,
      peyTransactionId: parsed.peyTransactionId,
      status: "processed",
      rawPayload: parsed.rawPayload,
    });
    return {
      httpStatus: 200,
      body: {
        webhook_id: webhookId,
        status: recorded.already_exists ? "duplicate" : "processed",
        classification: null,
        purchase_status: null,
      },
    };
  }

  // Step 3: Verify transaction directly with Pey OUTSIDE any database transaction
  const peyClient = getPeyClient();
  let verifiedTx;
  try {
    verifiedTx = await peyClient.verifyTransaction(parsed.peyTransactionId, {
      source: "webhook",
      hint: {
        peyResourceId: parsed.peyResourceId,
        bankAccountId: parsed.bankAccountId,
        amountCentavos: parsed.amountCentavos,
        numRef: parsed.numRef,
        confirmedAt: parsed.confirmedAt,
      },
    });
  } catch (error) {
    const failure = classifyPeyVerificationError(error);
    const deferred = await callRecordDeferredWebhook({
      webhookId,
      eventType: parsed.eventType,
      peyResourceId: parsed.peyResourceId,
      peyTransactionId: parsed.peyTransactionId,
      status: "received",
      rawPayload: parsed.rawPayload,
      nextRetrySeconds: 2,
    });

    const peyRequestId =
      error instanceof PeyTimeoutError || error instanceof PeyApiError ? error.requestId : null;
    console.warn("pey.webhook.verify_deferred", {
      webhookId,
      peyTransactionId: parsed.peyTransactionId,
      failure,
      statusCode: error instanceof PeyApiError ? error.statusCode : null,
      providerCode: error instanceof PeyApiError ? error.providerCode : null,
      peyRequestId,
    });

    if (failure === "transient") {
      return {
        httpStatus: 202,
        body: {
          webhook_id: webhookId,
          status: deferred.webhook_status,
          classification: null,
          purchase_status: null,
        },
      };
    }

    throw new ServiceUnavailableError(
      "Pey could not confirm the transaction; the webhook was stored for reprocessing",
      failure === "not_found" ? "PEY_TRANSACTION_NOT_FOUND" : "PEY_VERIFICATION_REJECTED",
    );
  }

  if (verifiedTx.status !== "paid") {
    const pending = await callRecordDeferredWebhook({
      webhookId,
      eventType: parsed.eventType,
      peyResourceId: parsed.peyResourceId ?? verifiedTx.peyResourceId,
      peyTransactionId: verifiedTx.peyTransactionId,
      status: "received",
      rawPayload: parsed.rawPayload,
      nextRetrySeconds: 2,
    });
    return {
      httpStatus: 202,
      body: {
        webhook_id: webhookId,
        status: pending.webhook_status,
        classification: null,
        purchase_status: null,
      },
    };
  }

  // Step 4: Apply verified facts inside short notzara_system DB function transaction
  const applied = await callApplyPaymentEvent({
    webhookId,
    eventType: parsed.eventType,
    peyResourceId: parsed.peyResourceId ?? verifiedTx.peyResourceId,
    peyTransactionId: verifiedTx.peyTransactionId,
    amountCentavos: verifiedTx.amountCentavos ?? parsed.amountCentavos,
    numRef: verifiedTx.numRef ?? parsed.numRef,
    peyBankAccountId: verifiedTx.bankAccountId ?? parsed.bankAccountId,
    rawPayload: parsed.rawPayload,
    confirmedAt: verifiedTx.confirmedAt ?? parsed.confirmedAt,
  });

  return {
    httpStatus: 200,
    body: {
      webhook_id: webhookId,
      status: applied.webhook_status,
      classification: applied.classification,
      purchase_status: applied.purchase_status,
    },
  };
}
