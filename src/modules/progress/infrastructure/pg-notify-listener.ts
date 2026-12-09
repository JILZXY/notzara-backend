import { Client } from "pg";
import { getAppEnv } from "@/lib/env";
import {
  PROGRESS_NOTIFY_CHANNEL,
  parseProgressNotifyPayload,
  type ParsedProgressNotify,
} from "@/modules/progress/domain/events";

export interface ProgressSubscriber {
  onNotify: (event: ParsedProgressNotify) => void;
  onReconnect: () => void;
}

const MIN_RECONNECT_MS = 500;
const MAX_RECONNECT_MS = 5000;

function subscriberKey(merchantId: string, purchaseId: string): string {
  return `${merchantId}:${purchaseId}`;
}

export class ProgressNotifyBus {
  private readonly subscribers = new Map<string, Set<ProgressSubscriber>>();
  private client: Client | null = null;
  private connected = false;
  private connectPromise: Promise<void> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private hasConnectedOnce = false;

  async ensureConnected(): Promise<void> {
    if (this.connected && this.client) {
      return;
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    this.connectPromise = this.connectInternal();
    try {
      await this.connectPromise;
    } finally {
      this.connectPromise = null;
    }
  }

  subscribe(
    merchantId: string,
    purchaseId: string,
    subscriber: ProgressSubscriber,
  ): () => void {
    const key = subscriberKey(merchantId, purchaseId);
    let bucket = this.subscribers.get(key);
    if (!bucket) {
      bucket = new Set();
      this.subscribers.set(key, bucket);
    }
    bucket.add(subscriber);

    return () => {
      const current = this.subscribers.get(key);
      if (!current) {
        return;
      }
      current.delete(subscriber);
      if (current.size === 0) {
        this.subscribers.delete(key);
      }
    };
  }

  private async connectInternal(): Promise<void> {
    const isReconnect = this.hasConnectedOnce;
    const client = new Client({
      connectionString: getAppEnv().DATABASE_URL,
      application_name: "notzara-sse-listener",
    });

    client.on("notification", (msg) => {
      if (msg.channel !== PROGRESS_NOTIFY_CHANNEL || !msg.payload) {
        return;
      }
      const parsed = parseProgressNotifyPayload(msg.payload);
      if (!parsed) {
        return;
      }
      this.dispatchNotify(parsed);
    });

    client.on("error", () => {
      if (this.client === client) {
        this.handleDisconnect(client);
      }
    });

    client.on("end", () => {
      if (this.client === client) {
        this.handleDisconnect(client);
      }
    });

    try {
      await client.connect();
      await client.query(`LISTEN ${PROGRESS_NOTIFY_CHANNEL}`);
    } catch (error) {
      await client.end().catch(() => {});
      if (this.subscribers.size > 0) {
        this.scheduleReconnect();
      }
      throw error;
    }

    this.client = client;
    this.connected = true;
    this.reconnectAttempts = 0;
    this.hasConnectedOnce = true;

    if (isReconnect) {
      this.dispatchReconnect();
    }
  }

  private handleDisconnect(staleClient: Client): void {
    this.client = null;
    this.connected = false;
    staleClient.end().catch(() => {});
    if (this.subscribers.size > 0) {
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) {
      return;
    }
    const delayMs = Math.min(MIN_RECONNECT_MS * 2 ** this.reconnectAttempts, MAX_RECONNECT_MS);
    this.reconnectAttempts += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.subscribers.size === 0) {
        return;
      }
      this.ensureConnected().catch(() => {
        if (this.subscribers.size > 0) {
          this.scheduleReconnect();
        }
      });
    }, delayMs);

    if (typeof this.reconnectTimer.unref === "function") {
      this.reconnectTimer.unref();
    }
  }

  private dispatchNotify(event: ParsedProgressNotify): void {
    const key = subscriberKey(event.merchantId, event.purchaseId);
    const bucket = this.subscribers.get(key);
    if (!bucket) {
      return;
    }
    for (const sub of bucket) {
      try {
        sub.onNotify(event);
      } catch {
        // Ignore single broken stream callback; cleanup handles closed streams.
      }
    }
  }

  private dispatchReconnect(): void {
    for (const bucket of this.subscribers.values()) {
      for (const sub of bucket) {
        try {
          sub.onReconnect();
        } catch {
          // Ignore broken subscriber callback.
        }
      }
    }
  }
}

const globalForBus = globalThis as typeof globalThis & {
  __notzaraProgressNotifyBus?: ProgressNotifyBus;
};

export function getProgressNotifyBus(): ProgressNotifyBus {
  if (!globalForBus.__notzaraProgressNotifyBus) {
    globalForBus.__notzaraProgressNotifyBus = new ProgressNotifyBus();
  }
  return globalForBus.__notzaraProgressNotifyBus;
}
