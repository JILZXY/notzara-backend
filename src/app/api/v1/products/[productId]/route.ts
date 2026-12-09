import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { formatVersionEtag, requireIfMatchVersion } from "@/lib/http/etag";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import {
  getMerchantProduct,
  updateMerchantProduct,
} from "@/modules/catalog/application/catalog.service";
import { productDtoSchema, updateProductSchema } from "@/modules/catalog/domain/schemas";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  context: { params: Promise<{ productId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { productId } = await context.params;
    const validId = parseUuidParam(productId, "productId");
    const product = await getMerchantProduct(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
    );
    return jsonDtoResponse(productDtoSchema, product, {
      status: 200,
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

export async function PATCH(
  request: Request,
  context: { params: Promise<{ productId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { productId } = await context.params;
    const validId = parseUuidParam(productId, "productId");
    const expectedVersion = requireIfMatchVersion(request);
    const rawBody = await parseJsonBody(request);
    const input = updateProductSchema.parse(rawBody);
    const product = await updateMerchantProduct(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
      expectedVersion,
      input,
    );
    return jsonDtoResponse(productDtoSchema, product, {
      status: 200,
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
