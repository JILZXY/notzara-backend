import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { BadRequestError, createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import { voidMerchantSolidaryUnit } from "@/modules/delivery/application/delivery.service";
import {
  solidaryUnitDtoSchema,
  voidSolidaryUnitSchema,
} from "@/modules/delivery/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ unitId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { unitId } = await context.params;
    const validId = parseUuidParam(unitId, "unitId");

    const rawText = await request.text();
    let parsedJson: unknown = undefined;
    if (rawText.trim().length > 0) {
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        throw new BadRequestError("Malformed JSON request body", "INVALID_JSON");
      }
    }

    const input = voidSolidaryUnitSchema.parse(parsedJson);
    const unit = await voidMerchantSolidaryUnit(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
      input,
    );

    return jsonDtoResponse(solidaryUnitDtoSchema, unit, {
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
