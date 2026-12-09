import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { BadRequestError, createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { openPublicPayerLink } from "@/modules/payer-links/application/payer-links.service";
import { publicPayerLinkViewDtoSchema } from "@/modules/payer-links/domain/schemas";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ token: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const { token } = await context.params;
    if (!token || token.length < 16 || token.length > 256) {
      throw new BadRequestError("Invalid payer link token", "INVALID_TOKEN");
    }

    const view = await openPublicPayerLink(token);
    return jsonDtoResponse(publicPayerLinkViewDtoSchema, view, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "X-Trace-Id": traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
