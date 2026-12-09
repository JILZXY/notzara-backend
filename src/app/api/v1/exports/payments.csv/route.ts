import { createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { requireTenantRequest } from "@/lib/http/request-context";
import { exportMerchantPaymentsCsv } from "@/modules/platform/application/platform.service";
import { exportPaymentsQuerySchema } from "@/modules/platform/domain/schemas";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const url = new URL(request.url);
    const query = exportPaymentsQuerySchema.parse({
      period: url.searchParams.get("period") ?? undefined,
      from: url.searchParams.get("from") ?? undefined,
      to: url.searchParams.get("to") ?? undefined,
    });

    const csv = await exportMerchantPaymentsCsv(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      query,
    );

    return new Response(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="payments.csv"',
        "Cache-Control": "no-store",
        "X-Trace-Id": ctx.traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
