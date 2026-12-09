import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import { reassignContributionPayer } from "@/modules/contributions/application/contributions.service";
import { contributionDtoSchema, updateContributionSchema } from "@/modules/contributions/domain/schemas";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ contributionId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { contributionId } = await context.params;
    const validId = parseUuidParam(contributionId, "contributionId");
    const rawBody = await parseJsonBody(request);
    const input = updateContributionSchema.parse(rawBody);
    const contribution = await reassignContributionPayer(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
      input,
    );
    return jsonDtoResponse(contributionDtoSchema, contribution, {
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
