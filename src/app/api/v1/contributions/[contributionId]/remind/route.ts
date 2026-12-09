import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import { remindMerchantContribution } from "@/modules/payments/application/payments.service";
import { reminderResultDtoSchema } from "@/modules/payments/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ contributionId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { contributionId } = await context.params;
    const validId = parseUuidParam(contributionId, "contributionId");
    const result = await remindMerchantContribution(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
    );

    return jsonDtoResponse(reminderResultDtoSchema, result, {
      status: 201,
      headers: {
        "Cache-Control": "no-store",
        "X-Trace-Id": ctx.traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
