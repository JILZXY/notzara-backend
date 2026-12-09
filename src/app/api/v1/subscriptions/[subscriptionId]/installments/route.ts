import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { BadRequestError, createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import { generateMerchantSubscriptionInstallment } from "@/modules/plans/application/plans.service";
import {
  generateSubscriptionInstallmentResultDtoSchema,
  generateSubscriptionInstallmentSchema,
} from "@/modules/plans/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ subscriptionId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { subscriptionId } = await context.params;
    const validSubId = parseUuidParam(subscriptionId, "subscriptionId");

    const idempotencyKey = request.headers.get("idempotency-key")?.trim();
    if (!idempotencyKey || idempotencyKey.length > 128) {
      throw new BadRequestError(
        "Header Idempotency-Key (1-128 chars) is required",
        "MISSING_IDEMPOTENCY_KEY",
      );
    }

    const rawText = await request.text();
    let parsedJson: unknown = undefined;
    if (rawText.trim().length > 0) {
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        throw new BadRequestError("Malformed JSON request body", "INVALID_JSON");
      }
    }

    const input = generateSubscriptionInstallmentSchema.parse(parsedJson);
    const result = await generateMerchantSubscriptionInstallment(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validSubId,
      idempotencyKey,
      input,
    );

    return jsonDtoResponse(generateSubscriptionInstallmentResultDtoSchema, result, {
      status: result.created ? 201 : 200,
      headers: {
        "Cache-Control": "no-store",
        "Idempotency-Replayed": result.created ? "false" : "true",
        "X-Trace-Id": ctx.traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
