import type { Prisma, ReviewCase } from "@prisma/client";
import { encodeCursor, type PaginationParams } from "@/lib/http/pagination";
import type {
  ReviewCaseDto,
  ReviewReason,
  ReviewResolution,
  ReviewStatus,
} from "@/modules/reviews/domain/schemas";

interface RawReviewCaseRow {
  id: string;
  merchant_id: string;
  purchase_id: string | null;
  contribution_id: string | null;
  payment_request_id: string | null;
  payment_tx_id: string | null;
  reason: ReviewReason;
  status: ReviewStatus;
  detail: string;
  resolution: ReviewResolution | null;
  resolution_note: string | null;
  resolved_by_member_id: string | null;
  resolved_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export function mapReviewCaseDto(row: ReviewCase | RawReviewCaseRow): ReviewCaseDto {
  if ("merchantId" in row) {
    return {
      id: row.id,
      merchant_id: row.merchantId,
      purchase_id: row.purchaseId,
      contribution_id: row.contributionId,
      payment_request_id: row.paymentRequestId,
      payment_tx_id: row.paymentTxId,
      reason: row.reason,
      status: row.status,
      detail: row.detail,
      resolution: row.resolution,
      resolution_note: row.resolutionNote,
      resolved_by_member_id: row.resolvedByMemberId,
      resolved_at: row.resolvedAt ? row.resolvedAt.toISOString() : null,
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    };
  }
  return {
    id: row.id,
    merchant_id: row.merchant_id,
    purchase_id: row.purchase_id,
    contribution_id: row.contribution_id,
    payment_request_id: row.payment_request_id,
    payment_tx_id: row.payment_tx_id,
    reason: row.reason,
    status: row.status,
    detail: row.detail,
    resolution: row.resolution,
    resolution_note: row.resolution_note,
    resolved_by_member_id: row.resolved_by_member_id,
    resolved_at: row.resolved_at ? row.resolved_at.toISOString() : null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export async function listReviewCases(
  tx: Prisma.TransactionClient,
  merchantId: string,
  pagination: PaginationParams,
  filters?: { status?: ReviewStatus; reason?: ReviewReason },
): Promise<{ items: ReviewCaseDto[]; next_cursor: string | null }> {
  const takePlusOne = pagination.limit + 1;
  const cursorFilter: Prisma.ReviewCaseWhereInput = pagination.cursor
    ? {
        OR: [
          { createdAt: { lt: pagination.cursor.createdAt } },
          {
            AND: [
              { createdAt: pagination.cursor.createdAt },
              { id: { lt: pagination.cursor.id } },
            ],
          },
        ],
      }
    : {};

  const rows = await tx.reviewCase.findMany({
    where: {
      merchantId,
      ...(filters?.status ? { status: filters.status } : {}),
      ...(filters?.reason ? { reason: filters.reason } : {}),
      ...cursorFilter,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: takePlusOne,
  });

  const hasMore = rows.length > pagination.limit;
  const pageRows = hasMore ? rows.slice(0, pagination.limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];

  return {
    items: pageRows.map((row) => mapReviewCaseDto(row)),
    next_cursor: hasMore && lastRow ? encodeCursor(lastRow.createdAt, lastRow.id) : null,
  };
}

export async function findReviewCaseById(
  tx: Prisma.TransactionClient,
  merchantId: string,
  reviewCaseId: string,
): Promise<ReviewCaseDto | null> {
  const row = await tx.reviewCase.findFirst({
    where: {
      id: reviewCaseId,
      merchantId,
    },
  });
  return row ? mapReviewCaseDto(row) : null;
}

export async function callResolveReview(
  tx: Prisma.TransactionClient,
  reviewCaseId: string,
  resolution: ReviewResolution,
  note: string,
): Promise<ReviewCaseDto> {
  const rows = await tx.$queryRaw<RawReviewCaseRow[]>`
    SELECT
      id,
      merchant_id,
      purchase_id,
      contribution_id,
      payment_request_id,
      payment_tx_id,
      reason::text AS reason,
      status::text AS status,
      detail,
      resolution::text AS resolution,
      resolution_note,
      resolved_by_member_id,
      resolved_at,
      created_at,
      updated_at
    FROM app.resolve_review(
      ${reviewCaseId}::uuid,
      ${resolution}::app.review_resolution,
      ${note}
    )
  `;
  const first = rows[0];
  if (!first) {
    throw new Error("resolve_review returned no rows");
  }
  return mapReviewCaseDto(first);
}
