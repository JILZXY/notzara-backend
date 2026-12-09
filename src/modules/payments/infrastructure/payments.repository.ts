import type { PaymentRequest, Prisma } from "@prisma/client";
import { getAppPrisma } from "@/lib/db";
import type {
  PaymentChannel,
  PaymentRequestDto,
  PaymentRequestStatus,
  PublicPaymentRequestDto,
  ReminderResultDto,
} from "@/modules/payments/domain/schemas";

export interface PreparedPaymentRequestRow {
  outcome: "created" | "reuse_live" | "conflict_unknown";
  payment_request_id: string;
  merchant_id: string;
  contribution_id: string;
  bank_account_id: string;
  pey_bank_account_id: string | null;
  channel: PaymentChannel;
  amount_centavos: bigint;
  num_ref: string;
  expiration_seconds: number;
  concept: string;
  payer_phone_e164: string | null;
  status: PaymentRequestStatus;
  qr_string: string | null;
  payment_url: string | null;
  expires_at: Date;
  requested_at: Date | null;
  unknown_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

export interface RawPaymentRequestRow {
  id: string;
  merchant_id: string;
  contribution_id: string;
  bank_account_id: string;
  channel: PaymentChannel;
  amount_centavos: bigint;
  num_ref: string;
  expiration_seconds: number;
  status: PaymentRequestStatus;
  qr_string: string | null;
  payment_url: string | null;
  expires_at: Date;
  requested_at: Date | null;
  unknown_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

export function mapPaymentRequestToDto(row: PaymentRequest | RawPaymentRequestRow): PaymentRequestDto {
  const isPrismaModel = "amountCentavos" in row;
  if (isPrismaModel) {
    return {
      id: row.id,
      merchant_id: row.merchantId,
      contribution_id: row.contributionId,
      bank_account_id: row.bankAccountId,
      channel: row.channel,
      amount_centavos: Number(row.amountCentavos),
      num_ref: row.numRef,
      expiration_seconds: row.expirationSeconds,
      status: row.status,
      qr_string: row.qrString,
      payment_url: row.paymentUrl,
      expires_at: row.expiresAt.toISOString(),
      requested_at: row.requestedAt ? row.requestedAt.toISOString() : null,
      unknown_reason: row.unknownReason,
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    };
  }

  return {
    id: row.id,
    merchant_id: row.merchant_id,
    contribution_id: row.contribution_id,
    bank_account_id: row.bank_account_id,
    channel: row.channel,
    amount_centavos: Number(row.amount_centavos),
    num_ref: row.num_ref,
    expiration_seconds: row.expiration_seconds,
    status: row.status,
    qr_string: row.qr_string,
    payment_url: row.payment_url,
    expires_at: row.expires_at.toISOString(),
    requested_at: row.requested_at ? row.requested_at.toISOString() : null,
    unknown_reason: row.unknown_reason,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export function mapPublicPaymentRequestToDto(
  row: RawPaymentRequestRow | PreparedPaymentRequestRow,
): PublicPaymentRequestDto {
  const id = "payment_request_id" in row ? row.payment_request_id : row.id;
  return {
    id,
    contribution_id: row.contribution_id,
    channel: row.channel,
    amount_centavos: Number(row.amount_centavos),
    num_ref: row.num_ref,
    expiration_seconds: row.expiration_seconds,
    status: row.status,
    qr_string: row.qr_string,
    payment_url: row.payment_url,
    expires_at: row.expires_at.toISOString(),
    requested_at: row.requested_at ? row.requested_at.toISOString() : null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export async function preparePublicPaymentRequest(
  tokenHash: string,
  channel: PaymentChannel,
  expirationSeconds: number,
): Promise<PreparedPaymentRequestRow> {
  const prisma = getAppPrisma();
  const rows = await prisma.$queryRaw<PreparedPaymentRequestRow[]>`
    SELECT *
    FROM app.prepare_payment_request_from_link(
      ${tokenHash},
      ${channel}::app.payment_channel,
      ${expirationSeconds}::int
    )
  `;
  const first = rows[0];
  if (!first) {
    throw new Error("prepare_payment_request_from_link returned no row");
  }
  return first;
}

export async function finalizePublicPaymentRequest(input: {
  tokenHash: string;
  requestId: string;
  outcome: "requested" | "creation_unknown";
  peyResourceId?: string | null;
  qrString?: string | null;
  paymentUrl?: string | null;
  expiresAt?: Date | null;
  unknownReason?: string | null;
}): Promise<RawPaymentRequestRow> {
  const prisma = getAppPrisma();
  const rows = await prisma.$queryRaw<RawPaymentRequestRow[]>`
    SELECT
      id,
      merchant_id,
      contribution_id,
      bank_account_id,
      channel::text AS channel,
      amount_centavos,
      num_ref,
      expiration_seconds,
      status::text AS status,
      qr_string,
      payment_url,
      expires_at,
      requested_at,
      unknown_reason,
      created_at,
      updated_at
    FROM app.finalize_payment_request_from_link(
      ${input.tokenHash},
      ${input.requestId}::uuid,
      ${input.outcome},
      ${input.peyResourceId ?? null},
      ${input.qrString ?? null},
      ${input.paymentUrl ?? null},
      ${input.expiresAt ?? null}::timestamptz,
      ${input.unknownReason ?? "timeout"}
    )
  `;
  const first = rows[0];
  if (!first) {
    throw new Error("finalize_payment_request_from_link returned no row");
  }
  return first;
}

export async function prepareMerchantPaymentRequest(
  tx: Prisma.TransactionClient,
  contributionId: string,
  channel: PaymentChannel,
  expirationSeconds: number,
): Promise<PreparedPaymentRequestRow> {
  const rows = await tx.$queryRaw<PreparedPaymentRequestRow[]>`
    SELECT *
    FROM app.prepare_merchant_payment_request(
      ${contributionId}::uuid,
      ${channel}::app.payment_channel,
      ${expirationSeconds}::int
    )
  `;
  const first = rows[0];
  if (!first) {
    throw new Error("prepare_merchant_payment_request returned no row");
  }
  return first;
}

export async function markMerchantRequestRequested(
  tx: Prisma.TransactionClient,
  input: {
    requestId: string;
    peyResourceId: string;
    qrString: string | null;
    paymentUrl: string | null;
    expiresAt: Date | null;
  },
): Promise<RawPaymentRequestRow> {
  const rows = await tx.$queryRaw<RawPaymentRequestRow[]>`
    SELECT
      id,
      merchant_id,
      contribution_id,
      bank_account_id,
      channel::text AS channel,
      amount_centavos,
      num_ref,
      expiration_seconds,
      status::text AS status,
      qr_string,
      payment_url,
      expires_at,
      requested_at,
      unknown_reason,
      created_at,
      updated_at
    FROM app.mark_request_requested(
      ${input.requestId}::uuid,
      ${input.peyResourceId},
      ${input.qrString},
      ${input.paymentUrl},
      ${input.expiresAt}::timestamptz
    )
  `;
  const first = rows[0];
  if (!first) {
    throw new Error("mark_request_requested returned no row");
  }
  return first;
}

export async function markMerchantRequestUnknown(
  tx: Prisma.TransactionClient,
  requestId: string,
  reason = "timeout",
): Promise<RawPaymentRequestRow> {
  const rows = await tx.$queryRaw<RawPaymentRequestRow[]>`
    SELECT
      id,
      merchant_id,
      contribution_id,
      bank_account_id,
      channel::text AS channel,
      amount_centavos,
      num_ref,
      expiration_seconds,
      status::text AS status,
      qr_string,
      payment_url,
      expires_at,
      requested_at,
      unknown_reason,
      created_at,
      updated_at
    FROM app.mark_request_unknown(
      ${requestId}::uuid,
      ${reason}
    )
  `;
  const first = rows[0];
  if (!first) {
    throw new Error("mark_request_unknown returned no row");
  }
  return first;
}

export async function listContributionPaymentRequests(
  tx: Prisma.TransactionClient,
  merchantId: string,
  contributionId: string,
): Promise<PaymentRequestDto[]> {
  const rows = await tx.paymentRequest.findMany({
    where: {
      merchantId,
      contributionId,
    },
    orderBy: [{ createdAt: "desc" }],
  });
  return rows.map((row) => mapPaymentRequestToDto(row));
}

export async function recordContributionReminder(
  tx: Prisma.TransactionClient,
  contributionId: string,
): Promise<ReminderResultDto> {
  const rows = await tx.$queryRaw<
    Array<{
      contribution_id: string;
      reminder_count: number;
      remaining_reminders: number;
      last_reminded_at: Date;
      outbox_id: string;
    }>
  >`
    SELECT *
    FROM app.record_contribution_reminder(${contributionId}::uuid)
  `;
  const first = rows[0];
  if (!first) {
    throw new Error("record_contribution_reminder returned no row");
  }
  return {
    contribution_id: first.contribution_id,
    reminder_count: Number(first.reminder_count),
    remaining_reminders: Number(first.remaining_reminders),
    last_reminded_at: first.last_reminded_at.toISOString(),
    outbox_id: first.outbox_id,
  };
}

export interface MerchantPaymentRequestReconcileRecord {
  dto: PaymentRequestDto;
  peyResourceId: string | null;
  peyBankAccountId: string;
  concept: string;
}

export async function listMerchantUnknownPaymentRequests(
  tx: Prisma.TransactionClient,
  merchantId: string,
): Promise<PaymentRequestDto[]> {
  const rows = await tx.paymentRequest.findMany({
    where: {
      merchantId,
      status: "creation_unknown",
    },
    orderBy: [{ createdAt: "asc" }],
    take: 100,
  });
  return rows.map((row) => mapPaymentRequestToDto(row));
}

export async function findMerchantPaymentRequestForReconcile(
  tx: Prisma.TransactionClient,
  merchantId: string,
  paymentRequestId: string,
): Promise<MerchantPaymentRequestReconcileRecord | null> {
  const row = await tx.paymentRequest.findFirst({
    where: {
      id: paymentRequestId,
      merchantId,
    },
    include: {
      bankAccount: {
        select: {
          peyBankAccountId: true,
        },
      },
      contribution: {
        select: {
          concept: true,
        },
      },
    },
  });
  if (!row) {
    return null;
  }
  return {
    dto: mapPaymentRequestToDto(row),
    peyResourceId: row.peyResourceId,
    peyBankAccountId: row.bankAccount.peyBankAccountId,
    concept: row.contribution.concept,
  };
}

export async function findMerchantPaymentRequestById(
  tx: Prisma.TransactionClient,
  merchantId: string,
  paymentRequestId: string,
): Promise<PaymentRequestDto | null> {
  const row = await tx.paymentRequest.findFirst({
    where: {
      id: paymentRequestId,
      merchantId,
    },
  });
  return row ? mapPaymentRequestToDto(row) : null;
}

export async function cancelUnknownMerchantPaymentRequest(
  tx: Prisma.TransactionClient,
  requestId: string,
  reason = "not_found_at_provider",
): Promise<RawPaymentRequestRow> {
  const rows = await tx.$queryRaw<RawPaymentRequestRow[]>`
    SELECT
      id,
      merchant_id,
      contribution_id,
      bank_account_id,
      channel::text AS channel,
      amount_centavos,
      num_ref,
      expiration_seconds,
      status::text AS status,
      qr_string,
      payment_url,
      expires_at,
      requested_at,
      unknown_reason,
      created_at,
      updated_at
    FROM app.reconcile_unknown_request_cancel(
      ${requestId}::uuid,
      ${reason}
    )
  `;
  const first = rows[0];
  if (!first) {
    throw new Error("reconcile_unknown_request_cancel returned no row");
  }
  return first;
}
