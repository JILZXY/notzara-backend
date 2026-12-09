import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { requireAuthenticatedUser } from "@/lib/http/request-context";
import { getMe } from "@/modules/identity/application/identity.service";
import { authMeResponseDtoSchema } from "@/modules/identity/domain/schemas";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const auth = await requireAuthenticatedUser(request, traceId);
    const result = await getMe(auth.user);
    return jsonDtoResponse(authMeResponseDtoSchema, result, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "X-Trace-Id": auth.traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
