import { NextResponse } from "next/server";
import { cursorPageSchema, jsonDtoResponse } from "@/lib/http/dto";
import { parseCursorPagination } from "@/lib/http/pagination";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { requireTenantRequest } from "@/lib/http/request-context";
import {
  createMerchantSubscription,
  listMerchantSubscriptions,
} from "@/modules/plans/application/plans.service";
import { createSubscriptionSchema, subscriptionDtoSchema } from "@/modules/plans/domain/schemas";

export const dynamic = "force-dynamic";

const subscriptionPageSchema = cursorPageSchema(subscriptionDtoSchema);

export async function GET(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const pagination = parseCursorPagination(new URL(request.url));
    const page = await listMerchantSubscriptions(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      pagination,
    );
    return jsonDtoResponse(subscriptionPageSchema, page, {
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

export async function POST(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const rawBody = await parseJsonBody(request);
    const input = createSubscriptionSchema.parse(rawBody);
    const subscription = await createMerchantSubscription(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      input,
    );
    return jsonDtoResponse(subscriptionDtoSchema, subscription, {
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
