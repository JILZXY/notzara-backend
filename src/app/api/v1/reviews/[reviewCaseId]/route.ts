import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import { getMerchantReview } from "@/modules/reviews/application/reviews.service";
import { reviewCaseDtoSchema } from "@/modules/reviews/domain/schemas";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ reviewCaseId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { reviewCaseId } = await context.params;
    const validId = parseUuidParam(reviewCaseId, "reviewCaseId");

    const reviewCase = await getMerchantReview(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
    );

    return jsonDtoResponse(reviewCaseDtoSchema, reviewCase, {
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
