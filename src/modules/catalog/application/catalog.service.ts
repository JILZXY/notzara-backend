import { withTenant } from "@/lib/db";
import type { PaginationParams } from "@/lib/http/pagination";
import { ForbiddenError, NotFoundError, PreconditionFailedError } from "@/lib/http/problem";
import type {
  CreateProductInput,
  ProductDto,
  UpdateProductInput,
} from "@/modules/catalog/domain/schemas";
import {
  createProduct,
  findProductById,
  listProducts,
  updateProductWithVersion,
} from "@/modules/catalog/infrastructure/catalog.repository";

export async function listMerchantProducts(
  ctx: { userId: string; merchantId: string },
  pagination: PaginationParams,
): Promise<{ items: ProductDto[]; next_cursor: string | null }> {
  return withTenant(ctx, async (tx) => listProducts(tx, ctx.merchantId, pagination));
}

export async function getMerchantProduct(
  ctx: { userId: string; merchantId: string },
  productId: string,
): Promise<ProductDto> {
  return withTenant(ctx, async (tx) => {
    const product = await findProductById(tx, ctx.merchantId, productId);
    if (!product) {
      throw new NotFoundError("Product not found");
    }
    return product;
  });
}

export async function createMerchantProduct(
  ctx: { userId: string; merchantId: string },
  input: CreateProductInput,
): Promise<ProductDto> {
  return withTenant(ctx, async (tx, session) => {
    if (session.role !== "owner" && session.role !== "admin") {
      throw new ForbiddenError("Only owner or admin can manage catalog products");
    }

    return createProduct(tx, {
      merchantId: ctx.merchantId,
      name: input.name,
      description: input.description ?? null,
      priceCentavos: BigInt(input.price_centavos),
      isSolidaryEligible: input.is_solidary_eligible,
      active: input.active,
    });
  });
}

export async function updateMerchantProduct(
  ctx: { userId: string; merchantId: string },
  productId: string,
  expectedVersion: number,
  input: UpdateProductInput,
): Promise<ProductDto> {
  return withTenant(ctx, async (tx, session) => {
    if (session.role !== "owner" && session.role !== "admin") {
      throw new ForbiddenError("Only owner or admin can manage catalog products");
    }

    const updated = await updateProductWithVersion(tx, {
      merchantId: ctx.merchantId,
      productId,
      expectedVersion,
      name: input.name,
      description: input.description,
      priceCentavos: input.price_centavos !== undefined ? BigInt(input.price_centavos) : undefined,
      isSolidaryEligible: input.is_solidary_eligible,
      active: input.active,
    });

    if (updated) {
      return updated;
    }

    const existing = await findProductById(tx, ctx.merchantId, productId);
    if (!existing) {
      throw new NotFoundError("Product not found");
    }

    throw new PreconditionFailedError("Product ETag does not match current version");
  });
}
