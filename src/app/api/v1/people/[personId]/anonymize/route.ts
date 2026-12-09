import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { formatVersionEtag } from "@/lib/http/etag";
import { createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import { anonymizeMerchantPerson } from "@/modules/people/application/people.service";
import { personDtoSchema } from "@/modules/people/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ personId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { personId } = await context.params;
    const validId = parseUuidParam(personId, "personId");
    const person = await anonymizeMerchantPerson(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
    );
    return jsonDtoResponse(personDtoSchema, person, {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        ETag: formatVersionEtag(person.version),
        "X-Trace-Id": ctx.traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
