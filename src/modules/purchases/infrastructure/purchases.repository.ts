import crypto from "node:crypto";
import type {
  Contribution,
  Prisma,
  Purchase,
  PurchaseItem,
  PurchaseKind,
} from "@prisma/client";
import { buildCursorWhere, toCursorPage, type PaginationParams } from "@/lib/http/pagination";
import type {
  CancelPurchaseResultDto,
  PurchaseContributionDto,
  PurchaseDetailDto,
  PurchaseDto,
  PurchaseItemDto,
  PurchaseProgressDto,
} from "@/modules/purchases/domain/schemas";

interface RawProgressRow {
  purchase_id: string;
  merchant_id: string;
  kind: PurchaseProgressDto["kind"];
  status: PurchaseProgressDto["status"];
  total_centavos: bigint;
  confirmed_centavos: bigint;
  pending_requested_centavos: bigint;
  remaining_centavos: bigint;
  total_contributions: number;
  paid_contributions: number;
  expires_at: Date;
  paid_at: Date | null;
  delivered_at: Date | null;
  created_at: Date;
}

interface RawCancelRow {
  purchase_id: string;
  status: CancelPurchaseResultDto["status"];
  review_case_id: string | null;
}

export function mapPurchaseDto(row: Purchase): PurchaseDto {
  return {
    id: row.id,
    merchant_id: row.merchantId,
    kind: row.kind,
    status: row.status,
    total_centavos: Number(row.totalCentavos),
    beneficiary_person_id: row.beneficiaryPersonId,
    subscription_id: row.subscriptionId,
    period_key: row.periodKey,
    idempotency_key: row.idempotencyKey,
    concept: row.concept,
    expires_at: row.expiresAt.toISOString(),
    paid_at: row.paidAt ? row.paidAt.toISOString() : null,
    delivered_at: row.deliveredAt ? row.deliveredAt.toISOString() : null,
    cancelled_at: row.cancelledAt ? row.cancelledAt.toISOString() : null,
    cancel_reason: row.cancelReason,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function mapPurchaseItemDto(row: PurchaseItem): PurchaseItemDto {
  return {
    id: row.id,
    merchant_id: row.merchantId,
    purchase_id: row.purchaseId,
    product_id: row.productId,
    product_name: row.productName,
    quantity: row.quantity,
    unit_price_centavos: Number(row.unitPriceCentavos),
    line_total_centavos: Number(row.lineTotalCentavos),
    created_at: row.createdAt.toISOString(),
  };
}

export function mapContributionDto(row: Contribution): PurchaseContributionDto {
  return {
    id: row.id,
    merchant_id: row.merchantId,
    purchase_id: row.purchaseId,
    payer_person_id: row.payerPersonId,
    sequence_no: row.sequenceNo,
    amount_centavos: Number(row.amountCentavos),
    concept: row.concept,
    status: row.status,
    paid_at: row.paidAt ? row.paidAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

function mapDetailDto(
  row: Purchase & { items: PurchaseItem[]; contributions: Contribution[] },
): PurchaseDetailDto {
  return {
    ...mapPurchaseDto(row),
    items: row.items.map(mapPurchaseItemDto),
    contributions: row.contributions.map(mapContributionDto),
  };
}

export async function listPurchases(
  tx: Prisma.TransactionClient,
  merchantId: string,
  pagination: PaginationParams,
): Promise<{ items: PurchaseDto[]; next_cursor: string | null }> {
  const rows = await tx.purchase.findMany({
    where: {
      merchantId,
      ...buildCursorWhere(pagination.cursor),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: pagination.limit + 1,
  });

  return toCursorPage(rows, pagination.limit, mapPurchaseDto);
}

export async function findPurchaseByIdempotencyKey(
  tx: Prisma.TransactionClient,
  merchantId: string,
  idempotencyKey: string,
): Promise<PurchaseDetailDto | null> {
  const row = await tx.purchase.findFirst({
    where: { merchantId, idempotencyKey },
    include: {
      items: { orderBy: { createdAt: "asc" } },
      contributions: { orderBy: { sequenceNo: "asc" } },
    },
  });
  return row ? mapDetailDto(row) : null;
}

export async function findPurchaseDetailById(
  tx: Prisma.TransactionClient,
  merchantId: string,
  purchaseId: string,
): Promise<PurchaseDetailDto | null> {
  const row = await tx.purchase.findFirst({
    where: { id: purchaseId, merchantId },
    include: {
      items: { orderBy: { createdAt: "asc" } },
      contributions: { orderBy: { sequenceNo: "asc" } },
    },
  });
  return row ? mapDetailDto(row) : null;
}

export async function createPurchaseAggregate(
  tx: Prisma.TransactionClient,
  input: {
    merchantId: string;
    kind: PurchaseKind;
    totalCentavos: bigint;
    beneficiaryPersonId: string | null;
    idempotencyKey: string;
    concept: string;
    expiresAt: Date;
    createdByMemberId: string;
    items: Array<{
      productId: string | null;
      productName: string;
      quantity: number;
      unitPriceCentavos: bigint;
      lineTotalCentavos: bigint;
    }>;
    contributions: Array<{
      sequenceNo: number;
      payerPersonId: string | null;
      amountCentavos: bigint;
      concept: string;
    }>;
  },
): Promise<PurchaseDetailDto> {
  const purchaseId = crypto.randomUUID();

  await tx.purchase.create({
    data: {
      id: purchaseId,
      merchantId: input.merchantId,
      kind: input.kind,
      totalCentavos: input.totalCentavos,
      beneficiaryPersonId: input.beneficiaryPersonId,
      idempotencyKey: input.idempotencyKey,
      concept: input.concept,
      expiresAt: input.expiresAt,
      createdByMemberId: input.createdByMemberId,
    },
  });

  await tx.purchaseItem.createMany({
    data: input.items.map((item) => ({
      merchantId: input.merchantId,
      purchaseId,
      productId: item.productId,
      productName: item.productName,
      quantity: item.quantity,
      unitPriceCentavos: item.unitPriceCentavos,
      lineTotalCentavos: item.lineTotalCentavos,
    })),
  });

  await tx.contribution.createMany({
    data: input.contributions.map((contrib) => ({
      merchantId: input.merchantId,
      purchaseId,
      payerPersonId: contrib.payerPersonId,
      sequenceNo: contrib.sequenceNo,
      amountCentavos: contrib.amountCentavos,
      concept: contrib.concept,
    })),
  });

  const detail = await findPurchaseDetailById(tx, input.merchantId, purchaseId);
  if (!detail) {
    throw new Error("Created purchase could not be loaded");
  }
  return detail;
}

export async function getPurchaseProgress(
  tx: Prisma.TransactionClient,
  merchantId: string,
  purchaseId: string,
): Promise<PurchaseProgressDto | null> {
  const rows = await tx.$queryRaw<RawProgressRow[]>`
    SELECT
      purchase_id,
      merchant_id,
      kind::text AS kind,
      status::text AS status,
      total_centavos,
      confirmed_centavos,
      pending_requested_centavos,
      remaining_centavos,
      total_contributions,
      paid_contributions,
      expires_at,
      paid_at,
      delivered_at,
      created_at
    FROM app.v_purchase_progress
    WHERE purchase_id = ${purchaseId}::uuid
      AND merchant_id = ${merchantId}::uuid
  `;
  const row = rows[0];
  if (!row) {
    return null;
  }

  const contributions = await tx.contribution.findMany({
    where: { purchaseId, merchantId },
    orderBy: { sequenceNo: "asc" },
  });

  return {
    purchase_id: row.purchase_id,
    merchant_id: row.merchant_id,
    kind: row.kind,
    status: row.status,
    total_centavos: Number(row.total_centavos),
    confirmed_centavos: Number(row.confirmed_centavos),
    pending_requested_centavos: Number(row.pending_requested_centavos),
    remaining_centavos: Number(row.remaining_centavos),
    total_contributions: Number(row.total_contributions),
    paid_contributions: Number(row.paid_contributions),
    expires_at: row.expires_at.toISOString(),
    paid_at: row.paid_at ? row.paid_at.toISOString() : null,
    delivered_at: row.delivered_at ? row.delivered_at.toISOString() : null,
    created_at: row.created_at.toISOString(),
    contributions: contributions.map(mapContributionDto),
  };
}

export async function cancelPurchaseDb(
  tx: Prisma.TransactionClient,
  purchaseId: string,
  reason: string,
): Promise<CancelPurchaseResultDto> {
  const rows = await tx.$queryRaw<RawCancelRow[]>`
    SELECT purchase_id, status::text AS status, review_case_id
    FROM app.cancel_purchase(${purchaseId}::uuid, ${reason})
  `;
  const row = rows[0];
  if (!row) {
    throw new Error("cancel_purchase returned no rows");
  }
  return {
    purchase_id: row.purchase_id,
    status: row.status,
    review_case_id: row.review_case_id,
  };
}
