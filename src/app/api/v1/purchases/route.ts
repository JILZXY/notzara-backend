import { NextResponse } from "next/server";
import { cursorPageSchema, jsonDtoResponse } from "@/lib/http/dto";
import { parseCursorPagination } from "@/lib/http/pagination";
import {
  BadRequestError,
  createTraceId,
  mapErrorToProblemResponse,
  parseJsonBody,
} from "@/lib/http/problem";
import { requireTenantRequest } from "@/lib/http/request-context";
import {
  createMerchantPurchase,
  listMerchantPurchases,
} from "@/modules/purchases/application/purchases.service";
import {
  createPurchaseSchema,
  purchaseDetailDtoSchema,
  purchaseDtoSchema,
} from "@/modules/purchases/domain/schemas";

export const dynamic = "force-dynamic";

const purchasePageSchema = cursorPageSchema(purchaseDtoSchema);

export async function GET(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const pagination = parseCursorPagination(new URL(request.url));
    const page = await listMerchantPurchases(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      pagination,
    );
    return jsonDtoResponse(purchasePageSchema, page, {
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
    const idempotencyKey = request.headers.get("idempotency-key")?.trim();
    if (!idempotencyKey || idempotencyKey.length > 128) {
      throw new BadRequestError(
        "Header Idempotency-Key (1-128 chars) is required",
        "MISSING_IDEMPOTENCY_KEY",
      );
    }

    const rawBody = await parseJsonBody(request);
    const input = createPurchaseSchema.parse(rawBody);
    const result = await createMerchantPurchase(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      idempotencyKey,
      input,
    );

    return jsonDtoResponse(purchaseDetailDtoSchema, result.purchase, {
      status: result.replayed ? 200 : 201,
      headers: {
        "Cache-Control": "no-store",
        "Idempotency-Replayed": result.replayed ? "true" : "false",
        "X-Trace-Id": ctx.traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
