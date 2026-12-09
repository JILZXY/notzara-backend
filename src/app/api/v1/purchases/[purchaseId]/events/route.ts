import { createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import { openPurchaseProgressStream } from "@/modules/progress/application/progress.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ purchaseId: string }> },
): Promise<Response> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { purchaseId } = await context.params;
    const validId = parseUuidParam(purchaseId, "purchaseId");
    const lastEventId = request.headers.get("last-event-id");

    const stream = await openPurchaseProgressStream(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
      {
        signal: request.signal,
        lastEventId,
      },
    );

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
        "X-Trace-Id": ctx.traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
