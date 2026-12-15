import { NextResponse } from "next/server";
import { itemsEnvelopeSchema, jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { requireRecentStepUp, requireTenantRequest } from "@/lib/http/request-context";
import { hashStepUpBinding } from "@/lib/auth/step-up";
import {
  listMerchantBankAccounts,
  registerBankAccount,
} from "@/modules/bank-accounts/application/bank-accounts.service";
import { bankAccountDtoSchema, createBankAccountSchema } from "@/modules/bank-accounts/domain/schemas";

export const dynamic = "force-dynamic";

const bankAccountListSchema = itemsEnvelopeSchema(bankAccountDtoSchema);

export async function GET(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const items = await listMerchantBankAccounts({
      userId: ctx.user.id,
      merchantId: ctx.merchantId,
    });
    return jsonDtoResponse(
      bankAccountListSchema,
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

export async function POST(request: Request): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const rawBody = await parseJsonBody(request);
    const input = createBankAccountSchema.parse(rawBody);
    await requireRecentStepUp(request, {
      traceId,
      bindingHash: hashStepUpBinding({
        purpose: "bank_account_register",
        destination_account: input.provider_account_id,
      }),
    });
    const account = await registerBankAccount(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      input,
    );
    return jsonDtoResponse(bankAccountDtoSchema, account, {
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
