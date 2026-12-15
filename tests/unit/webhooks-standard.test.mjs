import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const {
  signStandardWebhook,
  verifyStandardWebhook,
  StandardWebhookVerificationError,
} = require("../../dist/lib/webhooks/standard-webhooks.js");

const { parsePeyWebhookPayload } = require("../../dist/lib/pey/index.js");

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

test("parsePeyWebhookPayload reads the documented codi.qr.payment_received event", () => {
  const parsed = parsePeyWebhookPayload(
    JSON.stringify({
      type: "codi.qr.payment_received",
      amount: 0.01,
      apiKeyId: "01JAPIKEY0000000000000000A",
      codiQrId: "AB12CD34EF",
      concept: "Aportación de prueba",
      datePaid: 1767269100,
      metadata: { paymentRequestId: "pr_1" },
      numRef: "1234567",
      transactionId: "01JTXN000000000000000000AA",
    }),
  );
  assert.equal(parsed.eventType, "codi.qr.payment_received");
  assert.equal(parsed.isPaidEvent, true);
  assert.equal(parsed.peyTransactionId, "01JTXN000000000000000000AA");
  assert.equal(parsed.peyResourceId, "AB12CD34EF");
  assert.equal(parsed.amountCentavos, 1);
  assert.equal(parsed.numRef, "1234567");
  assert.equal(parsed.bankAccountId, null);
  assert.equal(parsed.confirmedAt.getTime(), 1767269100 * 1000);
});

test("parsePeyWebhookPayload reads codi.pn.payment_received using transactionId as the resource id", () => {
  const parsed = parsePeyWebhookPayload(
    JSON.stringify({
      type: "codi.pn.payment_received",
      amount: 12.5,
      apiKeyId: "01JAPIKEY0000000000000000A",
      bankAccountId: "01JBANK00000000000000000AA",
      concept: "Push",
      datePaid: 1767269100,
      metadata: {},
      numRef: 4455667,
      transactionId: "01JTXN000000000000000000BB",
    }),
  );
  assert.equal(parsed.isPaidEvent, true);
  assert.equal(parsed.peyResourceId, "01JTXN000000000000000000BB");
  assert.equal(parsed.peyTransactionId, "01JTXN000000000000000000BB");
  assert.equal(parsed.amountCentavos, 1250);
  assert.equal(parsed.numRef, "4455667");
  assert.equal(parsed.bankAccountId, "01JBANK00000000000000000AA");
});

test("parsePeyWebhookPayload ignores unknown event types as non-paid and rejects paid events without transactionId", () => {
  const other = parsePeyWebhookPayload(
    JSON.stringify({ type: "payment_link.status_updated", transactionId: "t1", amount: 1 }),
  );
  assert.equal(other.isPaidEvent, false);

  assert.throws(() =>
    parsePeyWebhookPayload(JSON.stringify({ type: "codi.qr.payment_received", amount: 1, codiQrId: "AB12CD34EF" })),
  );
  assert.throws(() =>
    parsePeyWebhookPayload(
      JSON.stringify({ type: "codi.pn.payment_received", transactionId: "t1", amount: 0.015 }),
    ),
  );
  assert.throws(() => parsePeyWebhookPayload("not json"));
});
