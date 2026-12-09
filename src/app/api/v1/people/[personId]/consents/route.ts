import { NextResponse } from "next/server";
import { itemsEnvelopeSchema, jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import {
  grantConsentForPerson,
  listConsentsForPerson,
} from "@/modules/people/application/people.service";
import { consentDtoSchema, createConsentSchema } from "@/modules/people/domain/schemas";

export const dynamic = "force-dynamic";

const consentListSchema = itemsEnvelopeSchema(consentDtoSchema);

export async function GET(
  request: Request,
  context: { params: Promise<{ personId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { personId } = await context.params;
    const validId = parseUuidParam(personId, "personId");
    const items = await listConsentsForPerson(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
    );
    return jsonDtoResponse(
      consentListSchema,
      { items },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          "X-Trace-Id": ctx.traceId,
        },
      },
    );
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ personId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { personId } = await context.params;
    const validId = parseUuidParam(personId, "personId");
    const rawBody = await parseJsonBody(request);
    const input = createConsentSchema.parse(rawBody);
    const consent = await grantConsentForPerson(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
      input,
    );
    return jsonDtoResponse(consentDtoSchema, consent, {
      status: 201,
      headers: {
        "Cache-Control": "no-store",
        "X-Trace-Id": ctx.traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
