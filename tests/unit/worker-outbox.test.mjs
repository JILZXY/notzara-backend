import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  defaultOutboxDispatcher,
  processOutboxBatch,
} = require("../../dist/worker/outbox.js");

test("defaultOutboxDispatcher accepts known domain topics and rejects failure/unknown topics", async () => {
  await defaultOutboxDispatcher({
    id: "ob-1",
    merchant_id: "m-1",
    event_key: "purchase.paid:p1:t1",
    topic: "purchase.paid",
    payload: { purchase_id: "p1" },
    status: "processing",
    attempts: 0,
    max_attempts: 8,
    next_attempt_at: new Date(),
    locked_by: "w1",
    locked_at: new Date(),
    last_error: null,
    processed_at: null,
    created_at: new Date(),
    updated_at: new Date(),
  });

  await assert.rejects(
    () =>
      defaultOutboxDispatcher({
        id: "ob-2",
        merchant_id: "m-1",
        event_key: "sim.always_fail:1",
        topic: "sim.always_fail",
        payload: {},
        status: "processing",
        attempts: 0,
        max_attempts: 8,
        next_attempt_at: new Date(),
        locked_by: "w1",
        locked_at: new Date(),
        last_error: null,
        processed_at: null,
        created_at: new Date(),
        updated_at: new Date(),
      }),
    /Simulated persistent outbox delivery failure/,
  );
});

test("processOutboxBatch reclaims stale items, claims batch, and marks done/failed/dead accurately", async () => {
  const queries = [];
  const fakeDb = {
    async query(sql, params) {
      queries.push({ sql, params });
      if (sql.includes("reclaim_stale_outbox")) {
        return { rows: [{ reclaimed: 1 }] };
      }
      if (sql.includes("claim_outbox_for_worker")) {
        return {
          rows: [
            {
              id: "ob-ok",
              merchant_id: "m-1",
              event_key: "purchase.paid:1",
              topic: "purchase.paid",
              payload: {},
            },
            {
              id: "ob-dead",
              merchant_id: "m-1",
              event_key: "sim.always_fail:2",
              topic: "sim.always_fail",
              payload: {},
            },
          ],
        };
      }
      if (sql.includes("finish_outbox($1::uuid, true")) {
        return { rows: [{ id: params[0], status: "done" }] };
      }
      if (sql.includes("finish_outbox($1::uuid, false")) {
        return { rows: [{ status: "dead" }] };
      }
      return { rows: [] };
    },
  };

  const stats = await processOutboxBatch(fakeDb, "worker-unit", { limit: 10 });
  assert.deepEqual(stats, {
    reclaimed: 1,
    claimed: 2,
    done: 1,
    failed: 1,
    dead: 1,
  });
  assert.equal(queries.length, 4);
});
