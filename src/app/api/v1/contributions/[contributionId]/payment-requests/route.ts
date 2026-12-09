import { NextResponse } from "next/server";
import { itemsEnvelopeSchema, jsonDtoResponse } from "@/lib/http/dto";
import { BadRequestError, createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import {
  createMerchantContributionPaymentRequest,
  listMerchantContributionPaymentRequests,
} from "@/modules/payments/application/payments.service";
import {
  createPaymentRequestSchema,
  paymentRequestDtoSchema,
} from "@/modules/payments/domain/schemas";

export const dynamic = "force-dynamic";

const paymentRequestListSchema = itemsEnvelopeSchema(paymentRequestDtoSchema);

export async function GET(
  request: Request,
  context: { params: Promise<{ contributionId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { contributionId } = await context.params;
    const validId = parseUuidParam(contributionId, "contributionId");
    const items = await listMerchantContributionPaymentRequests(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
    );

    return jsonDtoResponse(
      paymentRequestListSchema,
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

export async function POST(
  request: Request,
  context: { params: Promise<{ contributionId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { contributionId } = await context.params;
    const validId = parseUuidParam(contributionId, "contributionId");

    const rawText = await request.text();
    let parsedJson: unknown = undefined;
    if (rawText.trim().length > 0) {
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        throw new BadRequestError("Malformed JSON request body", "INVALID_JSON");
      }
    }

    const input = createPaymentRequestSchema.parse(parsedJson);
    const created = await createMerchantContributionPaymentRequest(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
      input,
    );

    return jsonDtoResponse(paymentRequestDtoSchema, created, {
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
