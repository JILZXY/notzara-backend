import { NextResponse } from "next/server";
import { itemsEnvelopeSchema, jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { requireTenantRequest } from "@/lib/http/request-context";
import { listMerchantUnknownRequests } from "@/modules/payments/application/payments.service";
import { paymentRequestDtoSchema } from "@/modules/payments/domain/schemas";

export const dynamic = "force-dynamic";

const unknownRequestListSchema = itemsEnvelopeSchema(paymentRequestDtoSchema);

export async function GET(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const items = await listMerchantUnknownRequests({
      userId: ctx.user.id,
      merchantId: ctx.merchantId,
    });

    return jsonDtoResponse(
      unknownRequestListSchema,
      { items },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          "X-Trace-Id": ctx.traceId,
        },
      },
    );
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
