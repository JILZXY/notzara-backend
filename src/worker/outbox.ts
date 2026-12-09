export interface QueryableDb {
  query<T = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: T[] }>;
}

export interface OutboxRecord {
  id: string;
  merchant_id: string;
  event_key: string;
  topic: string;
  payload: Record<string, unknown>;
  status: "pending" | "processing" | "done" | "dead";
  attempts: number;
  max_attempts: number;
  next_attempt_at: Date | string;
  locked_by: string | null;
  locked_at: Date | string | null;
  last_error: string | null;
  processed_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

export type OutboxDispatcher = (item: OutboxRecord) => Promise<void>;

export interface OutboxBatchStats {
  reclaimed: number;
  claimed: number;
  done: number;
  failed: number;
  dead: number;
}

const KNOWN_DISPATCH_TOPICS = new Set<string>([
  "purchase.progress",
  "purchase.paid",
  "purchase.delivered",
  "review.opened",
  "installment.generated",
  "contribution.reminder.requested",
  "test.concurrent",
]);

/**
 * Dispatches domain outbox events without ever creating external payment charges or logging secrets/PII.
 */
export async function defaultOutboxDispatcher(item: OutboxRecord): Promise<void> {
  if (item.topic === "sim.always_fail") {
    throw new Error("Simulated persistent outbox delivery failure");
  }

  if (!KNOWN_DISPATCH_TOPICS.has(item.topic)) {
    throw new Error(`Unsupported outbox topic: ${item.topic}`);
  }

  console.info("worker.outbox.dispatched", {
    outboxId: item.id,
    merchantId: item.merchant_id,
    topic: item.topic,
    eventKey: item.event_key,
  });
}

export async function processOutboxBatch(
  db: QueryableDb,
  workerId: string,
  options: {
    limit?: number;
    staleSeconds?: number;
    excludeTopics?: string[];
    dispatcher?: OutboxDispatcher;
  } = {},
): Promise<OutboxBatchStats> {
  const limit = options.limit ?? 20;
  const staleSeconds = options.staleSeconds ?? 300;
  const excludeTopics = options.excludeTopics ?? ["test.retry"];
  const dispatcher = options.dispatcher ?? defaultOutboxDispatcher;

  const stats: OutboxBatchStats = {
    reclaimed: 0,
    claimed: 0,
    done: 0,
    failed: 0,
    dead: 0,
  };

  const reclaimRes = await db.query<{ reclaimed: number }>(
    "SELECT app.reclaim_stale_outbox($1::int) AS reclaimed",
    [staleSeconds],
  );
  stats.reclaimed = Number(reclaimRes.rows[0]?.reclaimed ?? 0);

  const claimRes = await db.query<OutboxRecord>(
    "SELECT * FROM app.claim_outbox_for_worker($1, $2::int, $3::text[])",
    [workerId, limit, excludeTopics],
  );

  for (const row of claimRes.rows) {
    stats.claimed += 1;
    try {
      await dispatcher(row);
      await db.query("SELECT * FROM app.finish_outbox($1::uuid, true, NULL)", [row.id]);
      stats.done += 1;
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : "Outbox dispatch failure";
      const finRes = await db.query<{ status: string }>(
        "SELECT status::text AS status FROM app.finish_outbox($1::uuid, false, $2)",
        [row.id, errMsg],
      );
      stats.failed += 1;
      if (finRes.rows[0]?.status === "dead") {
        stats.dead += 1;
      }
    }
  }

  return stats;
}
