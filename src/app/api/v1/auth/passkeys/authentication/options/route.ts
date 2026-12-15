import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { startPasskeyLogin } from "@/modules/identity/application/auth.service";
import { passkeyLoginOptionsResponseDtoSchema, passkeyLoginOptionsSchema } from "@/modules/identity/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const input = passkeyLoginOptionsSchema.parse(await parseJsonBody(request));
    const result = await startPasskeyLogin(input.email, request);
    return jsonDtoResponse(passkeyLoginOptionsResponseDtoSchema, result, {
      status: 200,
      headers: { "Cache-Control": "no-store", Pragma: "no-cache", "X-Trace-Id": traceId },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
