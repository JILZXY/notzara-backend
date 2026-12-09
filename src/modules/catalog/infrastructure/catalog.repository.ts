import type { Prisma, Product } from "@prisma/client";
import { buildCursorWhere, toCursorPage, type PaginationParams } from "@/lib/http/pagination";
import type { ProductDto } from "@/modules/catalog/domain/schemas";

export function mapProductDto(row: Product): ProductDto {
  return {
    id: row.id,
    merchant_id: row.merchantId,
    name: row.name,
    description: row.description,
    price_centavos: Number(row.priceCentavos),
    is_solidary_eligible: row.isSolidaryEligible,
    active: row.active,
    version: row.version,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export async function listProducts(
  tx: Prisma.TransactionClient,
  merchantId: string,
  pagination: PaginationParams,
): Promise<{ items: ProductDto[]; next_cursor: string | null }> {
  const rows = await tx.product.findMany({
    where: {
      merchantId,
      ...buildCursorWhere(pagination.cursor),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: pagination.limit + 1,
  });

  return toCursorPage(rows, pagination.limit, mapProductDto);
}

export async function findProductById(
  tx: Prisma.TransactionClient,
  merchantId: string,
  productId: string,
): Promise<ProductDto | null> {
  const row = await tx.product.findFirst({
    where: { id: productId, merchantId },
  });
  return row ? mapProductDto(row) : null;
}

export async function createProduct(
  tx: Prisma.TransactionClient,
  input: {
    merchantId: string;
    name: string;
    description: string | null;
    priceCentavos: bigint;
    isSolidaryEligible: boolean;
    active: boolean;
  },
): Promise<ProductDto> {
  const row = await tx.product.create({
    data: {
      merchantId: input.merchantId,
      name: input.name,
      description: input.description,
      priceCentavos: input.priceCentavos,
      isSolidaryEligible: input.isSolidaryEligible,
      active: input.active,
    },
  });
  return mapProductDto(row);
}

export async function updateProductWithVersion(
  tx: Prisma.TransactionClient,
  input: {
    merchantId: string;
    productId: string;
    expectedVersion: number;
    name?: string;
    description?: string | null;
    priceCentavos?: bigint;
    isSolidaryEligible?: boolean;
    active?: boolean;
  },
): Promise<ProductDto | null> {
  const updated = await tx.product.updateMany({
    where: {
      id: input.productId,
      merchantId: input.merchantId,
      version: input.expectedVersion,
    },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.priceCentavos !== undefined ? { priceCentavos: input.priceCentavos } : {}),
      ...(input.isSolidaryEligible !== undefined
        ? { isSolidaryEligible: input.isSolidaryEligible }
        : {}),
      ...(input.active !== undefined ? { active: input.active } : {}),
      version: { increment: 1 },
      updatedAt: new Date(),
    },
  });

  if (updated.count === 0) {
    return null;
  }

  return findProductById(tx, input.merchantId, input.productId);
}
