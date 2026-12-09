import { NextResponse } from "next/server";
import { jsonDtoResponse } from "@/lib/http/dto";
import { createTraceId, mapErrorToProblemResponse, parseJsonBody } from "@/lib/http/problem";
import { parseUuidParam, requireTenantRequest } from "@/lib/http/request-context";
import { renameBankAccount } from "@/modules/bank-accounts/application/bank-accounts.service";
import { bankAccountDtoSchema, updateBankAccountSchema } from "@/modules/bank-accounts/domain/schemas";

export const dynamic = "force-dynamic";

export async function PATCH(
  request: Request,
  context: { params: Promise<{ bankAccountId: string }> },
): Promise<NextResponse> {
  const traceId = createTraceId();
  try {
    const ctx = await requireTenantRequest(request, traceId);
    const { bankAccountId } = await context.params;
    const validId = parseUuidParam(bankAccountId, "bankAccountId");

    const rawBody = await parseJsonBody(request);
    const input = updateBankAccountSchema.parse(rawBody);
    const account = await renameBankAccount(
      { userId: ctx.user.id, merchantId: ctx.merchantId },
      validId,
      input,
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
