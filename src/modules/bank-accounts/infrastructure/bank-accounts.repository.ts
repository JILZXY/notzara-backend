import type { Prisma } from "@prisma/client";
import type { BankAccountDto } from "@/modules/bank-accounts/domain/schemas";

interface RawBankAccountRow {
  id: string;
  merchant_id: string;
  pey_bank_account_id: string;
  alias: string;
  clabe_last4: string;
  is_test_account: boolean;
  status: BankAccountDto["status"];
  activated_at: Date | null;
  deactivated_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function mapRawRow(row: RawBankAccountRow): BankAccountDto {
  return {
    id: row.id,
    merchant_id: row.merchant_id,
    provider_account_id: row.pey_bank_account_id,
    alias: row.alias,
    clabe_last4: row.clabe_last4,
    is_test_account: row.is_test_account,
    status: row.status,
    activated_at: row.activated_at ? row.activated_at.toISOString() : null,
    deactivated_at: row.deactivated_at ? row.deactivated_at.toISOString() : null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export async function listBankAccounts(
  tx: Prisma.TransactionClient,
  merchantId: string,
): Promise<BankAccountDto[]> {
  const rows = await tx.merchantBankAccount.findMany({
    where: { merchantId },
    orderBy: { createdAt: "asc" },
  });

  return rows.map((row) => ({
    id: row.id,
    merchant_id: row.merchantId,
    provider_account_id: row.peyBankAccountId,
    alias: row.alias,
    clabe_last4: row.clabeLast4,
    is_test_account: row.isTestAccount,
    status: row.status,
    activated_at: row.activatedAt ? row.activatedAt.toISOString() : null,
    deactivated_at: row.deactivatedAt ? row.deactivatedAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  }));
}

export async function findBankAccountById(
  tx: Prisma.TransactionClient,
  merchantId: string,
  bankAccountId: string,
): Promise<BankAccountDto | null> {
  const row = await tx.merchantBankAccount.findFirst({
    where: { id: bankAccountId, merchantId },
  });
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    merchant_id: row.merchantId,
    provider_account_id: row.peyBankAccountId,
    alias: row.alias,
    clabe_last4: row.clabeLast4,
    is_test_account: row.isTestAccount,
    status: row.status,
    activated_at: row.activatedAt ? row.activatedAt.toISOString() : null,
    deactivated_at: row.deactivatedAt ? row.deactivatedAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export async function createBankAccount(
  tx: Prisma.TransactionClient,
  input: {
    merchantId: string;
    providerAccountId: string;
    alias: string;
    clabeLast4: string;
    isTestAccount: boolean;
  },
): Promise<BankAccountDto> {
  const created = await tx.merchantBankAccount.create({
    data: {
      merchantId: input.merchantId,
      peyBankAccountId: input.providerAccountId,
      alias: input.alias,
      clabeLast4: input.clabeLast4,
      isTestAccount: input.isTestAccount,
    },
  });

  return {
    id: created.id,
    merchant_id: created.merchantId,
    provider_account_id: created.peyBankAccountId,
    alias: created.alias,
    clabe_last4: created.clabeLast4,
    is_test_account: created.isTestAccount,
    status: created.status,
    activated_at: created.activatedAt ? created.activatedAt.toISOString() : null,
    deactivated_at: created.deactivatedAt ? created.deactivatedAt.toISOString() : null,
    created_at: created.createdAt.toISOString(),
    updated_at: created.updatedAt.toISOString(),
  };
}

export async function updateBankAccountAlias(
  tx: Prisma.TransactionClient,
  input: {
    bankAccountId: string;
    alias: string;
  },
): Promise<BankAccountDto> {
  const updated = await tx.merchantBankAccount.update({
    where: { id: input.bankAccountId },
    data: {
      alias: input.alias,
      updatedAt: new Date(),
    },
  });

  return {
    id: updated.id,
    merchant_id: updated.merchantId,
    provider_account_id: updated.peyBankAccountId,
    alias: updated.alias,
    clabe_last4: updated.clabeLast4,
    is_test_account: updated.isTestAccount,
    status: updated.status,
    activated_at: updated.activatedAt ? updated.activatedAt.toISOString() : null,
    deactivated_at: updated.deactivatedAt ? updated.deactivatedAt.toISOString() : null,
    created_at: updated.createdAt.toISOString(),
    updated_at: updated.updatedAt.toISOString(),
  };
}

export async function activateBankAccount(
  tx: Prisma.TransactionClient,
  bankAccountId: string,
): Promise<BankAccountDto> {
  const rows = await tx.$queryRaw<RawBankAccountRow[]>`
    SELECT
      id,
      merchant_id,
      pey_bank_account_id,
      alias,
      clabe_last4,
      is_test_account,
      status::text AS status,
      activated_at,
      deactivated_at,
      created_at,
      updated_at
    FROM app.activate_bank_account(${bankAccountId}::uuid)
  `;
  const row = rows[0];
  if (!row) {
    throw new Error("activate_bank_account returned no rows");
  }
  return mapRawRow(row);
}

export async function deactivateBankAccount(
  tx: Prisma.TransactionClient,
  bankAccountId: string,
): Promise<BankAccountDto> {
  const rows = await tx.$queryRaw<RawBankAccountRow[]>`
    SELECT
      id,
      merchant_id,
      pey_bank_account_id,
      alias,
      clabe_last4,
      is_test_account,
      status::text AS status,
      activated_at,
      deactivated_at,
      created_at,
      updated_at
    FROM app.deactivate_bank_account(${bankAccountId}::uuid)
  `;
  const row = rows[0];
  if (!row) {
    throw new Error("deactivate_bank_account returned no rows");
  }
  return mapRawRow(row);
}
