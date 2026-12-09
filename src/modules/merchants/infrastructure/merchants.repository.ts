import type { Prisma } from "@prisma/client";
import { getAppPrisma } from "@/lib/db";
import type { MerchantDto } from "@/modules/merchants/domain/schemas";

interface RawCreateMerchantRow {
  merchant_id: string;
  member_id: string;
  status: string;
}

export async function createMerchantForOwner(input: {
  ownerUserId: string;
  name: string;
  timezone: string;
}): Promise<{ merchantId: string; memberId: string; status: string }> {
  const prisma = getAppPrisma();
  const rows = await prisma.$queryRaw<RawCreateMerchantRow[]>`
    SELECT merchant_id, member_id, status::text AS status
    FROM app.create_merchant(${input.ownerUserId}::uuid, ${input.name}, ${input.timezone})
  `;
  const row = rows[0];
  if (!row) {
    throw new Error("create_merchant returned no rows");
  }
  return {
    merchantId: row.merchant_id,
    memberId: row.member_id,
    status: row.status,
  };
}

export async function getMerchantById(
  tx: Prisma.TransactionClient,
  merchantId: string,
): Promise<MerchantDto | null> {
  const row = await tx.merchant.findUnique({
    where: { id: merchantId },
  });
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    name: row.name,
    status: row.status,
    timezone: row.timezone,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export async function updateMerchant(
  tx: Prisma.TransactionClient,
  input: {
    merchantId: string;
    name?: string;
    timezone?: string;
  },
): Promise<MerchantDto> {
  const updated = await tx.merchant.update({
    where: { id: input.merchantId },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.timezone !== undefined ? { timezone: input.timezone } : {}),
      updatedAt: new Date(),
    },
  });

  return {
    id: updated.id,
    name: updated.name,
    status: updated.status,
    timezone: updated.timezone,
    created_at: updated.createdAt.toISOString(),
    updated_at: updated.updatedAt.toISOString(),
  };
}
