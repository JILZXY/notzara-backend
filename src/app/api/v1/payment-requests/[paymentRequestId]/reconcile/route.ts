import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import { reconcileMerchantPaymentRequest } from "@/modules/payments/application/payments.service";
import { reconcilePaymentRequestResultDtoSchema } from "@/modules/payments/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ paymentRequestId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { paymentRequestId } = await context.params;
    const validId = parseUuidParam(paymentRequestId, "paymentRequestId");

    const result = await reconcileMerchantPaymentRequest(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
    );

    return jsonDtoResponse(reconcilePaymentRequestResultDtoSchema, result, {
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
