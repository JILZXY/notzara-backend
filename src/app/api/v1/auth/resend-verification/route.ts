import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { resendVerificationEmail } from "@/modules/identity/application/auth.service";
import { registrationResponseDtoSchema, resendVerificationSchema } from "@/modules/identity/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const input = resendVerificationSchema.parse(await parseJsonBody(request));
    await resendVerificationEmail(input.email, request);
    return jsonDtoResponse(registrationResponseDtoSchema, { status: "verification_required" }, {
      status: 202,
      headers: { "Cache-Control": "no-store", Pragma: "no-cache", "X-Trace-Id": traceId },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
