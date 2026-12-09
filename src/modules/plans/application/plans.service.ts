import { withTenant } from "@/lib/db";
import type { PaginationParams } from "@/lib/http/pagination";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PreconditionFailedError,
  ValidationError,
} from "@/lib/http/problem";
import { findPersonById } from "@/modules/people/infrastructure/people.repository";
import type {
  CreatePlanInput,
  CreateSubscriptionInput,
  GenerateBatchInstallmentsInput,
  GenerateBatchInstallmentsResultDto,
  GenerateSubscriptionInstallmentInput,
  PlanDto,
  SubscriptionDto,
  UpdatePlanInput,
  UpdateSubscriptionInput,
} from "@/modules/plans/domain/schemas";
import {
  callGenerateMerchantInstallments,
  callGenerateSubscriptionInstallment,
  createPlan,
  createSubscription,
  findPlanById,
  findSubscriptionById,
  listPlans,
  listSubscriptions,
  updatePlanWithVersion,
  updateSubscription,
} from "@/modules/plans/infrastructure/plans.repository";
import type { PurchaseDetailDto } from "@/modules/purchases/domain/schemas";
import { findPurchaseDetailById } from "@/modules/purchases/infrastructure/purchases.repository";

export async function listMerchantPlans(
  ctx: { userId: string; merchantId: string },
  pagination: PaginationParams,
): Promise<{ items: PlanDto[]; next_cursor: string | null }> {
  return withTenant(ctx, async (tx) => listPlans(tx, ctx.merchantId, pagination));
}

export async function getMerchantPlan(
  ctx: { userId: string; merchantId: string },
  planId: string,
): Promise<PlanDto> {
  return withTenant(ctx, async (tx) => {
    const plan = await findPlanById(tx, ctx.merchantId, planId);
    if (!plan) {
      throw new NotFoundError("Plan not found");
    }
    return plan;
  });
}

export async function createMerchantPlan(
  ctx: { userId: string; merchantId: string },
  input: CreatePlanInput,
): Promise<PlanDto> {
  return withTenant(ctx, async (tx, session) => {
    if (session.role !== "owner" && session.role !== "admin") {
      throw new ForbiddenError("Only owner or admin can manage plans");
    }

    return createPlan(tx, {
      merchantId: ctx.merchantId,
      name: input.name,
      amountCentavos: BigInt(input.amount_centavos),
      billingDay: input.billing_day,
      active: input.active,
    });
  });
}

export async function updateMerchantPlan(
  ctx: { userId: string; merchantId: string },
  planId: string,
  expectedVersion: number,
  input: UpdatePlanInput,
): Promise<PlanDto> {
  return withTenant(ctx, async (tx, session) => {
    if (session.role !== "owner" && session.role !== "admin") {
      throw new ForbiddenError("Only owner or admin can manage plans");
    }

    const updated = await updatePlanWithVersion(tx, {
      merchantId: ctx.merchantId,
      planId,
      expectedVersion,
      name: input.name,
      amountCentavos: input.amount_centavos !== undefined ? BigInt(input.amount_centavos) : undefined,
      billingDay: input.billing_day,
      active: input.active,
    });

    if (updated) {
      return updated;
    }

    const existing = await findPlanById(tx, ctx.merchantId, planId);
    if (!existing) {
      throw new NotFoundError("Plan not found");
    }

    throw new PreconditionFailedError("Plan ETag does not match current version");
  });
}

export async function listMerchantSubscriptions(
  ctx: { userId: string; merchantId: string },
  pagination: PaginationParams,
): Promise<{ items: SubscriptionDto[]; next_cursor: string | null }> {
  return withTenant(ctx, async (tx) => listSubscriptions(tx, ctx.merchantId, pagination));
}

export async function getMerchantSubscription(
  ctx: { userId: string; merchantId: string },
  subscriptionId: string,
): Promise<SubscriptionDto> {
  return withTenant(ctx, async (tx) => {
    const sub = await findSubscriptionById(tx, ctx.merchantId, subscriptionId);
    if (!sub) {
      throw new NotFoundError("Subscription not found");
    }
    return sub;
  });
}

export async function createMerchantSubscription(
  ctx: { userId: string; merchantId: string },
  input: CreateSubscriptionInput,
): Promise<SubscriptionDto> {
  return withTenant(ctx, async (tx, session) => {
    if (session.role !== "owner" && session.role !== "admin") {
      throw new ForbiddenError("Only owner or admin can manage subscriptions");
    }

    const plan = await findPlanById(tx, ctx.merchantId, input.plan_id);
    if (!plan) {
      throw new NotFoundError("Plan not found");
    }
    if (!plan.active) {
      throw new ValidationError("Cannot subscribe to an inactive plan", "PLAN_INACTIVE");
    }

    const beneficiary = await findPersonById(tx, ctx.merchantId, input.beneficiary_person_id);
    if (!beneficiary) {
      throw new NotFoundError("Beneficiary person not found");
    }
    if (beneficiary.anonymized_at !== null) {
      throw new ConflictError("Beneficiary person has been anonymized", "PERSON_ANONYMIZED");
    }

    if (input.payer_person_id) {
      const payer = await findPersonById(tx, ctx.merchantId, input.payer_person_id);
      if (!payer) {
        throw new NotFoundError("Payer person not found");
      }
      if (payer.anonymized_at !== null) {
        throw new ConflictError("Payer person has been anonymized", "PERSON_ANONYMIZED");
      }
    }

    return createSubscription(tx, {
      merchantId: ctx.merchantId,
      planId: input.plan_id,
      beneficiaryPersonId: input.beneficiary_person_id,
      payerPersonId: input.payer_person_id ?? null,
    });
  });
}

export async function updateMerchantSubscription(
  ctx: { userId: string; merchantId: string },
  subscriptionId: string,
  input: UpdateSubscriptionInput,
): Promise<SubscriptionDto> {
  return withTenant(ctx, async (tx, session) => {
    if (session.role !== "owner" && session.role !== "admin") {
      throw new ForbiddenError("Only owner or admin can manage subscriptions");
    }

    const existing = await findSubscriptionById(tx, ctx.merchantId, subscriptionId);
    if (!existing) {
      throw new NotFoundError("Subscription not found");
    }

    if (existing.status === "cancelled") {
      throw new ValidationError(
        "Cancelled subscription is terminal and cannot be modified",
        "SUBSCRIPTION_CANCELLED",
      );
    }

    if (input.payer_person_id) {
      const payer = await findPersonById(tx, ctx.merchantId, input.payer_person_id);
      if (!payer) {
        throw new NotFoundError("Payer person not found");
      }
      if (payer.anonymized_at !== null) {
        throw new ConflictError("Payer person has been anonymized", "PERSON_ANONYMIZED");
      }
    }

    const now = new Date();
    let pausedAt: Date | null | undefined;
    let cancelledAt: Date | null | undefined;

    if (input.status === "paused") {
      pausedAt = now;
    } else if (input.status === "active") {
      pausedAt = null;
    } else if (input.status === "cancelled") {
      cancelledAt = now;
    }

    return updateSubscription(tx, {
      subscriptionId,
      payerPersonId: input.payer_person_id,
      status: input.status,
      pausedAt,
      cancelledAt,
    });
  });
}

export async function generateMerchantSubscriptionInstallment(
  ctx: { userId: string; merchantId: string },
  subscriptionId: string,
  idempotencyKey: string,
  input: GenerateSubscriptionInstallmentInput,
): Promise<{ purchase: PurchaseDetailDto; period_key: string; created: boolean }> {
  return withTenant(ctx, async (tx) => {
    const generated = await callGenerateSubscriptionInstallment(tx, {
      subscriptionId,
      periodKey: input.period_key,
      idempotencyKey,
    });

    const purchase = await findPurchaseDetailById(tx, ctx.merchantId, generated.purchase_id);
    if (!purchase) {
      throw new NotFoundError("Generated installment purchase not found");
    }

    return {
      purchase,
      period_key: generated.period_key,
      created: generated.created,
    };
  });
}

export async function generateMerchantDueInstallments(
  ctx: { userId: string; merchantId: string },
  input: GenerateBatchInstallmentsInput,
): Promise<GenerateBatchInstallmentsResultDto> {
  return withTenant(ctx, async (tx) =>
    callGenerateMerchantInstallments(tx, input.target_date),
  );
}
