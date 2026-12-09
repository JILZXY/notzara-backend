import { NextResponse } from "next/server";
import { cursorPageSchema, jsonDtoResponse } from "@/lib/http/dto";
import { formatVersionEtag } from "@/lib/http/etag";
import { parseCursorPagination } from "@/lib/http/pagination";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { requireTenantRequest } from "@/lib/http/request-context";
import {
  createMerchantPerson,
  listMerchantPeople,
} from "@/modules/people/application/people.service";
import { createPersonSchema, personDtoSchema } from "@/modules/people/domain/schemas";

export const dynamic = "force-dynamic";

const personPageSchema = cursorPageSchema(personDtoSchema);

export async function GET(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const pagination = parseCursorPagination(new URL(request.url));
    const page = await listMerchantPeople(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      pagination,
    );
    return jsonDtoResponse(personPageSchema, page, {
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

export async function POST(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const rawBody = await parseJsonBody(request);
    const input = createPersonSchema.parse(rawBody);
    const person = await createMerchantPerson(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      input,
    );
    return jsonDtoResponse(personDtoSchema, person, {
      status: 201,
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
