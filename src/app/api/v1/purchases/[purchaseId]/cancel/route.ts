import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { BadRequestError, createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import { cancelMerchantPurchase } from "@/modules/purchases/application/purchases.service";
import {
  cancelPurchaseResultDtoSchema,
  cancelPurchaseSchema,
} from "@/modules/purchases/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ purchaseId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { purchaseId } = await context.params;
    const validId = parseUuidParam(purchaseId, "purchaseId");

    const rawText = await request.text();
    let parsedJson: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        throw new BadRequestError("Malformed JSON request body", "INVALID_JSON");
      }
    }

    const input = cancelPurchaseSchema.parse(parsedJson);
    const result = await cancelMerchantPurchase(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
      input.reason,
    );
    return jsonDtoResponse(cancelPurchaseResultDtoSchema, result, {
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
