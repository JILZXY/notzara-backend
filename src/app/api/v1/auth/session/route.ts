import { NextResponse } from "next/server";
import { buildClearSessionCookieHeader, buildSessionCookieHeader } from "@/lib/auth/session";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { signInFakeUser } from "@/modules/identity/application/identity.service";
import {
  clearSessionResponseDtoSchema,
  createFakeSessionSchema,
  sessionResponseDtoSchema,
} from "@/modules/identity/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const rawBody = await parseJsonBody(request);
    const input = createFakeSessionSchema.parse(rawBody);
    const session = await signInFakeUser(input);

    return jsonDtoResponse(sessionResponseDtoSchema, session, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "Set-Cookie": buildSessionCookieHeader(session.token),
        "X-Trace-Id": traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}

export async function DELETE(): Promise<NextResponse> {
  return jsonDtoResponse(
    clearSessionResponseDtoSchema,
    { status: "signed_out" },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "Set-Cookie": buildClearSessionCookieHeader(),
      },
    },
  );
}
