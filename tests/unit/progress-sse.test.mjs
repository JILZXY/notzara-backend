import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  PROGRESS_NOTIFY_CHANNEL,
  mapStatusToSseEvent,
  parseProgressNotifyPayload,
  buildProgressSseData,
  formatSseFrame,
} = require("../../dist/modules/progress/domain/events.js");

test("mapStatusToSseEvent maps canonical statuses and ignores unknown", () => {
  assert.equal(PROGRESS_NOTIFY_CHANNEL, "notzara_progress");

  assert.equal(mapStatusToSseEvent("open"), "progress");
  assert.equal(mapStatusToSseEvent("partial"), "progress");
  assert.equal(mapStatusToSseEvent("progress"), "progress");
  assert.equal(mapStatusToSseEvent("cancelled"), "progress");
  assert.equal(mapStatusToSseEvent("expired"), "progress");

  assert.equal(mapStatusToSseEvent("paid"), "paid");
  assert.equal(mapStatusToSseEvent("delivered"), "delivered");
  assert.equal(mapStatusToSseEvent("review_opened"), "review_opened");
  assert.equal(mapStatusToSseEvent("review"), "review_opened");

  assert.equal(mapStatusToSseEvent("covered"), null);
  assert.equal(mapStatusToSseEvent("unknown"), null);
});

test("parseProgressNotifyPayload validates IDs, drops orphan/malformed payloads, leaks no money", () => {
  const merchantId = "11111111-1111-4111-8111-111111111111";
  const purchaseId = "22222222-2222-4222-8222-222222222222";

  const valid = parseProgressNotifyPayload(
    JSON.stringify({
      merchant_id: merchantId,
      purchase_id: purchaseId,
      status: "partial",
      confirmed_centavos: 9999,
    }),
  );
  assert.deepEqual(valid, {
    merchantId,
    purchaseId,
    status: "partial",
    event: "progress",
  });

  // Orphan review notifications do not carry purchase_id -> ignored by purchase stream
  assert.equal(
    parseProgressNotifyPayload(
      JSON.stringify({
        merchant_id: merchantId,
        review_case_id: "33333333-3333-4333-8333-333333333333",
        status: "review_opened",
      }),
    ),
    null,
  );

  assert.equal(parseProgressNotifyPayload("not-json"), null);
  assert.equal(
    parseProgressNotifyPayload(
      JSON.stringify({ merchant_id: "bad-uuid", purchase_id: purchaseId, status: "paid" }),
    ),
    null,
  );
  assert.equal(
    parseProgressNotifyPayload(
      JSON.stringify({ merchant_id: merchantId, purchase_id: purchaseId, status: "bogus" }),
    ),
    null,
  );
});

test("buildProgressSseData and formatSseFrame emit valid SSE frame with re_read_url and no amounts", () => {
  const purchaseId = "22222222-2222-4222-8222-222222222222";
  const emittedAt = new Date("2026-12-08T12:00:00.000Z");

  const data = buildProgressSseData({
    purchaseId,
    event: "paid",
    status: "paid",
    source: "notify",
    emittedAt,
  });

  assert.deepEqual(data, {
    purchase_id: purchaseId,
    event: "paid",
    status: "paid",
    source: "notify",
    re_read_url: `/api/v1/purchases/${purchaseId}/progress`,
    emitted_at: "2026-12-08T12:00:00.000Z",
  });
  assert.equal("confirmed_centavos" in data, false);
  assert.equal("remaining_centavos" in data, false);

  const frame = formatSseFrame({ id: "42", event: "paid", data });
  assert.ok(frame.startsWith("id: 42\nevent: paid\ndata: "));
  assert.ok(frame.endsWith("\n\n"));
  const jsonPart = frame.split("data: ")[1].trim();
  assert.deepEqual(JSON.parse(jsonPart), data);
});
