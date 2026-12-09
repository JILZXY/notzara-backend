import { withTenant } from "@/lib/db";
import type { PaginationParams } from "@/lib/http/pagination";
import { ForbiddenError, ValidationError } from "@/lib/http/problem";
import type {
  AuditChainVerificationDto,
  AuditEventDto,
  ExportPaymentsQueryInput,
  OperationalHealthDto,
} from "@/modules/platform/domain/schemas";
import {
  callGetOperationalHealth,
  callVerifyAuditChain,
  listAuditEvents,
  listPaymentsForCsvExport,
} from "@/modules/platform/infrastructure/platform.repository";

export async function getMerchantOperationalHealth(ctx: {
  userId: string;
  merchantId: string;
}): Promise<OperationalHealthDto> {
  return withTenant(ctx, async (tx, session) => {
    if (session.role !== "owner" && session.role !== "admin") {
      throw new ForbiddenError(
        "Only owner or admin can inspect operational health",
        "FORBIDDEN",
      );
    }
    return callGetOperationalHealth(tx, ctx.merchantId);
  });
}

export async function verifyMerchantAuditChain(ctx: {
  userId: string;
  merchantId: string;
}): Promise<AuditChainVerificationDto> {
  return withTenant(ctx, async (tx, session) => {
    if (session.role !== "owner" && session.role !== "admin") {
      throw new ForbiddenError("Only owner or admin can verify audit chain", "FORBIDDEN");
    }
    return callVerifyAuditChain(tx, ctx.merchantId);
  });
}

export async function listMerchantAuditEvents(
  ctx: { userId: string; merchantId: string },
  pagination: PaginationParams,
  action?: string,
): Promise<{ items: AuditEventDto[]; next_cursor: string | null }> {
  return withTenant(ctx, async (tx, session) => {
    if (session.role !== "owner" && session.role !== "admin") {
      throw new ForbiddenError("Only owner or admin can list audit events", "FORBIDDEN");
    }
    return listAuditEvents(tx, ctx.merchantId, pagination, action);
  });
}

function parseMexicoCityDateStart(dateStr: string): Date {
  const [yearStr, monthStr, dayStr] = dateStr.split("-");
  const year = Number(yearStr);
  const month = Number(monthStr);
  const day = Number(dayStr);
  // Mexico City observes UTC-6 year-round.
  const timestamp = Date.UTC(year, month - 1, day, 6, 0, 0, 0);
  const parsed = new Date(timestamp);
  if (Number.isNaN(parsed.getTime())) {
    throw new ValidationError("Invalid export date value", "VALIDATION_ERROR");
  }
  return parsed;
}

function resolveCsvDateRange(query: ExportPaymentsQueryInput): { start: Date; end: Date } {
  if (query.period) {
    const [yearStr, monthStr] = query.period.split("-");
    const year = Number(yearStr);
    const month = Number(monthStr);
    const start = new Date(Date.UTC(year, month - 1, 1, 6, 0, 0, 0));
    const end = new Date(Date.UTC(year, month, 1, 6, 0, 0, 0));
    return { start, end };
  }

  const now = new Date();
  const start = query.from
    ? parseMexicoCityDateStart(query.from)
    : new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
  const end = query.to
    ? new Date(parseMexicoCityDateStart(query.to).getTime() + 24 * 60 * 60 * 1000)
    : new Date(now.getTime() + 24 * 60 * 60 * 1000);

  if (end <= start) {
    throw new ValidationError("to date must be on or after from date", "VALIDATION_ERROR");
  }
  return { start, end };
}

function escapeCsvCell(value: string | number | null): string {
  if (value === null || value === undefined) {
    return "";
  }
  let text = String(value);
  if (/^[=+\-@]/.test(text)) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

export async function exportMerchantPaymentsCsv(
  ctx: { userId: string; merchantId: string },
  query: ExportPaymentsQueryInput,
): Promise<string> {
  const range = resolveCsvDateRange(query);

  const rows = await withTenant(ctx, async (tx, session) => {
    if (session.role !== "owner" && session.role !== "admin") {
      throw new ForbiddenError("Only owner or admin can export payments CSV", "FORBIDDEN");
    }
    return listPaymentsForCsvExport(tx, ctx.merchantId, range);
  });

  const header = [
    "payment_tx_id",
    "confirmed_at",
    "classification",
    "amount_centavos",
    "purchase_id",
    "purchase_kind",
    "purchase_status",
    "contribution_id",
    "sequence_no",
    "concept",
  ].join(",");

  const lines = rows.map((row) =>
    [
      escapeCsvCell(row.payment_tx_id),
      escapeCsvCell(row.confirmed_at),
      escapeCsvCell(row.classification),
      escapeCsvCell(row.amount_centavos),
      escapeCsvCell(row.purchase_id),
      escapeCsvCell(row.purchase_kind),
      escapeCsvCell(row.purchase_status),
      escapeCsvCell(row.contribution_id),
      escapeCsvCell(row.sequence_no),
      escapeCsvCell(row.concept),
    ].join(","),
  );

  return `${[header, ...lines].join("\r\n")}\r\n`;
}
