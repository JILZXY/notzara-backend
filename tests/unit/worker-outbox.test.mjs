import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { defaultOutboxDispatcher } = require("../../dist/worker/outbox.js");

const event = {
  id: "2ca82846-6317-45e0-8c2d-c6b74a100001",
  merchant_id: "2ca82846-6317-45e0-8c2d-c6b74a100002",
  event_key: "purchase.paid:purchase-1",
  topic: "purchase.paid",
  payload: { purchase_id: "purchase-1" },
  status: "processing",
  attempts: 1,
  max_attempts: 8,
  next_attempt_at: new Date(),
  locked_by: "worker-1",
  locked_at: new Date(),
  last_error: null,
  processed_at: null,
  created_at: new Date(),
  updated_at: new Date(),
};

test("outbox dispatcher accepts implemented domain topics and rejects unknown topics", async () => {
  await defaultOutboxDispatcher(event);
  await assert.rejects(
    defaultOutboxDispatcher({ ...event, topic: "unsupported.domain.topic" }),
    /Unsupported outbox topic/,
  );
});