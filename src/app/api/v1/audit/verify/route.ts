import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { requireTenantRequest } from "@/lib/http/request-context";
import { verifyMerchantAuditChain } from "@/modules/platform/application/platform.service";
import { auditChainVerificationDtoSchema } from "@/modules/platform/domain/schemas";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const verification = await verifyMerchantAuditChain({
      userId: ctx.user.id,
      merchantId: ctx.merchantId,
    });

    return jsonDtoResponse(auditChainVerificationDtoSchema, verification, {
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
