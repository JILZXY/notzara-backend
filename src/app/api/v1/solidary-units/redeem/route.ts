import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { requireTenantRequest } from "@/lib/http/request-context";
import { redeemMerchantSolidaryUnit } from "@/modules/delivery/application/delivery.service";
import {
  redeemSolidaryUnitSchema,
  solidaryUnitDtoSchema,
} from "@/modules/delivery/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const rawBody = await parseJsonBody(request);
    const input = redeemSolidaryUnitSchema.parse(rawBody);
    const unit = await redeemMerchantSolidaryUnit(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      input,
    );

    return jsonDtoResponse(solidaryUnitDtoSchema, unit, {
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
