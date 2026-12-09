import type { Delivery, Prisma, SolidaryUnit } from "@prisma/client";
import { encodeCursor, type PaginationParams } from "@/lib/http/pagination";
import type {
  DeliveryDto,
  RegisterDeliveryResultDto,
  SolidaryUnitDto,
  SolidaryUnitStatus,
} from "@/modules/delivery/domain/schemas";

interface RawRegisterDeliveryRow {
  delivery_id: string;
  purchase_id: string;
  status: RegisterDeliveryResultDto["purchase_status"];
  delivered_at: Date;
  created: boolean;
}

interface RawSolidaryUnitRow {
  id: string;
  merchant_id: string;
  purchase_id: string;
  code: string;
  status: SolidaryUnitStatus;
  redeemed_by_member_id: string | null;
  redeemed_at: Date | null;
  voided_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export function mapDeliveryDto(row: Delivery): DeliveryDto {
  return {
    id: row.id,
    merchant_id: row.merchantId,
    purchase_id: row.purchaseId,
    delivered_by_member_id: row.deliveredByMemberId,
    notes: row.notes,
    delivered_at: row.deliveredAt.toISOString(),
    created_at: row.createdAt.toISOString(),
  };
}

export function mapSolidaryUnitDto(row: SolidaryUnit | RawSolidaryUnitRow): SolidaryUnitDto {
  if ("merchantId" in row) {
    return {
      id: row.id,
      merchant_id: row.merchantId,
      purchase_id: row.purchaseId,
      code: row.code,
      status: row.status,
      redeemed_by_member_id: row.redeemedByMemberId,
      redeemed_at: row.redeemedAt ? row.redeemedAt.toISOString() : null,
      voided_at: row.voidedAt ? row.voidedAt.toISOString() : null,
      created_at: row.createdAt.toISOString(),
      updated_at: row.updatedAt.toISOString(),
    };
  }
  return {
    id: row.id,
    merchant_id: row.merchant_id,
    purchase_id: row.purchase_id,
    code: row.code,
    status: row.status,
    redeemed_by_member_id: row.redeemed_by_member_id,
    redeemed_at: row.redeemed_at ? row.redeemed_at.toISOString() : null,
    voided_at: row.voided_at ? row.voided_at.toISOString() : null,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export async function callRegisterDelivery(
  tx: Prisma.TransactionClient,
  merchantId: string,
  purchaseId: string,
  notes: string | null,
): Promise<RegisterDeliveryResultDto> {
  const rows = await tx.$queryRaw<RawRegisterDeliveryRow[]>`
    SELECT
      delivery_id,
      purchase_id,
      status::text AS status,
      delivered_at,
      created
    FROM app.register_delivery(${purchaseId}::uuid, ${notes})
  `;
  const row = rows[0];
  if (!row) {
    throw new Error("register_delivery returned no rows");
  }

  const deliveryRow = await tx.delivery.findFirst({
    where: {
      id: row.delivery_id,
      merchantId,
    },
  });
  if (!deliveryRow) {
    throw new Error("Registered delivery could not be loaded");
  }

  return {
    delivery: mapDeliveryDto(deliveryRow),
    purchase_status: row.status,
    created: row.created,
  };
}

export async function findPurchaseDelivery(
  tx: Prisma.TransactionClient,
  merchantId: string,
  purchaseId: string,
): Promise<DeliveryDto | null> {
  const row = await tx.delivery.findFirst({
    where: {
      merchantId,
      purchaseId,
    },
  });
  return row ? mapDeliveryDto(row) : null;
}

export async function listSolidaryUnits(
  tx: Prisma.TransactionClient,
  merchantId: string,
  pagination: PaginationParams,
  status?: SolidaryUnitStatus,
): Promise<{ items: SolidaryUnitDto[]; next_cursor: string | null }> {
  const takePlusOne = pagination.limit + 1;
  const cursorFilter: Prisma.SolidaryUnitWhereInput = pagination.cursor
    ? {
        OR: [
          { createdAt: { lt: pagination.cursor.createdAt } },
          {
            AND: [
              { createdAt: pagination.cursor.createdAt },
              { id: { lt: pagination.cursor.id } },
            ],
          },
        ],
      }
    : {};

  const rows = await tx.solidaryUnit.findMany({
    where: {
      merchantId,
      ...(status ? { status } : {}),
      ...cursorFilter,
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: takePlusOne,
  });

  const hasMore = rows.length > pagination.limit;
  const pageRows = hasMore ? rows.slice(0, pagination.limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];

  return {
    items: pageRows.map((row) => mapSolidaryUnitDto(row)),
    next_cursor: hasMore && lastRow ? encodeCursor(lastRow.createdAt, lastRow.id) : null,
  };
}

export async function callRedeemSolidaryUnit(
  tx: Prisma.TransactionClient,
  code: string,
): Promise<SolidaryUnitDto> {
  const rows = await tx.$queryRaw<RawSolidaryUnitRow[]>`
    SELECT
      id,
      merchant_id,
      purchase_id,
      code,
      status::text AS status,
      redeemed_by_member_id,
      redeemed_at,
      voided_at,
      created_at,
      updated_at
    FROM app.redeem_unit(${code})
  `;
  const first = rows[0];
  if (!first) {
    throw new Error("redeem_unit returned no rows");
  }
  return mapSolidaryUnitDto(first);
}

export async function callVoidSolidaryUnit(
  tx: Prisma.TransactionClient,
  unitId: string,
  reason: string | null,
): Promise<SolidaryUnitDto> {
  const rows = await tx.$queryRaw<RawSolidaryUnitRow[]>`
    SELECT
      id,
      merchant_id,
      purchase_id,
      code,
      status::text AS status,
      redeemed_by_member_id,
      redeemed_at,
      voided_at,
      created_at,
      updated_at
    FROM app.void_solidary_unit(${unitId}::uuid, ${reason})
  `;
  const first = rows[0];
  if (!first) {
    throw new Error("void_solidary_unit returned no rows");
  }
  return mapSolidaryUnitDto(first);
}
