import type { Plan, Prisma, Subscription, SubscriptionStatus } from "@prisma/client";
import { buildCursorWhere, toCursorPage, type PaginationParams } from "@/lib/http/pagination";
import type { PlanDto, SubscriptionDto } from "@/modules/plans/domain/schemas";

export function mapPlanDto(row: Plan): PlanDto {
  return {
    id: row.id,
    merchant_id: row.merchantId,
    name: row.name,
    amount_centavos: Number(row.amountCentavos),
    billing_day: row.billingDay,
    active: row.active,
    version: row.version,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function mapSubscriptionDto(row: Subscription): SubscriptionDto {
  return {
    id: row.id,
    merchant_id: row.merchantId,
    plan_id: row.planId,
    beneficiary_person_id: row.beneficiaryPersonId,
    payer_person_id: row.payerPersonId,
    status: row.status,
    started_at: row.startedAt.toISOString(),
    paused_at: row.pausedAt ? row.pausedAt.toISOString() : null,
    cancelled_at: row.cancelledAt ? row.cancelledAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export async function listPlans(
  tx: Prisma.TransactionClient,
  merchantId: string,
  pagination: PaginationParams,
): Promise<{ items: PlanDto[]; next_cursor: string | null }> {
  const rows = await tx.plan.findMany({
    where: {
      merchantId,
      ...buildCursorWhere(pagination.cursor),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: pagination.limit + 1,
  });

  return toCursorPage(rows, pagination.limit, mapPlanDto);
}

export async function findPlanById(
  tx: Prisma.TransactionClient,
  merchantId: string,
  planId: string,
): Promise<PlanDto | null> {
  const row = await tx.plan.findFirst({
    where: { id: planId, merchantId },
  });
  return row ? mapPlanDto(row) : null;
}

export async function createPlan(
  tx: Prisma.TransactionClient,
  input: {
    merchantId: string;
    name: string;
    amountCentavos: bigint;
    billingDay: number;
    active: boolean;
  },
): Promise<PlanDto> {
  const row = await tx.plan.create({
    data: {
      merchantId: input.merchantId,
      name: input.name,
      amountCentavos: input.amountCentavos,
      billingDay: input.billingDay,
      active: input.active,
    },
  });
  return mapPlanDto(row);
}

export async function updatePlanWithVersion(
  tx: Prisma.TransactionClient,
  input: {
    merchantId: string;
    planId: string;
    expectedVersion: number;
    name?: string;
    amountCentavos?: bigint;
    billingDay?: number;
    active?: boolean;
  },
): Promise<PlanDto | null> {
  const updated = await tx.plan.updateMany({
    where: {
      id: input.planId,
      merchantId: input.merchantId,
      version: input.expectedVersion,
    },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.amountCentavos !== undefined ? { amountCentavos: input.amountCentavos } : {}),
      ...(input.billingDay !== undefined ? { billingDay: input.billingDay } : {}),
      ...(input.active !== undefined ? { active: input.active } : {}),
      version: { increment: 1 },
      updatedAt: new Date(),
    },
  });

  if (updated.count === 0) {
    return null;
  }

  return findPlanById(tx, input.merchantId, input.planId);
}

export async function listSubscriptions(
  tx: Prisma.TransactionClient,
  merchantId: string,
  pagination: PaginationParams,
): Promise<{ items: SubscriptionDto[]; next_cursor: string | null }> {
  const rows = await tx.subscription.findMany({
    where: {
      merchantId,
      ...buildCursorWhere(pagination.cursor),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: pagination.limit + 1,
  });

  return toCursorPage(rows, pagination.limit, mapSubscriptionDto);
}

export async function findSubscriptionById(
  tx: Prisma.TransactionClient,
  merchantId: string,
  subscriptionId: string,
): Promise<SubscriptionDto | null> {
  const row = await tx.subscription.findFirst({
    where: { id: subscriptionId, merchantId },
  });
  return row ? mapSubscriptionDto(row) : null;
}

export async function createSubscription(
  tx: Prisma.TransactionClient,
  input: {
    merchantId: string;
    planId: string;
    beneficiaryPersonId: string;
    payerPersonId: string | null;
  },
): Promise<SubscriptionDto> {
  const row = await tx.subscription.create({
    data: {
      merchantId: input.merchantId,
      planId: input.planId,
      beneficiaryPersonId: input.beneficiaryPersonId,
      payerPersonId: input.payerPersonId,
      status: "active",
    },
  });
  return mapSubscriptionDto(row);
}

export async function updateSubscription(
  tx: Prisma.TransactionClient,
  input: {
    subscriptionId: string;
    payerPersonId?: string | null;
    status?: SubscriptionStatus;
    pausedAt?: Date | null;
    cancelledAt?: Date | null;
  },
): Promise<SubscriptionDto> {
  const row = await tx.subscription.update({
    where: { id: input.subscriptionId },
    data: {
      ...(input.payerPersonId !== undefined ? { payerPersonId: input.payerPersonId } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.pausedAt !== undefined ? { pausedAt: input.pausedAt } : {}),
      ...(input.cancelledAt !== undefined ? { cancelledAt: input.cancelledAt } : {}),
      updatedAt: new Date(),
    },
  });
  return mapSubscriptionDto(row);
}

export async function callGenerateSubscriptionInstallment(
  tx: Prisma.TransactionClient,
  input: {
    subscriptionId: string;
    periodKey?: string;
    idempotencyKey?: string;
  },
): Promise<{ purchase_id: string; period_key: string; created: boolean }> {
  const rows = await tx.$queryRaw<
    Array<{ purchase_id: string; period_key: string; created: boolean }>
  >`
    SELECT purchase_id, period_key, created
    FROM app.generate_subscription_installment(
      ${input.subscriptionId}::uuid,
      ${input.periodKey ?? null},
      ${input.idempotencyKey ?? null}
    )
  `;
  const first = rows[0];
  if (!first) {
    throw new Error("generate_subscription_installment returned no rows");
  }
  return first;
}

export async function callGenerateMerchantInstallments(
  tx: Prisma.TransactionClient,
  targetDate?: string,
): Promise<{ created_count: number; period_key: string }> {
  const rows = await tx.$queryRaw<Array<{ created_count: number; period_key: string }>>`
    SELECT created_count, period_key
    FROM app.generate_merchant_installments(${targetDate ?? null}::date)
  `;
  const first = rows[0];
  if (!first) {
    throw new Error("generate_merchant_installments returned no rows");
  }
  return {
    created_count: Number(first.created_count),
    period_key: first.period_key,
  };
}
