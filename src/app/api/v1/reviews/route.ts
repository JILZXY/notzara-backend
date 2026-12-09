import { NextResponse } from "next/server";
import { cursorPageSchema, jsonDtoResponse } from "@/lib/http/dto";
import { parseCursorPagination } from "@/lib/http/pagination";
import { createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { requireTenantRequest } from "@/lib/http/request-context";
import { listMerchantReviews } from "@/modules/reviews/application/reviews.service";
import {
  reviewCaseDtoSchema,
  reviewReasonSchema,
  reviewStatusSchema,
} from "@/modules/reviews/domain/schemas";

export const dynamic = "force-dynamic";

const reviewCasePageSchema = cursorPageSchema(reviewCaseDtoSchema);

export async function GET(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const url = new URL(request.url);
    const pagination = parseCursorPagination(url);

    const rawStatus = url.searchParams.get("status");
    const rawReason = url.searchParams.get("reason");
    const status = rawStatus ? reviewStatusSchema.parse(rawStatus) : undefined;
    const reason = rawReason ? reviewReasonSchema.parse(rawReason) : undefined;

    const page = await listMerchantReviews(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      pagination,
      { status, reason },
    );

    return jsonDtoResponse(reviewCasePageSchema, page, {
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
