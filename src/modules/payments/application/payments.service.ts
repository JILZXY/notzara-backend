import { withTenant } from "@/lib/db";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
  ValidationError,
  extractDbErrorCode,
} from "@/lib/http/problem";
import { PeyApiError, PeyTimeoutError, getPeyClient, normalizeMxPhoneNumber } from "@/lib/pey";
import { findContributionById } from "@/modules/contributions/infrastructure/contributions.repository";
import { hashPayerLinkToken } from "@/modules/payer-links/domain/token";
import type {
  CreatePaymentRequestInput,
  PaymentRequestDto,
  PublicPaymentRequestDto,
  ReconcilePaymentRequestResultDto,
  ReminderResultDto,
} from "@/modules/payments/domain/schemas";
import {
  cancelUnknownMerchantPaymentRequest,
  finalizePublicPaymentRequest,
  findMerchantPaymentRequestById,
  findMerchantPaymentRequestForReconcile,
  listContributionPaymentRequests,
  listMerchantUnknownPaymentRequests,
  mapPaymentRequestToDto,
  mapPublicPaymentRequestToDto,
  markMerchantRequestRequested,
  markMerchantRequestUnknown,
  prepareMerchantPaymentRequest,
  preparePublicPaymentRequest,
  recordContributionReminder,
  type MerchantPaymentRequestReconcileRecord,
  type PreparedPaymentRequestRow,
} from "@/modules/payments/infrastructure/payments.repository";
import { callApplyPaymentEvent } from "@/modules/webhooks/infrastructure/webhooks.repository";

interface PeyCreateOutcome {
  peyResourceId: string;
  qrString: string | null;
  paymentUrl: string | null;
  expiresAt: Date | null;
}

async function callPeyOutsideTransaction(prepared: PreparedPaymentRequestRow): Promise<PeyCreateOutcome> {
  if (!prepared.pey_bank_account_id) {
    throw new ValidationError(
      "Merchant must have an active receiving bank account",
      "ACCOUNT_NOT_ACTIVE",
    );
  }

  const peyClient = getPeyClient();
  const metadata = {
    merchantId: prepared.merchant_id,
    contributionId: prepared.contribution_id,
    paymentRequestId: prepared.payment_request_id,
  };

  if (prepared.channel === "push") {
    if (!prepared.payer_phone_e164) {
      throw new ValidationError(
        "Payer phone_e164 is required for push payment request",
        "PHONE_REQUIRED",
      );
    }
    if (!normalizeMxPhoneNumber(prepared.payer_phone_e164)) {
      throw new ValidationError(
        "Payer phone must be a Mexican number of 10 digits",
        "PHONE_INVALID",
      );
    }
    const pushed = await peyClient.createPush({
      bankAccountId: prepared.pey_bank_account_id,
      amountCentavos: Number(prepared.amount_centavos),
      concept: prepared.concept,
      numRef: prepared.num_ref,
      expirationSeconds: prepared.expiration_seconds,
      phoneE164: prepared.payer_phone_e164,
      metadata,
    });
    return {
      peyResourceId: pushed.peyResourceId,
      qrString: null,
      paymentUrl: pushed.paymentUrl,
      expiresAt: pushed.expiresAt,
    };
  }

  const qr = await peyClient.createQr({
    bankAccountId: prepared.pey_bank_account_id,
    amountCentavos: Number(prepared.amount_centavos),
    concept: prepared.concept,
    numRef: prepared.num_ref,
    expirationSeconds: prepared.expiration_seconds,
    metadata,
  });

  return {
    peyResourceId: qr.peyResourceId,
    qrString: qr.qrString,
    paymentUrl: qr.paymentUrl,
    expiresAt: qr.expiresAt,
  };
}

function unknownReasonFromError(error: unknown): string {
  if (error instanceof PeyTimeoutError) {
    return "timeout";
  }
  if (error instanceof PeyApiError) {
    return `upstream_${error.statusCode}`;
  }
  return "upstream_error";
}

export async function createOrReusePublicPaymentRequest(
  rawToken: string,
  input: CreatePaymentRequestInput,
): Promise<{ paymentRequest: PublicPaymentRequestDto; created: boolean }> {
  const tokenHash = hashPayerLinkToken(rawToken);

  // Transaction 1: validate link/contribution/consent/active account and reserve pending request
  let prepared: PreparedPaymentRequestRow;
  try {
    prepared = await preparePublicPaymentRequest(
      tokenHash,
      input.channel,
      input.expiration_seconds,
    );
  } catch (error) {
    if (extractDbErrorCode(error) === "23505") {
      throw new ConflictError(
        "A live payment request already exists for this contribution",
        "LIVE_REQUEST_EXISTS",
      );
    }
    throw error;
  }

  if (prepared.outcome === "conflict_unknown") {
    throw new ServiceUnavailableError(
      "Previous payment request with Pey has unknown creation state; do not recreate until reconciled",
      "PAYMENT_CREATION_UNKNOWN",
    );
  }

  if (prepared.outcome === "reuse_live") {
    return {
      paymentRequest: mapPublicPaymentRequestToDto(prepared),
      created: false,
    };
  }

  // External HTTP call strictly outside any DB transaction
  let peyOutcome: PeyCreateOutcome;
  try {
    peyOutcome = await callPeyOutsideTransaction(prepared);
  } catch (error) {
    const reason = unknownReasonFromError(error);
    await finalizePublicPaymentRequest({
      tokenHash,
      requestId: prepared.payment_request_id,
      outcome: "creation_unknown",
      unknownReason: reason,
    });

    const requestId =
      error instanceof PeyTimeoutError || error instanceof PeyApiError ? error.requestId : null;
    console.warn("pey.create_payment_request.unknown", {
      paymentRequestId: prepared.payment_request_id,
      reason,
      peyRequestId: requestId,
    });

    throw new ServiceUnavailableError(
      "Payment request outcome with Pey is unknown; do not recreate until reconciled",
      "PAYMENT_CREATION_UNKNOWN",
    );
  }

  // Transaction 2: transition pending -> requested with pey_resource_id & verbatim qrString
  const finalized = await finalizePublicPaymentRequest({
    tokenHash,
    requestId: prepared.payment_request_id,
    outcome: "requested",
    peyResourceId: peyOutcome.peyResourceId,
    qrString: peyOutcome.qrString,
    paymentUrl: peyOutcome.paymentUrl,
    expiresAt: peyOutcome.expiresAt,
  });

  return {
    paymentRequest: mapPublicPaymentRequestToDto(finalized),
    created: true,
  };
}

export async function listMerchantContributionPaymentRequests(
  ctx: { userId: string; merchantId: string },
  contributionId: string,
): Promise<PaymentRequestDto[]> {
  return withTenant(ctx, async (tx) => {
    const found = await findContributionById(tx, ctx.merchantId, contributionId);
    if (!found) {
      throw new NotFoundError("Contribution not found");
    }
    return listContributionPaymentRequests(tx, ctx.merchantId, contributionId);
  });
}

export async function createMerchantContributionPaymentRequest(
  ctx: { userId: string; merchantId: string },
  contributionId: string,
  input: CreatePaymentRequestInput,
): Promise<PaymentRequestDto> {
  // Transaction 1: reserve pending row with tenant RLS & guards
  let prepared: PreparedPaymentRequestRow;
  try {
    prepared = await withTenant(ctx, async (tx) =>
      prepareMerchantPaymentRequest(
        tx,
        contributionId,
        input.channel,
        input.expiration_seconds,
      ),
    );
  } catch (error) {
    if (extractDbErrorCode(error) === "23505") {
      throw new ConflictError(
        "A live payment request already exists for this contribution",
        "LIVE_REQUEST_EXISTS",
      );
    }
    throw error;
  }

  if (prepared.outcome === "conflict_unknown") {
    throw new ServiceUnavailableError(
      "Previous payment request with Pey has unknown creation state; do not recreate until reconciled",
      "PAYMENT_CREATION_UNKNOWN",
    );
  }

  // External HTTP call strictly outside any DB transaction
  let peyOutcome: PeyCreateOutcome;
  try {
    peyOutcome = await callPeyOutsideTransaction(prepared);
  } catch (error) {
    const reason = unknownReasonFromError(error);
    await withTenant(ctx, async (tx) =>
      markMerchantRequestUnknown(tx, prepared.payment_request_id, reason),
    );

    const requestId =
      error instanceof PeyTimeoutError || error instanceof PeyApiError ? error.requestId : null;
    console.warn("pey.create_payment_request.unknown", {
      paymentRequestId: prepared.payment_request_id,
      reason,
      peyRequestId: requestId,
    });

    throw new ServiceUnavailableError(
      "Payment request outcome with Pey is unknown; do not recreate until reconciled",
      "PAYMENT_CREATION_UNKNOWN",
    );
  }

  // Transaction 2: transition pending -> requested
  const finalized = await withTenant(ctx, async (tx) =>
    markMerchantRequestRequested(tx, {
      requestId: prepared.payment_request_id,
      peyResourceId: peyOutcome.peyResourceId,
      qrString: peyOutcome.qrString,
      paymentUrl: peyOutcome.paymentUrl,
      expiresAt: peyOutcome.expiresAt,
    }),
  );

  return mapPaymentRequestToDto(finalized);
}

export async function remindMerchantContribution(
  ctx: { userId: string; merchantId: string },
  contributionId: string,
): Promise<ReminderResultDto> {
  return withTenant(ctx, async (tx) => recordContributionReminder(tx, contributionId));
}

export async function listMerchantUnknownRequests(ctx: {
  userId: string;
  merchantId: string;
}): Promise<PaymentRequestDto[]> {
  return withTenant(ctx, async (tx) => listMerchantUnknownPaymentRequests(tx, ctx.merchantId));
}

export async function reconcileMerchantPaymentRequest(
  ctx: { userId: string; merchantId: string },
  paymentRequestId: string,
): Promise<ReconcilePaymentRequestResultDto> {
  const existing: MerchantPaymentRequestReconcileRecord = await withTenant(
    ctx,
    async (tx, session) => {
      if (session.role !== "owner" && session.role !== "admin") {
        throw new ForbiddenError(
          "Only owner or admin can reconcile unknown payment requests",
          "FORBIDDEN",
        );
      }
      const found = await findMerchantPaymentRequestForReconcile(
        tx,
        ctx.merchantId,
        paymentRequestId,
      );
      if (!found) {
        throw new NotFoundError("Payment request not found");
      }
      return found;
    },
  );

  if (existing.dto.status !== "creation_unknown") {
    return {
      outcome: "already_final",
      payment_request: existing.dto,
      classification: null,
    };
  }

  // Consult Pey strictly OUTSIDE any DB transaction; never create a new charge
  const peyClient = getPeyClient();
  const reconciled = await peyClient.reconcileRequest({
    paymentRequestId: existing.dto.id,
    peyResourceId: existing.peyResourceId,
    bankAccountId: existing.peyBankAccountId,
    amountCentavos: existing.dto.amount_centavos,
    numRef: existing.dto.num_ref,
    concept: existing.concept,
    expirationSeconds: existing.dto.expiration_seconds,
  });

  if (reconciled.state === "unknown") {
    return {
      outcome: "still_unknown",
      payment_request: existing.dto,
      classification: null,
    };
  }

  if (reconciled.state === "not_found") {
    const cancelled = await withTenant(ctx, async (tx) =>
      cancelUnknownMerchantPaymentRequest(tx, paymentRequestId, "not_found_at_provider"),
    );
    return {
      outcome: "cancelled",
      payment_request: mapPaymentRequestToDto(cancelled),
      classification: null,
    };
  }

  if (reconciled.state === "found_requested") {
    const updated = await withTenant(ctx, async (tx) =>
      markMerchantRequestRequested(tx, {
        requestId: paymentRequestId,
        peyResourceId: reconciled.peyResourceId,
        qrString: reconciled.qrString,
        paymentUrl: reconciled.paymentUrl,
        expiresAt: reconciled.expiresAt,
      }),
    );
    return {
      outcome: "requested",
      payment_request: mapPaymentRequestToDto(updated),
      classification: null,
    };
  }

  // found_paid: persist pey_resource_id, then run apply_payment_event under notzara_system
  await withTenant(ctx, async (tx) =>
    markMerchantRequestRequested(tx, {
      requestId: paymentRequestId,
      peyResourceId: reconciled.peyResourceId,
      qrString: null,
      paymentUrl: null,
      expiresAt: null,
    }),
  );

  const applied = await callApplyPaymentEvent({
    webhookId: `reconcile:${reconciled.peyTransactionId}`,
    eventType: "reconciliation.paid",
    peyResourceId: reconciled.peyResourceId,
    peyTransactionId: reconciled.peyTransactionId,
    amountCentavos: reconciled.amountCentavos,
    numRef: reconciled.numRef,
    peyBankAccountId: reconciled.bankAccountId,
    rawPayload: {
      source: "cu17_reconcile",
      payment_request_id: paymentRequestId,
    },
    confirmedAt: reconciled.confirmedAt,
  });

  const refreshed = await withTenant(ctx, async (tx) =>
    findMerchantPaymentRequestById(tx, ctx.merchantId, paymentRequestId),
  );

  return {
    outcome: "paid",
    payment_request: refreshed ?? existing.dto,
    classification: applied.classification,
  };
}
