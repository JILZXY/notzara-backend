import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { BadRequestError, createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { createOrReusePublicPaymentRequest } from "@/modules/payments/application/payments.service";
import {
  createPaymentRequestSchema,
  publicPaymentRequestDtoSchema,
} from "@/modules/payments/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const { token } = await context.params;
    if (!token || token.length < 16 || token.length > 256) {
      throw new BadRequestError("Invalid payer link token", "INVALID_TOKEN");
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

    const input = createPaymentRequestSchema.parse(parsedJson);
    const { paymentRequest, created } = await createOrReusePublicPaymentRequest(token, input);

    return jsonDtoResponse(publicPaymentRequestDtoSchema, paymentRequest, {
      status: created ? 201 : 200,
      headers: {
        "Cache-Control": "no-store",
        "X-Trace-Id": traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
