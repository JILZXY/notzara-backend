import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  centavosToPeyPesos,
  centavosToPeyAmountNumber,
  peyPesosToCentavos,
  PeyTimeoutError,
  PeyApiError,
  normalizeMxPhoneNumber,
  classifyPeyVerificationError,
  createPeyQrInputSchema,
} = require("../../dist/lib/pey/index.js");

test("money conversion preserves integer centavos at the Pey boundary", () => {
  assert.equal(centavosToPeyPesos(1), "0.01");
  assert.equal(centavosToPeyPesos(12345), "123.45");
  assert.equal(centavosToPeyPesos(100000n), "1000.00");
  assert.equal(centavosToPeyAmountNumber(1), 0.01);
  assert.equal(centavosToPeyAmountNumber(10050), 100.5);
  assert.equal(peyPesosToCentavos("0.01"), 1);
  assert.equal(peyPesosToCentavos("19.99"), 1999);
  assert.equal(peyPesosToCentavos(100), 10000);
  assert.throws(() => centavosToPeyPesos(0));
  assert.throws(() => centavosToPeyPesos(-50));
  assert.throws(() => centavosToPeyPesos(1.5));
  assert.throws(() => peyPesosToCentavos("1.234"));
  assert.throws(() => peyPesosToCentavos(0.015));
});

test("Pey QR request validation enforces amount, reference and expiration rules", () => {
  const parsed = createPeyQrInputSchema.parse({
    bankAccountId: "account_01",
    amountCentavos: 1,
    concept: "Compra",
    numRef: "0001234",
  });
  assert.equal(parsed.expirationSeconds, 600);
  assert.throws(() => createPeyQrInputSchema.parse({
    bankAccountId: "account_01",
    amountCentavos: 1,
    concept: "Compra",
    numRef: "1234567",
    expirationSeconds: 300,
  }));
  assert.throws(() => createPeyQrInputSchema.parse({
    bankAccountId: "account_01",
    amountCentavos: 1,
    concept: "Compra",
    numRef: "ABC",
  }));
});

test("Mexican phone normalization requires a ten-digit number", () => {
  assert.equal(normalizeMxPhoneNumber("5512345678"), "5512345678");
  assert.equal(normalizeMxPhoneNumber("+525512345678"), "5512345678");
  assert.equal(normalizeMxPhoneNumber("52 (55) 1234-5678"), "5512345678");
  assert.equal(normalizeMxPhoneNumber("+5215512345678"), "5512345678");
  assert.equal(normalizeMxPhoneNumber("+14155550123"), null);
  assert.equal(normalizeMxPhoneNumber("abcdefghij"), null);
});

test("Pey verification errors distinguish transient, not-found and rejected responses", () => {
  assert.equal(classifyPeyVerificationError(new PeyTimeoutError("timeout")), "transient");
  assert.equal(classifyPeyVerificationError(new PeyApiError("unavailable", { statusCode: 503 })), "transient");
  assert.equal(classifyPeyVerificationError(new PeyApiError("rate limited", { statusCode: 429 })), "transient");
  assert.equal(classifyPeyVerificationError(new PeyApiError("missing", { statusCode: 404 })), "not_found");
  assert.equal(classifyPeyVerificationError(new PeyApiError("unauthorized", { statusCode: 401 })), "rejected");
  assert.equal(classifyPeyVerificationError(new Error("transport")), "rejected");
});