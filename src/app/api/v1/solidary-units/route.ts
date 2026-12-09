import { NextResponse } from "next/server";
import { cursorPageSchema, jsonDtoResponse } from "@/lib/http/dto";
import { parseCursorPagination } from "@/lib/http/pagination";
import { createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { requireTenantRequest } from "@/lib/http/request-context";
import { listMerchantSolidaryUnits } from "@/modules/delivery/application/delivery.service";
import {
  solidaryUnitDtoSchema,
  solidaryUnitStatusSchema,
} from "@/modules/delivery/domain/schemas";

export const dynamic = "force-dynamic";

const solidaryUnitPageSchema = cursorPageSchema(solidaryUnitDtoSchema);

export async function GET(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const url = new URL(request.url);
    const pagination = parseCursorPagination(url);
    const rawStatus = url.searchParams.get("status");
    const status = rawStatus ? solidaryUnitStatusSchema.parse(rawStatus) : undefined;

    const page = await listMerchantSolidaryUnits(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      pagination,
      status,
    );

    return jsonDtoResponse(solidaryUnitPageSchema, page, {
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
