import { withTenant } from "@/lib/db";
import { ForbiddenError, NotFoundError } from "@/lib/http/problem";
import type { UserMerchantDto } from "@/modules/identity/domain/schemas";
import { listUserMerchants } from "@/modules/identity/infrastructure/identity.repository";
import type {
  CreateMerchantInput,
  MerchantDto,
  UpdateMerchantInput,
} from "@/modules/merchants/domain/schemas";
import {
  createMerchantForOwner,
  getMerchantById,
  updateMerchant,
} from "@/modules/merchants/infrastructure/merchants.repository";

export async function listMyMerchants(userId: string): Promise<UserMerchantDto[]> {
  return listUserMerchants(userId);
}

export async function createNewMerchant(
  userId: string,
  input: CreateMerchantInput,
): Promise<{ merchant: MerchantDto; member_id: string }> {
  const created = await createMerchantForOwner({
    ownerUserId: userId,
    name: input.name,
    timezone: input.timezone,
  });

  const merchant = await withTenant(
    { userId, merchantId: created.merchantId },
    async (tx) => getMerchantById(tx, created.merchantId),
  );

  if (!merchant) {
    throw new NotFoundError("Created merchant could not be loaded");
  }

  return {
    merchant,
    member_id: created.memberId,
  };
}

export async function getCurrentMerchant(ctx: {
  userId: string;
  merchantId: string;
}): Promise<MerchantDto> {
  return withTenant(ctx, async (tx) => {
    const merchant = await getMerchantById(tx, ctx.merchantId);
    if (!merchant) {
      throw new NotFoundError("Merchant not found");
    }
    return merchant;
  });
}

export async function updateCurrentMerchant(
  ctx: { userId: string; merchantId: string },
  input: UpdateMerchantInput,
): Promise<MerchantDto> {
  return withTenant(ctx, async (tx, session) => {
    if (session.role !== "owner" && session.role !== "admin") {
      throw new ForbiddenError("Only owner or admin can update merchant");
    }
    return updateMerchant(tx, {
      merchantId: ctx.merchantId,
      name: input.name,
      timezone: input.timezone,
    });
  });
}
