import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { requireAuthenticatedUser } from "@/lib/http/request-context";
import { logoutAllSessions } from "@/modules/identity/application/auth.service";
import { clearSessionResponseDtoSchema } from "@/modules/identity/domain/schemas";

export const dynamic = "force-dynamic";

export async function DELETE(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const auth = await requireAuthenticatedUser(request, traceId);
    await logoutAllSessions(auth.user.id, request);
    return jsonDtoResponse(clearSessionResponseDtoSchema, { status: "signed_out" }, {
      status: 200,
      headers: { "Cache-Control": "no-store", Pragma: "no-cache", "X-Trace-Id": traceId },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
