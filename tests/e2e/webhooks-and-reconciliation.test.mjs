import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { Pool } from "pg";

const require = createRequire(import.meta.url);
const { signStandardWebhook } = require("../../dist/lib/webhooks/standard-webhooks.js");
const BASE_URL = process.env.APP_BASE_URL ?? "http://127.0.0.1:3000";
const WEBHOOK_SECRET = process.env.PEY_WEBHOOK_SECRET;
const ownerUrl = process.env.DATABASE_URL_OWNER;
assert.ok(ownerUrl, "DATABASE_URL_OWNER is required");
assert.ok(WEBHOOK_SECRET, "PEY_WEBHOOK_SECRET is required");
const ownerPool = new Pool({ connectionString: ownerUrl, max: 2 });

function tag() {
  return crypto.randomUUID().slice(0, 8);
}

async function sendWebhook(rawBody, { webhookId, timestamp, signature }) {
  const response = await fetch(`${BASE_URL}/api/webhooks/pey`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "webhook-id": webhookId,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": signature,
    },
    body: rawBody,
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

before(async () => {
  await ownerPool.query("SELECT 1");
});

after(async () => {
  await ownerPool.end();
});

test("Invalid Standard Webhooks signatures and expired timestamps reject before persistence", async () => {
  const badId = `wh_invalid_${tag()}`;
  const rawBody = JSON.stringify({ eventType: "payment.paid", transactionId: `tx_${tag()}` });
  const badSignature = await sendWebhook(rawBody, {
    webhookId: badId,
    timestamp: Math.floor(Date.now() / 1000),
    signature: "v1,bm90X2FfdmFsaWRfc2ln",
  });
  assert.equal(badSignature.status, 401);
  assert.equal(badSignature.body.code, "INVALID_WEBHOOK_SIGNATURE");

  const staleId = `wh_stale_${tag()}`;
  const staleTimestamp = Math.floor(Date.now() / 1000) - 600;
  const validSignature = signStandardWebhook({
    secret: WEBHOOK_SECRET,
    webhookId: staleId,
    timestamp: staleTimestamp,
    rawBody,
  });
  const stale = await sendWebhook(rawBody, {
    webhookId: staleId,
    timestamp: staleTimestamp,
    signature: validSignature,
  });
  assert.equal(stale.status, 401);
  assert.equal(stale.body.code, "INVALID_WEBHOOK_SIGNATURE");

  const rows = await ownerPool.query(
    "SELECT COUNT(*)::int AS count FROM app.webhook_event WHERE webhook_id = ANY($1::text[])",
    [[badId, staleId]],
  );
  assert.equal(rows.rows[0].count, 0);
});