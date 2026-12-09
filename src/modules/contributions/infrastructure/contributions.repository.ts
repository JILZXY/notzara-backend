import type { Contribution, Prisma } from "@prisma/client";
import type { ContributionDto } from "@/modules/contributions/domain/schemas";

export function mapContributionRecord(row: Contribution): ContributionDto {
  return {
    id: row.id,
    merchant_id: row.merchantId,
    purchase_id: row.purchaseId,
    payer_person_id: row.payerPersonId,
    sequence_no: row.sequenceNo,
    amount_centavos: Number(row.amountCentavos),
    concept: row.concept,
    status: row.status,
    paid_at: row.paidAt ? row.paidAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export async function findContributionById(
  tx: Prisma.TransactionClient,
  merchantId: string,
  contributionId: string,
): Promise<{ contribution: ContributionDto; purchaseStatus: string } | null> {
  const row = await tx.contribution.findFirst({
    where: { id: contributionId, merchantId },
    include: {
      purchase: {
        select: { status: true },
      },
    },
  });
  if (!row) {
    return null;
  }

  return {
    contribution: mapContributionRecord(row),
    purchaseStatus: row.purchase.status,
  };
}

export async function updateContributionPayer(
  tx: Prisma.TransactionClient,
  contributionId: string,
  payerPersonId: string | null,
): Promise<ContributionDto> {
  const updated = await tx.contribution.update({
    where: { id: contributionId },
    data: {
      payerPersonId,
      updatedAt: new Date(),
    },
  });
  return mapContributionRecord(updated);
}
