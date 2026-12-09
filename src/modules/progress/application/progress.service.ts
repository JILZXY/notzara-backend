import { NotFoundError } from "@/lib/http/problem";
import {
  buildProgressSseData,
  formatSseFrame,
  mapStatusToSseEvent,
  type SseEventSource,
} from "@/modules/progress/domain/events";
import { getProgressNotifyBus } from "@/modules/progress/infrastructure/pg-notify-listener";
import { getMerchantPurchaseProgress } from "@/modules/purchases/application/purchases.service";

const DEFAULT_HEARTBEAT_MS = 15_000;

export async function openPurchaseProgressStream(
  ctx: { userId: string; merchantId: string },
  purchaseId: string,
  options: {
    signal: AbortSignal;
    lastEventId?: string | null;
    heartbeatMs?: number;
  },
): Promise<ReadableStream<Uint8Array>> {
  // Enforce tenant isolation and existence via v_purchase_progress before opening stream.
  const initialProgress = await getMerchantPurchaseProgress(ctx, purchaseId);

  const bus = getProgressNotifyBus();
  await bus.ensureConnected();

  const encoder = new TextEncoder();
  const heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;

  let closed = false;
  let seq = 0;
  let unsubscribe: (() => void) | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let abortHandler: (() => void) | null = null;

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const cleanup = () => {
        if (closed) {
          return;
        }
        closed = true;
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
        if (heartbeatTimer) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
        if (abortHandler) {
          options.signal.removeEventListener("abort", abortHandler);
          abortHandler = null;
        }
        try {
          controller.close();
        } catch {
          // Stream may already be closed by runtime.
        }
      };

      const nextEventId = (): string => {
        seq += 1;
        return `${Date.now()}-${seq}`;
      };

      const enqueueRaw = (chunk: string): void => {
        if (closed) {
          return;
        }
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          cleanup();
        }
      };

      const enqueueSyncFrame = (status: string, source: SseEventSource): void => {
        const event = mapStatusToSseEvent(status) ?? "progress";
        enqueueRaw(
          formatSseFrame({
            id: nextEventId(),
            event,
            data: buildProgressSseData({
              purchaseId,
              event,
              status,
              source,
            }),
          }),
        );
      };

      const handleReconnect = async (): Promise<void> => {
        if (closed) {
          return;
        }
        try {
          const fresh = await getMerchantPurchaseProgress(ctx, purchaseId);
          if (closed) {
            return;
          }
          enqueueSyncFrame(fresh.status, "reconnect");
        } catch (error) {
          if (error instanceof NotFoundError) {
            cleanup();
          }
        }
      };

      abortHandler = () => cleanup();
      options.signal.addEventListener("abort", abortHandler, { once: true });

      if (options.signal.aborted) {
        cleanup();
        return;
      }

      // Register listener before emitting initial frame so no notify between read and listen is lost.
      unsubscribe = bus.subscribe(ctx.merchantId, purchaseId, {
        onNotify: (evt) => {
          enqueueRaw(
            formatSseFrame({
              id: nextEventId(),
              event: evt.event,
              data: buildProgressSseData({
                purchaseId,
                event: evt.event,
                status: evt.status,
                source: "notify",
              }),
            }),
          );
        },
        onReconnect: () => {
          void handleReconnect();
        },
      });

      enqueueRaw("retry: 3000\n\n");
      enqueueSyncFrame(initialProgress.status, options.lastEventId ? "reconnect" : "initial");

      heartbeatTimer = setInterval(() => {
        enqueueRaw(": keep-alive\n\n");
      }, heartbeatMs);

      if (typeof heartbeatTimer.unref === "function") {
        heartbeatTimer.unref();
      }
    },
    cancel() {
      if (closed) {
        return;
      }
      closed = true;
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      if (abortHandler) {
        options.signal.removeEventListener("abort", abortHandler);
        abortHandler = null;
      }
    },
  });
}
