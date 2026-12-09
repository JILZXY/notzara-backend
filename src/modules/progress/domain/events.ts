import { z } from "zod";

export const PROGRESS_NOTIFY_CHANNEL = "notzara_progress";

export type SseProgressEventName = "progress" | "paid" | "review_opened" | "delivered";
export type SseEventSource = "initial" | "notify" | "reconnect";

export interface ParsedProgressNotify {
  merchantId: string;
  purchaseId: string;
  status: string;
  event: SseProgressEventName;
}

export interface PurchaseProgressSseData {
  purchase_id: string;
  event: SseProgressEventName;
  status: string;
  source: SseEventSource;
  re_read_url: string;
  emitted_at: string;
}

const notifyPayloadSchema = z.object({
  merchant_id: z.string().uuid(),
  purchase_id: z.string().uuid(),
  status: z.string().min(1),
});

export function mapStatusToSseEvent(status: string): SseProgressEventName | null {
  switch (status) {
    case "paid":
      return "paid";
    case "delivered":
      return "delivered";
    case "review_opened":
    case "review":
      return "review_opened";
    case "open":
    case "partial":
    case "progress":
    case "cancelled":
    case "expired":
      return "progress";
    default:
      return null;
  }
}

export function parseProgressNotifyPayload(raw: string): ParsedProgressNotify | null {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    return null;
  }

  const parsed = notifyPayloadSchema.safeParse(decoded);
  if (!parsed.success) {
    return null;
  }

  const event = mapStatusToSseEvent(parsed.data.status);
  if (!event) {
    return null;
  }

  return {
    merchantId: parsed.data.merchant_id,
    purchaseId: parsed.data.purchase_id,
    status: parsed.data.status,
    event,
  };
}

export function buildProgressSseData(params: {
  purchaseId: string;
  event: SseProgressEventName;
  status: string;
  source: SseEventSource;
  emittedAt?: Date;
}): PurchaseProgressSseData {
  return {
    purchase_id: params.purchaseId,
    event: params.event,
    status: params.status,
    source: params.source,
    re_read_url: `/api/v1/purchases/${params.purchaseId}/progress`,
    emitted_at: (params.emittedAt ?? new Date()).toISOString(),
  };
}

export function formatSseFrame(params: {
  id: string;
  event: SseProgressEventName;
  data: PurchaseProgressSseData;
}): string {
  return `id: ${params.id}\nevent: ${params.event}\ndata: ${JSON.stringify(params.data)}\n\n`;
}
