import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { BadRequestError, createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import {
  getMerchantPurchaseDelivery,
  registerMerchantDelivery,
} from "@/modules/delivery/application/delivery.service";
import {
  deliveryDtoSchema,
  registerDeliveryResultDtoSchema,
  registerDeliverySchema,
} from "@/modules/delivery/domain/schemas";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ purchaseId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { purchaseId } = await context.params;
    const validId = parseUuidParam(purchaseId, "purchaseId");

    const delivery = await getMerchantPurchaseDelivery(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
    );

    return jsonDtoResponse(deliveryDtoSchema, delivery, {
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
    let parsedJson: unknown = undefined;
    if (rawText.trim().length > 0) {
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        throw new BadRequestError("Malformed JSON request body", "INVALID_JSON");
      }
    }

    const input = registerDeliverySchema.parse(parsedJson);
    const result = await registerMerchantDelivery(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
      input,
    );

    return jsonDtoResponse(registerDeliveryResultDtoSchema, result, {
      status: result.created ? 201 : 200,
      headers: {
        "Cache-Control": "no-store",
        "X-Trace-Id": ctx.traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
