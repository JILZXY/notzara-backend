import { NextResponse } from "next/server";
import { cursorPageSchema, jsonDtoResponse } from "@/lib/http/dto";
import { formatVersionEtag } from "@/lib/http/etag";
import { parseCursorPagination } from "@/lib/http/pagination";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { requireTenantRequest } from "@/lib/http/request-context";
import {
  createMerchantProduct,
  listMerchantProducts,
} from "@/modules/catalog/application/catalog.service";
import { createProductSchema, productDtoSchema } from "@/modules/catalog/domain/schemas";

export const dynamic = "force-dynamic";

const productPageSchema = cursorPageSchema(productDtoSchema);

export async function GET(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const pagination = parseCursorPagination(new URL(request.url));
    const page = await listMerchantProducts(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      pagination,
    );
    return jsonDtoResponse(productPageSchema, page, {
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
    const input = createProductSchema.parse(rawBody);
    const product = await createMerchantProduct(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      input,
    );
    return jsonDtoResponse(productDtoSchema, product, {
      status: 201,
      headers: {
        "Cache-Control": "no-store",
        ETag: formatVersionEtag(product.version),
        "X-Trace-Id": ctx.traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
