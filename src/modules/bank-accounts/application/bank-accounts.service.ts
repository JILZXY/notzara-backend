import { withTenant } from "@/lib/db";
import { NotFoundError } from "@/lib/http/problem";
import type {
  BankAccountDto,
  CreateBankAccountInput,
  UpdateBankAccountInput,
} from "@/modules/bank-accounts/domain/schemas";
import {
  activateBankAccount,
  createBankAccount,
  deactivateBankAccount,
  findBankAccountById,
  listBankAccounts,
  updateBankAccountAlias,
} from "@/modules/bank-accounts/infrastructure/bank-accounts.repository";

export async function listMerchantBankAccounts(ctx: {
  userId: string;
  merchantId: string;
}): Promise<BankAccountDto[]> {
  return withTenant(ctx, async (tx) => listBankAccounts(tx, ctx.merchantId));
}

export async function registerBankAccount(
  ctx: { userId: string; merchantId: string },
  input: CreateBankAccountInput,
): Promise<BankAccountDto> {
  return withTenant(ctx, async (tx) =>
    createBankAccount(tx, {
      merchantId: ctx.merchantId,
      providerAccountId: input.provider_account_id,
      alias: input.alias,
      clabeLast4: input.clabe_last4,
      isTestAccount: input.is_test_account,
    }),
  );
}

export async function renameBankAccount(
  ctx: { userId: string; merchantId: string },
  bankAccountId: string,
  input: UpdateBankAccountInput,
): Promise<BankAccountDto> {
  return withTenant(ctx, async (tx) => {
    const existing = await findBankAccountById(tx, ctx.merchantId, bankAccountId);
    if (!existing) {
      throw new NotFoundError("Bank account not found");
    }

    return updateBankAccountAlias(tx, {
      bankAccountId,
      alias: input.alias,
    });
  });
}

export async function activateMerchantBankAccount(
  ctx: { userId: string; merchantId: string },
  bankAccountId: string,
): Promise<BankAccountDto> {
  return withTenant(ctx, async (tx) => activateBankAccount(tx, bankAccountId));
}

export async function deactivateMerchantBankAccount(
  ctx: { userId: string; merchantId: string },
  bankAccountId: string,
): Promise<BankAccountDto> {
  return withTenant(ctx, async (tx) => deactivateBankAccount(tx, bankAccountId));
}
