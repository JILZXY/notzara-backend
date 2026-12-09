import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { formatVersionEtag, requireIfMatchVersion } from "@/lib/http/etag";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import { getMerchantPlan, updateMerchantPlan } from "@/modules/plans/application/plans.service";
import { planDtoSchema, updatePlanSchema } from "@/modules/plans/domain/schemas";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ planId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { planId } = await context.params;
    const validId = parseUuidParam(planId, "planId");
    const plan = await getMerchantPlan(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
    );
    return jsonDtoResponse(planDtoSchema, plan, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        ETag: formatVersionEtag(plan.version),
        "X-Trace-Id": ctx.traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ planId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { planId } = await context.params;
    const validId = parseUuidParam(planId, "planId");
    const expectedVersion = requireIfMatchVersion(request);
    const rawBody = await parseJsonBody(request);
    const input = updatePlanSchema.parse(rawBody);
    const plan = await updateMerchantPlan(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
      expectedVersion,
      input,
    );
    return jsonDtoResponse(planDtoSchema, plan, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        ETag: formatVersionEtag(plan.version),
        "X-Trace-Id": ctx.traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
