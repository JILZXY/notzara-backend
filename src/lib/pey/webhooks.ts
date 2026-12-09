import { z } from "zod";
import { peyPesosToCentavos } from "./money";

export interface ParsedPeyWebhook {
  eventType: string;
  isPaidEvent: boolean;
  peyTransactionId: string | null;
  peyResourceId: string | null;
  amountCentavos: number | null;
  numRef: string | null;
  bankAccountId: string | null;
  confirmedAt: Date | null;
  rawPayload: Record<string, unknown>;
}

const rawEnvelopeSchema = z.record(z.string(), z.unknown());

function pickString(obj: Record<string, unknown>, keys: string[]): string | null {
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

function parseDateValue(val: unknown): Date | null {
  if (typeof val === "string" && val.trim().length > 0) {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof val === "number" && Number.isFinite(val)) {
    const ms = val > 1_000_000_000_000 ? val : val * 1000;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

/**
 * Parses and normalizes an incoming Pey webhook JSON payload behind the Pey adapter boundary.
 * Pey amount fields are strictly converted from decimal pesos to integer centavos here.
 */
export function parsePeyWebhookPayload(rawBody: string): ParsedPeyWebhook {
  let decoded: unknown;
  try {
    decoded = JSON.parse(rawBody);
  } catch {
    throw new Error("Malformed Pey webhook JSON body");
  }

  const envelope = rawEnvelopeSchema.parse(decoded);
  const nestedData =
    envelope.data && typeof envelope.data === "object" && !Array.isArray(envelope.data)
      ? (envelope.data as Record<string, unknown>)
      : envelope;

  const eventType =
    pickString(envelope, ["eventType", "event_type", "type", "event"]) ??
    pickString(nestedData, ["eventType", "event_type", "type", "event"]) ??
    "unknown";

  const statusText = (
    pickString(nestedData, ["status"]) ??
    pickString(envelope, ["status"]) ??
    ""
  ).toLowerCase();

  const isPaidEvent =
    /(paid|completed|settled|succeeded)/i.test(eventType) ||
    (eventType === "unknown" && statusText === "paid");

  const peyTransactionId =
    pickString(nestedData, ["transactionId", "peyTransactionId", "txId", "id"]) ??
    pickString(envelope, ["transactionId", "peyTransactionId", "txId"]);

  const peyResourceId =
    pickString(nestedData, ["qrId", "pushId", "resourceId", "peyResourceId"]) ??
    pickString(envelope, ["qrId", "pushId", "resourceId", "peyResourceId"]);

  const numRef =
    pickString(nestedData, ["numRef", "reference", "ref"]) ??
    pickString(envelope, ["numRef", "reference", "ref"]);

  const bankAccountId =
    pickString(nestedData, ["bankAccountId", "accountId"]) ??
    pickString(envelope, ["bankAccountId", "accountId"]);

  const rawAmount = nestedData.amount ?? envelope.amount;
  let amountCentavos: number | null = null;
  if (typeof rawAmount === "number" || typeof rawAmount === "string") {
    amountCentavos = peyPesosToCentavos(rawAmount);
  }

  const confirmedAt =
    parseDateValue(
      nestedData.confirmedAt ??
        nestedData.paidAt ??
        nestedData.timestamp ??
        envelope.confirmedAt ??
        envelope.paidAt ??
        envelope.timestamp,
    ) ?? null;

  if (isPaidEvent) {
    if (!peyTransactionId) {
      throw new Error("Paid Pey webhook missing transactionId");
    }
    if (amountCentavos === null) {
      throw new Error("Paid Pey webhook missing positive amount");
    }
  }

  return {
    eventType,
    isPaidEvent,
    peyTransactionId,
    peyResourceId,
    amountCentavos,
    numRef,
    bankAccountId,
    confirmedAt,
    rawPayload: envelope,
  };
}
