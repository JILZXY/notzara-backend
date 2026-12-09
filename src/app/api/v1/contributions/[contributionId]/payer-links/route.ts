import { NextResponse } from "next/server";
import { itemsEnvelopeSchema, jsonDtoResponse } from "@/lib/http/dto";
import { BadRequestError, createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import {
  issueContributionPayerLink,
  listMerchantContributionPayerLinks,
} from "@/modules/payer-links/application/payer-links.service";
import {
  createPayerLinkSchema,
  issuedPayerLinkDtoSchema,
  payerLinkDtoSchema,
} from "@/modules/payer-links/domain/schemas";

export const dynamic = "force-dynamic";

const payerLinkListSchema = itemsEnvelopeSchema(payerLinkDtoSchema);

export async function GET(
  request: Request,
  context: { params: Promise<{ contributionId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { contributionId } = await context.params;
    const validId = parseUuidParam(contributionId, "contributionId");
    const items = await listMerchantContributionPayerLinks(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
    );
    return jsonDtoResponse(
      payerLinkListSchema,
      { items },
      {
        status: 200,
        headers: {
          "Cache-Control": "no-store",
          "X-Trace-Id": ctx.traceId,
        },
      },
    );
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ contributionId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { contributionId } = await context.params;
    const validId = parseUuidParam(contributionId, "contributionId");

    const rawText = await request.text();
    let parsedJson: unknown = {};
    if (rawText.trim().length > 0) {
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        throw new BadRequestError("Malformed JSON request body", "INVALID_JSON");
      }
    }

    const input = createPayerLinkSchema.parse(parsedJson);
    const issued = await issueContributionPayerLink(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
      input,
    );
    return jsonDtoResponse(issuedPayerLinkDtoSchema, issued, {
      status: 201,
      headers: {
        "Cache-Control": "no-store",
        "X-Trace-Id": ctx.traceId,
      },
    });
  } catch (error) {
    return mapErrorToProblemResponse(error, request, traceId);
  }
}
