import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { verifyEmail } from "@/modules/identity/application/auth.service";
import { emailVerificationResponseDtoSchema, verifyEmailSchema } from "@/modules/identity/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const input = verifyEmailSchema.parse(await parseJsonBody(request));
    await verifyEmail(input.token, request);
    return jsonDtoResponse(emailVerificationResponseDtoSchema, { status: "email_verified" }, {
      status: 200,
      headers: { "Cache-Control": "no-store", Pragma: "no-cache", "X-Trace-Id": traceId },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
