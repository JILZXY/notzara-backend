import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import { revokeConsentForPerson } from "@/modules/people/application/people.service";
import { consentDtoSchema } from "@/modules/people/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ personId: string; consentId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { personId, consentId } = await context.params;
    const validPersonId = parseUuidParam(personId, "personId");
    const validConsentId = parseUuidParam(consentId, "consentId");
    const consent = await revokeConsentForPerson(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validPersonId,
      validConsentId,
    );
    return jsonDtoResponse(consentDtoSchema, consent, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "X-Trace-Id": ctx.traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
