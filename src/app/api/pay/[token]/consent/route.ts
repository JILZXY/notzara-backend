import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import {
  BadRequestError,
  createTraceId,
  mapErrorToProblemResponse,
  parseJsonBody,
} from "@/lib/http/problem";
import { grantConsentFromPublicPayerLink } from "@/modules/payer-links/application/payer-links.service";
import { publicConsentSchema } from "@/modules/payer-links/domain/schemas";
import { consentDtoSchema } from "@/modules/people/domain/schemas";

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

    const rawBody = await parseJsonBody(request);
    const input = publicConsentSchema.parse(rawBody);
    const consent = await grantConsentFromPublicPayerLink(token, input);

    return jsonDtoResponse(consentDtoSchema, consent, {
      status: 201,
      headers: {
        "Cache-Control": "no-store",
        "X-Trace-Id": traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
