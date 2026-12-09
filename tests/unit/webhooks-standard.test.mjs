import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { Response } = globalThis;
const require = createRequire(import.meta.url);

const {
  signStandardWebhook,
  verifyStandardWebhook,
  StandardWebhookVerificationError,
} = require("../../dist/lib/webhooks/standard-webhooks.js");

const {
  parsePeyWebhookPayload,
  RealPeyClient,
} = require("../../dist/lib/pey/index.js");

test("Standard Webhooks verifies exact raw bytes, whsec_ base64 secrets, key rotation, and rejects tampering/stale timestamps", () => {
  const secret = "whsec_dGVzdF9zZWNyZXRfMzJfYnl0ZXNfZm9yX25vdHphcmE=";
  const webhookId = "msg_test_001";
  const nowSeconds = 1_700_000_000;
  const rawBody = '{"eventType":"payment.paid","amount":12.34}';
  const sig = signStandardWebhook({ secret, webhookId, timestamp: nowSeconds, rawBody });

  const verified = verifyStandardWebhook({
    secret,
    headers: {
      "webhook-id": webhookId,
      "webhook-timestamp": String(nowSeconds),
      "webhook-signature": `v1,aW52YWxpZA== ${sig}`,
    },
    rawBody,
    nowSeconds: nowSeconds + 120,
    toleranceSeconds: 300,
  });
  assert.deepEqual(verified, { webhookId, timestamp: nowSeconds });

  // Single byte change breaks signature
  assert.throws(
    () =>
      verifyStandardWebhook({
        secret,
        headers: {
          "webhook-id": webhookId,
          "webhook-timestamp": String(nowSeconds),
          "webhook-signature": sig,
        },
        rawBody: rawBody.replace("12.34", "12.35"),
        nowSeconds,
        toleranceSeconds: 300,
      }),
    (err) => err instanceof StandardWebhookVerificationError && err.reason === "SIGNATURE_MISMATCH",
  );

  // Stale timestamp outside tolerance window rejects
  assert.throws(
    () =>
      verifyStandardWebhook({
        secret,
        headers: {
          "webhook-id": webhookId,
          "webhook-timestamp": String(nowSeconds - 301),
          "webhook-signature": sig,
        },
        rawBody,
        nowSeconds,
        toleranceSeconds: 300,
      }),
    (err) => err instanceof StandardWebhookVerificationError && err.reason === "TIMESTAMP_OUT_OF_RANGE",
  );

  // Missing header rejects
  assert.throws(
    () =>
      verifyStandardWebhook({
        secret,
        headers: { "webhook-id": webhookId },
        rawBody,
        nowSeconds,
      }),
    (err) => err instanceof StandardWebhookVerificationError && err.reason === "MISSING_HEADERS",
  );
});

test("parsePeyWebhookPayload isolates Pey DTOs and converts decimal pesos to integer centavos", () => {
  const paid = parsePeyWebhookPayload(
    JSON.stringify({
      type: "payment.paid",
      data: {
        transactionId: "pey_tx_01",
        qrId: "pey_qr_01",
        amount: "0.01",
        numRef: "1234567",
        bankAccountId: "ba_1",
        paidAt: "2026-01-01T12:00:00.000Z",
      },
    }),
  );
  assert.equal(paid.eventType, "payment.paid");
  assert.equal(paid.isPaidEvent, true);
  assert.equal(paid.peyTransactionId, "pey_tx_01");
  assert.equal(paid.peyResourceId, "pey_qr_01");
  assert.equal(paid.amountCentavos, 1);
  assert.equal(paid.numRef, "1234567");
  assert.equal(paid.bankAccountId, "ba_1");

  const nonPaid = parsePeyWebhookPayload(
    JSON.stringify({
      type: "qr.expired",
      qrId: "pey_qr_02",
    }),
  );
  assert.equal(nonPaid.isPaidEvent, false);

  assert.throws(() =>
    parsePeyWebhookPayload(
      JSON.stringify({
        type: "payment.paid",
        transactionId: "tx_zero",
        amount: 0,
      }),
    ),
  );
});

test("RealPeyClient.verifyTransaction & reconcileRequest query Pey over GET without creating new charges", async () => {
  const calls = [];
  const client = new RealPeyClient({
    baseUrl: "https://api.pey.mx",
    apiKey: "test_fake_key_only",
    timeoutMs: 2000,
    fetchImpl: async (url, init) => {
      calls.push({ url, method: init.method });
      if (url.includes("/transactions/")) {
        return new Response(
          JSON.stringify({
            id: "pey_tx_real",
            qrId: "pey_qr_real",
            bankAccountId: "ba_real",
            amount: 40.0,
            numRef: "1122334",
            status: "paid",
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          id: "pey_qr_found",
          status: "requested",
          qrString: "RAW_QR",
        }),
        { status: 200 },
      );
    },
  });

  const tx = await client.verifyTransaction("pey_tx_real", {
    source: "webhook",
    hint: { amountCentavos: 99999 },
  });
  assert.equal(calls[0].method, "GET");
  assert.equal(calls[0].url, "https://api.pey.mx/transactions/pey_tx_real");
  assert.equal(tx.amountCentavos, 4000);
  assert.equal(tx.status, "paid");

  const rec = await client.reconcileRequest({
    paymentRequestId: "pr_1",
    bankAccountId: "ba_real",
    amountCentavos: 4000,
    numRef: "1122334",
    concept: "Test",
    expirationSeconds: 600,
  });
  assert.equal(calls[1].method, "GET");
  assert.ok(calls[1].url.startsWith("https://api.pey.mx/codi/requests?"));
  assert.equal(rec.state, "found_requested");
  assert.equal(rec.peyResourceId, "pey_qr_found");
});
