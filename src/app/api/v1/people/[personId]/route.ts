import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { formatVersionEtag, requireIfMatchVersion } from "@/lib/http/etag";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import {
  getMerchantPerson,
  updateMerchantPerson,
} from "@/modules/people/application/people.service";
import { personDtoSchema, updatePersonSchema } from "@/modules/people/domain/schemas";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ personId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { personId } = await context.params;
    const validId = parseUuidParam(personId, "personId");
    const person = await getMerchantPerson(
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

export async function PATCH(
  request: Request,
  context: { params: Promise<{ personId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { personId } = await context.params;
    const validId = parseUuidParam(personId, "personId");
    const expectedVersion = requireIfMatchVersion(request);
    const rawBody = await parseJsonBody(request);
    const input = updatePersonSchema.parse(rawBody);
    const person = await updateMerchantPerson(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
      expectedVersion,
      input,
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
