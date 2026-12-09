import { NextResponse } from "next/server";
import { cursorPageSchema, jsonDtoResponse } from "@/lib/http/dto";
import { parseCursorPagination } from "@/lib/http/pagination";
import { createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { requireTenantRequest } from "@/lib/http/request-context";
import { listMerchantAuditEvents } from "@/modules/platform/application/platform.service";
import { auditEventDtoSchema } from "@/modules/platform/domain/schemas";

export const dynamic = "force-dynamic";

const auditEventPageSchema = cursorPageSchema(auditEventDtoSchema);

export async function GET(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const url = new URL(request.url);
    const pagination = parseCursorPagination(url);
    const action = url.searchParams.get("action")?.trim() || undefined;

    const page = await listMerchantAuditEvents(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      pagination,
      action,
    );

    return jsonDtoResponse(auditEventPageSchema, page, {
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
