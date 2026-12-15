import { NextResponse } from "next/server";
import type { RegistrationResponseJSON } from "@simplewebauthn/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { requireAuthenticatedUser } from "@/lib/http/request-context";
import { verifyPasskeyRegistration } from "@/modules/identity/application/auth.service";
import { passkeyRegisteredResponseDtoSchema, verifyPasskeyRegistrationSchema } from "@/modules/identity/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const auth = await requireAuthenticatedUser(request, traceId);
    const input = verifyPasskeyRegistrationSchema.parse(await parseJsonBody(request));
    await verifyPasskeyRegistration(auth.user.id, input.response as unknown as RegistrationResponseJSON, request);
    return jsonDtoResponse(passkeyRegisteredResponseDtoSchema, { status: "passkey_registered" }, {
      status: 201,
      headers: { "Cache-Control": "no-store", Pragma: "no-cache", "X-Trace-Id": traceId },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
