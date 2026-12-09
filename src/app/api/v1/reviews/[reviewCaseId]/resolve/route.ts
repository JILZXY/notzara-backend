import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import { resolveMerchantReview } from "@/modules/reviews/application/reviews.service";
import { resolveReviewSchema, reviewCaseDtoSchema } from "@/modules/reviews/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ reviewCaseId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { reviewCaseId } = await context.params;
    const validId = parseUuidParam(reviewCaseId, "reviewCaseId");

    const rawBody = await parseJsonBody(request);
    const input = resolveReviewSchema.parse(rawBody);
    const resolved = await resolveMerchantReview(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
      input,
    );

    return jsonDtoResponse(reviewCaseDtoSchema, resolved, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "X-Trace-Id": ctx.traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
