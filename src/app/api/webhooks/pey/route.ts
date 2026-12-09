import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { handleIncomingPeyWebhook } from "@/modules/webhooks/application/webhooks.service";
import { webhookAckResponseDtoSchema } from "@/modules/webhooks/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const result = await handleIncomingPeyWebhook(request);
    return jsonDtoResponse(webhookAckResponseDtoSchema, result.body, {
      status: result.httpStatus,
      headers: {
        "Cache-Control": "no-store",
        "X-Trace-Id": traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
