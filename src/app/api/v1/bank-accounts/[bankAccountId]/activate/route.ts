import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse } from "@/lib/http/problem";
import { hashStepUpBinding } from "@/lib/auth/step-up";
import { parseUuidParam, requireRecentStepUp, requireTenantRequest } from "@/lib/http/request-context";
import { activateMerchantBankAccount } from "@/modules/bank-accounts/application/bank-accounts.service";
import { bankAccountDtoSchema } from "@/modules/bank-accounts/domain/schemas";

export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  context: { params: Promise<{ bankAccountId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { bankAccountId } = await context.params;
    const validId = parseUuidParam(bankAccountId, "bankAccountId");
    await requireRecentStepUp(request, {
      traceId,
      bindingHash: hashStepUpBinding({
        purpose: "bank_account_activate",
        destination_account_id: validId,
      }),
    });

    const account = await activateMerchantBankAccount(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
    );
    return jsonDtoResponse(bankAccountDtoSchema, account, {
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
