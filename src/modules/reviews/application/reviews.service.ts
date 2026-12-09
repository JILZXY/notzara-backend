import { withTenant } from "@/lib/db";
import type { PaginationParams } from "@/lib/http/pagination";
import { NotFoundError } from "@/lib/http/problem";
import type {
  ResolveReviewInput,
  ReviewCaseDto,
  ReviewReason,
  ReviewStatus,
} from "@/modules/reviews/domain/schemas";
import {
  callResolveReview,
  findReviewCaseById,
  listReviewCases,
} from "@/modules/reviews/infrastructure/reviews.repository";

export async function listMerchantReviews(
  ctx: { userId: string; merchantId: string },
  pagination: PaginationParams,
  filters?: { status?: ReviewStatus; reason?: ReviewReason },
): Promise<{ items: ReviewCaseDto[]; next_cursor: string | null }> {
  return withTenant(ctx, async (tx) =>
    listReviewCases(tx, ctx.merchantId, pagination, filters),
  );
}

export async function getMerchantReview(
  ctx: { userId: string; merchantId: string },
  reviewCaseId: string,
): Promise<ReviewCaseDto> {
  return withTenant(ctx, async (tx) => {
    const found = await findReviewCaseById(tx, ctx.merchantId, reviewCaseId);
    if (!found) {
      throw new NotFoundError("Review case not found");
    }
    return found;
  });
}

export async function resolveMerchantReview(
  ctx: { userId: string; merchantId: string },
  reviewCaseId: string,
  input: ResolveReviewInput,
): Promise<ReviewCaseDto> {
  return withTenant(ctx, async (tx) =>
    callResolveReview(tx, reviewCaseId, input.resolution, input.note),
  );
}
