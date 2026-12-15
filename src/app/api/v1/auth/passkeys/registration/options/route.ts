import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { requireAuthenticatedUser } from "@/lib/http/request-context";
import { startPasskeyRegistration } from "@/modules/identity/application/auth.service";
import { passkeyOptionsResponseDtoSchema } from "@/modules/identity/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const auth = await requireAuthenticatedUser(request, traceId);
    const options = await startPasskeyRegistration(auth.user, request);
    return jsonDtoResponse(passkeyOptionsResponseDtoSchema, { options }, {
      status: 200,
      headers: { "Cache-Control": "no-store", Pragma: "no-cache", "X-Trace-Id": traceId },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
