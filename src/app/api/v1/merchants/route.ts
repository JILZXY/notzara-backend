import { NextResponse } from "next/server";
import { itemsEnvelopeSchema, jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { requireAuthenticatedUser } from "@/lib/http/request-context";
import { userMerchantDtoSchema } from "@/modules/identity/domain/schemas";
import { createNewMerchant, listMyMerchants } from "@/modules/merchants/application/merchants.service";
import {
  createMerchantResponseDtoSchema,
  createMerchantSchema,
} from "@/modules/merchants/domain/schemas";

export const dynamic = "force-dynamic";

const userMerchantListSchema = itemsEnvelopeSchema(userMerchantDtoSchema);

export async function GET(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const auth = await requireAuthenticatedUser(request, traceId);
    const items = await listMyMerchants(auth.user.id);
    return jsonDtoResponse(
      userMerchantListSchema,
      { items },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          "X-Trace-Id": auth.traceId,
        },
      },
    );
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}

export async function POST(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const auth = await requireAuthenticatedUser(request, traceId);
    const rawBody = await parseJsonBody(request);
    const input = createMerchantSchema.parse(rawBody);
    const created = await createNewMerchant(auth.user.id, input);
    return jsonDtoResponse(createMerchantResponseDtoSchema, created, {
      status: 201,
      headers: {
        "Cache-Control": "no-store",
        "X-Trace-Id": auth.traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
