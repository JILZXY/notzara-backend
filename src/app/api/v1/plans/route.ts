import { NextResponse } from "next/server";
import { cursorPageSchema, jsonDtoResponse } from "@/lib/http/dto";
import { formatVersionEtag } from "@/lib/http/etag";
import { parseCursorPagination } from "@/lib/http/pagination";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { requireTenantRequest } from "@/lib/http/request-context";
import { createMerchantPlan, listMerchantPlans } from "@/modules/plans/application/plans.service";
import { createPlanSchema, planDtoSchema } from "@/modules/plans/domain/schemas";

export const dynamic = "force-dynamic";

const planPageSchema = cursorPageSchema(planDtoSchema);

export async function GET(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const pagination = parseCursorPagination(new URL(request.url));
    const page = await listMerchantPlans(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      pagination,
    );
    return jsonDtoResponse(planPageSchema, page, {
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
    const input = createPlanSchema.parse(rawBody);
    const plan = await createMerchantPlan(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      input,
    );
    return jsonDtoResponse(planDtoSchema, plan, {
      status: 201,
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
