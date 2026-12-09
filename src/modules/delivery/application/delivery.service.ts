import { withTenant } from "@/lib/db";
import type { PaginationParams } from "@/lib/http/pagination";
import { NotFoundError } from "@/lib/http/problem";
import type {
  DeliveryDto,
  RedeemSolidaryUnitInput,
  RegisterDeliveryInput,
  RegisterDeliveryResultDto,
  SolidaryUnitDto,
  SolidaryUnitStatus,
  VoidSolidaryUnitInput,
} from "@/modules/delivery/domain/schemas";
import {
  callRedeemSolidaryUnit,
  callRegisterDelivery,
  callVoidSolidaryUnit,
  findPurchaseDelivery,
  listSolidaryUnits,
} from "@/modules/delivery/infrastructure/delivery.repository";

export async function registerMerchantDelivery(
  ctx: { userId: string; merchantId: string },
  purchaseId: string,
  input: RegisterDeliveryInput,
): Promise<RegisterDeliveryResultDto> {
  return withTenant(ctx, async (tx) =>
    callRegisterDelivery(tx, ctx.merchantId, purchaseId, input.notes ?? null),
  );
}

export async function getMerchantPurchaseDelivery(
  ctx: { userId: string; merchantId: string },
  purchaseId: string,
): Promise<DeliveryDto> {
  return withTenant(ctx, async (tx) => {
    const found = await findPurchaseDelivery(tx, ctx.merchantId, purchaseId);
    if (!found) {
      throw new NotFoundError("Delivery not found");
    }
    return found;
  });
}

export async function listMerchantSolidaryUnits(
  ctx: { userId: string; merchantId: string },
  pagination: PaginationParams,
  status?: SolidaryUnitStatus,
): Promise<{ items: SolidaryUnitDto[]; next_cursor: string | null }> {
  return withTenant(ctx, async (tx) =>
    listSolidaryUnits(tx, ctx.merchantId, pagination, status),
  );
}

export async function redeemMerchantSolidaryUnit(
  ctx: { userId: string; merchantId: string },
  input: RedeemSolidaryUnitInput,
): Promise<SolidaryUnitDto> {
  return withTenant(ctx, async (tx) => callRedeemSolidaryUnit(tx, input.code));
}

export async function voidMerchantSolidaryUnit(
  ctx: { userId: string; merchantId: string },
  unitId: string,
  input: VoidSolidaryUnitInput,
): Promise<SolidaryUnitDto> {
  return withTenant(ctx, async (tx) =>
    callVoidSolidaryUnit(tx, unitId, input.reason ?? null),
  );
}
