import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import {
  getMerchantSubscription,
  updateMerchantSubscription,
} from "@/modules/plans/application/plans.service";
import { subscriptionDtoSchema, updateSubscriptionSchema } from "@/modules/plans/domain/schemas";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ subscriptionId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { subscriptionId } = await context.params;
    const validId = parseUuidParam(subscriptionId, "subscriptionId");
    const subscription = await getMerchantSubscription(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
    );
    return jsonDtoResponse(subscriptionDtoSchema, subscription, {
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

export async function PATCH(
  request: Request,
  context: { params: Promise<{ subscriptionId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { subscriptionId } = await context.params;
    const validId = parseUuidParam(subscriptionId, "subscriptionId");
    const rawBody = await parseJsonBody(request);
    const input = updateSubscriptionSchema.parse(rawBody);
    const subscription = await updateMerchantSubscription(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
      input,
    );
    return jsonDtoResponse(subscriptionDtoSchema, subscription, {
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
