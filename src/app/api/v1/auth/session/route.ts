import { NextResponse } from "next/server";
import { buildClearSessionCookieHeader, buildSessionCookieHeader } from "@/lib/auth/session";
import { getAuthEnv } from "@/lib/env";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { loginWithPassword, logoutCurrentSession } from "@/modules/identity/application/auth.service";
import {
  clearSessionResponseDtoSchema,
  passwordLoginSchema,
  sessionResponseDtoSchema,
} from "@/modules/identity/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const input = passwordLoginSchema.parse(await parseJsonBody(request));
    const session = await loginWithPassword(input, request);
    return jsonDtoResponse(sessionResponseDtoSchema, {
      expires_at: session.expiresAt,
      user: {
        id: session.user.id,
        auth_subject: session.user.authSubject,
        email: session.user.email,
        display_name: session.user.displayName,
        created_at: session.user.createdAt.toISOString(),
      },
      merchants: session.merchants,
    }, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        Pragma: "no-cache",
        "Set-Cookie": buildSessionCookieHeader(session.sessionId, getAuthEnv().AUTH_SESSION_IDLE_TTL_SECONDS),
        "X-Trace-Id": traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}

export async function DELETE(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    await logoutCurrentSession(request);
    return jsonDtoResponse(clearSessionResponseDtoSchema, { status: "signed_out" }, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        Pragma: "no-cache",
        "Set-Cookie": buildClearSessionCookieHeader(),
        "X-Trace-Id": traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
