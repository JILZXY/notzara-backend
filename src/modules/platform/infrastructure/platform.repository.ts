import type { AuditEvent, Prisma } from "@prisma/client";
import { encodeCursor, type PaginationParams } from "@/lib/http/pagination";
import type {
  AuditChainVerificationDto,
  AuditEventDto,
  OperationalHealthDto,
  PaymentCsvRow,
} from "@/modules/platform/domain/schemas";

interface RawOperationalHealthRow {
  merchant_id: string;
  open_review_cases: number;
  unknown_payment_requests: number;
  outbox_pending: number;
  outbox_processing: number;
  outbox_dead: number;
  webhooks_received: number;
  webhooks_unmatched: number;
  webhooks_invalid: number;
  webhooks_failed: number;
  webhooks_pending_purge: number;
  audit_chain_valid: boolean;
  audit_total_events: bigint;
  audit_broken_seq: bigint | null;
}

interface RawVerifyAuditRow {
  valid: boolean;
  total_events: bigint;
  broken_seq: bigint | null;
}

export function mapAuditEventDto(row: AuditEvent): AuditEventDto {
  return {
    id: row.id,
    merchant_id: row.merchantId,
    seq: Number(row.seq),
    actor_type: row.actorType,
    actor_id: row.actorId,
    action: row.action,
    entity_type: row.entityType,
    entity_id: row.entityId,
    detail:
      row.detail && typeof row.detail === "object" && !Array.isArray(row.detail)
        ? (row.detail as Record<string, unknown>)
        : {},
    prev_hash: row.prevHash,
    event_hash: row.eventHash,
    created_at: row.createdAt.toISOString(),
  };
}

export async function callGetOperationalHealth(
  tx: Prisma.TransactionClient,
  merchantId: string,
): Promise<OperationalHealthDto> {
  const rows = await tx.$queryRaw<RawOperationalHealthRow[]>`
    SELECT * FROM app.get_operational_health(${merchantId}::uuid)
  `;
  const first = rows[0];
  if (!first) {
    throw new Error("get_operational_health returned no rows");
  }
  return {
    merchant_id: first.merchant_id,
    open_review_cases: Number(first.open_review_cases),
    unknown_payment_requests: Number(first.unknown_payment_requests),
    outbox: {
      pending: Number(first.outbox_pending),
      processing: Number(first.outbox_processing),
      dead: Number(first.outbox_dead),
    },
    webhooks: {
      received: Number(first.webhooks_received),
      unmatched: Number(first.webhooks_unmatched),
      invalid: Number(first.webhooks_invalid),
      failed: Number(first.webhooks_failed),
      pending_purge: Number(first.webhooks_pending_purge),
    },
    audit_chain: {
      valid: first.audit_chain_valid,
      total_events: Number(first.audit_total_events),
      broken_seq: first.audit_broken_seq !== null ? Number(first.audit_broken_seq) : null,
    },
  };
}

export async function callVerifyAuditChain(
  tx: Prisma.TransactionClient,
  merchantId: string,
): Promise<AuditChainVerificationDto> {
  const rows = await tx.$queryRaw<RawVerifyAuditRow[]>`
    SELECT valid, total_events, broken_seq
    FROM app.verify_audit_chain(${merchantId}::uuid)
  `;
  const first = rows[0];
  if (!first) {
    throw new Error("verify_audit_chain returned no rows");
  }
  return {
    valid: first.valid,
    total_events: Number(first.total_events),
    broken_seq: first.broken_seq !== null ? Number(first.broken_seq) : null,
  };
}

export async function listAuditEvents(
  tx: Prisma.TransactionClient,
  merchantId: string,
  pagination: PaginationParams,
  action?: string,
): Promise<{ items: AuditEventDto[]; next_cursor: string | null }> {
  const takePlusOne = pagination.limit + 1;
  const cursorFilter: Prisma.AuditEventWhereInput = pagination.cursor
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

  const rows = await tx.auditEvent.findMany({
    where: {
      merchantId,
      ...(action ? { action } : {}),
      ...cursorFilter,
    },
    orderBy: [{ seq: "desc" }, { id: "desc" }],
    take: takePlusOne,
  });

  const hasMore = rows.length > pagination.limit;
  const pageRows = hasMore ? rows.slice(0, pagination.limit) : rows;
  const lastRow = pageRows[pageRows.length - 1];

  return {
    items: pageRows.map((row) => mapAuditEventDto(row)),
    next_cursor: hasMore && lastRow ? encodeCursor(lastRow.createdAt, lastRow.id) : null,
  };
}

export async function listPaymentsForCsvExport(
  tx: Prisma.TransactionClient,
  merchantId: string,
  range: { start: Date; end: Date },
): Promise<PaymentCsvRow[]> {
  const rows = await tx.paymentTx.findMany({
    where: {
      merchantId,
      confirmedAt: {
        gte: range.start,
        lt: range.end,
      },
    },
    include: {
      purchase: {
        select: {
          kind: true,
          status: true,
          concept: true,
        },
      },
      contribution: {
        select: {
          sequenceNo: true,
          concept: true,
        },
      },
    },
    orderBy: [{ confirmedAt: "asc" }, { id: "asc" }],
    take: 5000,
  });

  return rows.map((row) => ({
    payment_tx_id: row.id,
    confirmed_at: row.confirmedAt.toISOString(),
    classification: row.classification,
    amount_centavos: Number(row.amountCentavos),
    purchase_id: row.purchaseId,
    purchase_kind: row.purchase?.kind ?? null,
    purchase_status: row.purchase?.status ?? null,
    contribution_id: row.contributionId,
    sequence_no: row.contribution?.sequenceNo ?? null,
    concept: row.contribution?.concept ?? row.purchase?.concept ?? row.discrepancyDetail ?? "",
  }));
}
