import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { requireAuthenticatedUser } from "@/lib/http/request-context";
import { startStepUp } from "@/modules/identity/application/auth.service";
import { passkeyOptionsResponseDtoSchema, stepUpOptionsRequestSchema } from "@/modules/identity/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const auth = await requireAuthenticatedUser(request, traceId);
    const input = stepUpOptionsRequestSchema.parse(await parseJsonBody(request));
    const options = await startStepUp(auth.user.id, input.binding, request);
    return jsonDtoResponse(passkeyOptionsResponseDtoSchema, { options }, {
      status: 200,
      headers: { "Cache-Control": "no-store", Pragma: "no-cache", "X-Trace-Id": traceId },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
