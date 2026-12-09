import { withTenant } from "@/lib/db";
import type { PaginationParams } from "@/lib/http/pagination";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/http/problem";
import { findPersonById } from "@/modules/people/infrastructure/people.repository";
import type {
  CancelPurchaseResultDto,
  CreatePurchaseInput,
  PurchaseDetailDto,
  PurchaseDto,
  PurchaseProgressDto,
} from "@/modules/purchases/domain/schemas";
import { splitAmountEqually } from "@/modules/purchases/domain/split";
import {
  cancelPurchaseDb,
  createPurchaseAggregate,
  findPurchaseByIdempotencyKey,
  findPurchaseDetailById,
  getPurchaseProgress,
  listPurchases,
} from "@/modules/purchases/infrastructure/purchases.repository";

function formatContributionConcept(baseConcept: string, seq: number, totalParts: number): string {
  if (totalParts === 1) {
    return baseConcept.slice(0, 40).trim() || "Pago Notzara";
  }
  const suffix = ` (${seq}/${totalParts})`;
  const maxPrefixLen = Math.max(1, 40 - suffix.length);
  const prefix = baseConcept.slice(0, maxPrefixLen).trim() || "Parte";
  return `${prefix}${suffix}`.slice(0, 40);
}

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  const err = error as { code?: unknown; meta?: { code?: unknown }; message?: unknown };
  if (err.code === "P2002" || err.code === "23505" || err.meta?.code === "23505") {
    return true;
  }
  if (typeof err.message === "string" && /PostgresError\s*\{\s*code:\s*"23505"/i.test(err.message)) {
    return true;
  }
  return false;
}

export async function listMerchantPurchases(
  ctx: { userId: string; merchantId: string },
  pagination: PaginationParams,
): Promise<{ items: PurchaseDto[]; next_cursor: string | null }> {
  return withTenant(ctx, async (tx) => listPurchases(tx, ctx.merchantId, pagination));
}

export async function getMerchantPurchase(
  ctx: { userId: string; merchantId: string },
  purchaseId: string,
): Promise<PurchaseDetailDto> {
  return withTenant(ctx, async (tx) => {
    const detail = await findPurchaseDetailById(tx, ctx.merchantId, purchaseId);
    if (!detail) {
      throw new NotFoundError("Purchase not found");
    }
    return detail;
  });
}

export async function getMerchantPurchaseProgress(
  ctx: { userId: string; merchantId: string },
  purchaseId: string,
): Promise<PurchaseProgressDto> {
  return withTenant(ctx, async (tx) => {
    const progress = await getPurchaseProgress(tx, ctx.merchantId, purchaseId);
    if (!progress) {
      throw new NotFoundError("Purchase not found");
    }
    return progress;
  });
}

export async function cancelMerchantPurchase(
  ctx: { userId: string; merchantId: string },
  purchaseId: string,
  reason: string,
): Promise<CancelPurchaseResultDto> {
  return withTenant(ctx, async (tx) => cancelPurchaseDb(tx, purchaseId, reason));
}

export async function createMerchantPurchase(
  ctx: { userId: string; merchantId: string },
  idempotencyKey: string,
  input: CreatePurchaseInput,
): Promise<{ purchase: PurchaseDetailDto; replayed: boolean }> {
  try {
    return await withTenant(ctx, async (tx, session) => {
      const existing = await findPurchaseByIdempotencyKey(tx, ctx.merchantId, idempotencyKey);
      if (existing) {
        return { purchase: existing, replayed: true };
      }

      const productIds = Array.from(
        new Set(
          input.items
            .map((item) => item.product_id)
            .filter((id): id is string => id !== undefined),
        ),
      );

      const productsById = new Map<
        string,
        { id: string; name: string; priceCentavos: bigint; active: boolean; isSolidaryEligible: boolean }
      >();

      if (productIds.length > 0) {
        const products = await tx.product.findMany({
          where: {
            merchantId: ctx.merchantId,
            id: { in: productIds },
          },
        });
        for (const product of products) {
          productsById.set(product.id, {
            id: product.id,
            name: product.name,
            priceCentavos: product.priceCentavos,
            active: product.active,
            isSolidaryEligible: product.isSolidaryEligible,
          });
        }
      }

      const resolvedItems: Array<{
        productId: string | null;
        productName: string;
        quantity: number;
        unitPriceCentavos: bigint;
        lineTotalCentavos: bigint;
      }> = [];

      let totalCentavos = 0n;

      for (const item of input.items) {
        if (item.product_id) {
          const product = productsById.get(item.product_id);
          if (!product) {
            throw new NotFoundError("Referenced product not found");
          }
          if (!product.active) {
            throw new ValidationError("Referenced product is inactive", "PRODUCT_INACTIVE");
          }
          if (input.kind === "solidary" && !product.isSolidaryEligible) {
            throw new ValidationError(
              "Product is not eligible for solidary purchases",
              "PRODUCT_NOT_SOLIDARY_ELIGIBLE",
            );
          }

          const lineTotal = BigInt(item.quantity) * product.priceCentavos;
          totalCentavos += lineTotal;
          resolvedItems.push({
            productId: product.id,
            productName: product.name,
            quantity: item.quantity,
            unitPriceCentavos: product.priceCentavos,
            lineTotalCentavos: lineTotal,
          });
        } else {
          const unitPrice = BigInt(item.unit_price_centavos ?? 0);
          const productName = item.product_name ?? "Concepto";
          const lineTotal = BigInt(item.quantity) * unitPrice;
          totalCentavos += lineTotal;
          resolvedItems.push({
            productId: null,
            productName,
            quantity: item.quantity,
            unitPriceCentavos: unitPrice,
            lineTotalCentavos: lineTotal,
          });
        }
      }

      if (totalCentavos < BigInt(input.parts_count)) {
        throw new ValidationError(
          "Purchase total in centavos must be at least parts_count",
          "VALIDATION_ERROR",
        );
      }

      if (input.beneficiary_person_id) {
        const beneficiary = await findPersonById(tx, ctx.merchantId, input.beneficiary_person_id);
        if (!beneficiary) {
          throw new NotFoundError("Beneficiary person not found");
        }
        if (beneficiary.anonymized_at !== null) {
          throw new ConflictError("Beneficiary person has been anonymized", "PERSON_ANONYMIZED");
        }
      }

      const payerIds = input.payer_person_ids ?? [];
      for (const payerId of payerIds) {
        if (payerId) {
          const payer = await findPersonById(tx, ctx.merchantId, payerId);
          if (!payer) {
            throw new NotFoundError("Payer person not found");
          }
          if (payer.anonymized_at !== null) {
            throw new ConflictError("Payer person has been anonymized", "PERSON_ANONYMIZED");
          }
        }
      }

      const shares = splitAmountEqually(totalCentavos, input.parts_count);
      const baseConcept = (input.concept ?? resolvedItems[0]?.productName ?? "Compra Notzara").slice(0, 120);
      const expiresAt = new Date(Date.now() + input.expires_in_seconds * 1000);

      const contributions = shares.map((share, idx) => ({
        sequenceNo: idx + 1,
        payerPersonId: payerIds[idx] ?? null,
        amountCentavos: share,
        concept: formatContributionConcept(baseConcept, idx + 1, input.parts_count),
      }));

      const purchase = await createPurchaseAggregate(tx, {
        merchantId: ctx.merchantId,
        kind: input.kind,
        totalCentavos,
        beneficiaryPersonId: input.beneficiary_person_id ?? null,
        idempotencyKey,
        concept: baseConcept,
        expiresAt,
        createdByMemberId: session.memberId,
        items: resolvedItems,
        contributions,
      });

      return { purchase, replayed: false };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const replayed = await withTenant(ctx, async (tx) =>
        findPurchaseByIdempotencyKey(tx, ctx.merchantId, idempotencyKey),
      );
      if (replayed) {
        return { purchase: replayed, replayed: true };
      }
    }
    throw error;
  }
}
