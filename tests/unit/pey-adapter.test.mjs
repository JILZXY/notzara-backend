import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { Response } = globalThis;

const require = createRequire(import.meta.url);
const {
  centavosToPeyPesos,
  centavosToPeyAmountNumber,
  peyPesosToCentavos,
  FakePeyClient,
  RealPeyClient,
  PeyTimeoutError,
  PeyApiError,
} = require("../../dist/lib/pey/index.js");

test("centavos <-> decimal pesos conversions stay exact inside the Pey adapter", () => {
  assert.equal(centavosToPeyPesos(1), "0.01");
  assert.equal(centavosToPeyPesos(12345), "123.45");
  assert.equal(centavosToPeyPesos(100000n), "1000.00");
  assert.equal(centavosToPeyAmountNumber(1), 0.01);
  assert.equal(centavosToPeyAmountNumber(10050), 100.5);

  assert.throws(() => centavosToPeyPesos(0));
  assert.throws(() => centavosToPeyPesos(-50));
  assert.throws(() => centavosToPeyPesos(1.5));

  assert.equal(peyPesosToCentavos("0.01"), 1);
  assert.equal(peyPesosToCentavos("19.99"), 1999);
  assert.equal(peyPesosToCentavos(100), 10000);
  assert.throws(() => peyPesosToCentavos(0));
  assert.throws(() => peyPesosToCentavos(-1));
  assert.throws(() => peyPesosToCentavos("1.234"));
});

test("FakePeyClient enforces validation, verbatim qrString, 600s default, and simulated timeout", async () => {
  const client = new FakePeyClient();

  const beforeMs = Date.now();
  const qr = await client.createQr({
    bankAccountId: "pey_ba_test",
    amountCentavos: 1,
    concept: "Cafe solidario",
    numRef: "1234567",
    expirationSeconds: 600,
    metadata: { contributionId: "c1" },
  });
  assert.ok(qr.peyResourceId.startsWith("fake_qr_"));
  assert.ok(qr.qrString.includes('"AMT":"0.01"'));
  assert.ok(qr.qrString.includes('"REF":"1234567"'));
  assert.ok(qr.expiresAt instanceof Date);
  const deltaSeconds = (qr.expiresAt.getTime() - beforeMs) / 1000;
  assert.ok(deltaSeconds >= 595 && deltaSeconds <= 610);

  const noExpiry = await client.createQr({
    bankAccountId: "pey_ba_test",
    amountCentavos: 500,
    concept: "Sin vencimiento",
    numRef: "7654321",
    expirationSeconds: 0,
  });
  assert.equal(noExpiry.expiresAt, null);

  await assert.rejects(() =>
    client.createQr({
      bankAccountId: "pey_ba_test",
      amountCentavos: 500,
      concept: "Expiracion prohibida",
      numRef: "1112223",
      expirationSeconds: 300,
    }),
  );

  await assert.rejects(() =>
    client.createQr({
      bankAccountId: "pey_ba_test",
      amountCentavos: 500,
      concept: "X".repeat(41),
      numRef: "1112223",
      expirationSeconds: 600,
    }),
  );

  await assert.rejects(() =>
    client.createQr({
      bankAccountId: "pey_ba_test",
      amountCentavos: 500,
      concept: "Ref invalida",
      numRef: "ABC123",
      expirationSeconds: 600,
    }),
  );

  await assert.rejects(
    () =>
      client.createQr({
        bankAccountId: "pey_ba_test",
        amountCentavos: 500,
        concept: "Compra SIM_TIMEOUT",
        numRef: "1112224",
        expirationSeconds: 600,
      }),
    (err) => err instanceof PeyTimeoutError,
  );

  await assert.rejects(() =>
    client.createPush({
      bankAccountId: "pey_ba_test",
      amountCentavos: 500,
      concept: "Push invalido",
      numRef: "1112225",
      expirationSeconds: 600,
      phoneE164: "5512345678",
    }),
  );

  const push = await client.createPush({
    bankAccountId: "pey_ba_test",
    amountCentavos: 500,
    concept: "Push valido",
    numRef: "1112226",
    expirationSeconds: 600,
    phoneE164: "+525512345678",
  });
  assert.ok(push.peyResourceId.startsWith("fake_push_"));
});

test("RealPeyClient formats decimal pesos, omits Idempotency-Key, preserves qrString verbatim, and handles errors safely", async () => {
  const testApiKey = "test_fake_key_only_do_not_leak";
  const calls = [];
  const verbatimQr = '  {"TYP":20,"RAW":"a/b+c=  ","KEEP":"whitespace"}  ';

  const mockFetch = async (url, init) => {
    calls.push({ url, init });
    return new Response(
      JSON.stringify({
        id: "pey_qr_real_001",
        qrString: verbatimQr,
        expiresAt: "2030-01-01T00:10:00.000Z",
      }),
      {
        status: 201,
        headers: {
          "Content-Type": "application/json",
          "x-request-id": "pey-req-99",
        },
      },
    );
  };

  const client = new RealPeyClient({
    baseUrl: "https://api.pey.mx",
    apiKey: testApiKey,
    timeoutMs: 2000,
    fetchImpl: mockFetch,
  });

  const qrResult = await client.createQr({
    bankAccountId: "ba_real_test",
    amountCentavos: 1,
    concept: "Prueba $0.01",
    numRef: "0001234",
    expirationSeconds: 600,
    metadata: { contributionId: "c-1" },
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.pey.mx/codi/qr");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.headers.Authorization, `Bearer ${testApiKey}`);
  assert.equal(calls[0].init.headers["Idempotency-Key"], undefined);
  assert.equal(calls[0].init.headers["idempotency-key"], undefined);

  const sentBody = JSON.parse(calls[0].init.body);
  assert.deepEqual(sentBody, {
    amount: 0.01,
    concept: "Prueba $0.01",
    expiration: 600,
    numRef: "0001234",
    bankAccountId: "ba_real_test",
    metadata: { contributionId: "c-1" },
  });
  assert.equal(qrResult.peyResourceId, "pey_qr_real_001");
  assert.equal(qrResult.qrString, verbatimQr);
  assert.equal(qrResult.requestId, "pey-req-99");

  // 300s is impossible by validation before calling fetch
  await assert.rejects(() =>
    client.createQr({
      bankAccountId: "ba_real_test",
      amountCentavos: 100,
      concept: "Bad TTL",
      numRef: "1234567",
      expirationSeconds: 300,
    }),
  );
  assert.equal(calls.length, 1);

  // AbortError -> PeyTimeoutError without leaking secret key
  const abortClient = new RealPeyClient({
    baseUrl: "https://api.pey.mx",
    apiKey: testApiKey,
    timeoutMs: 500,
    fetchImpl: async () => {
      const err = new Error("Aborted");
      err.name = "AbortError";
      throw err;
    },
  });
  await assert.rejects(
    () =>
      abortClient.createQr({
        bankAccountId: "ba_real_test",
        amountCentavos: 100,
        concept: "Timeout",
        numRef: "1234567",
        expirationSeconds: 600,
      }),
    (err) => err instanceof PeyTimeoutError && !err.message.includes(testApiKey),
  );

  // HTTP 504 -> PeyTimeoutError
  const gatewayTimeoutClient = new RealPeyClient({
    baseUrl: "https://api.pey.mx",
    apiKey: testApiKey,
    timeoutMs: 500,
    fetchImpl: async () =>
      new Response("Gateway Timeout", { status: 504, headers: { "x-request-id": "pey-gw-504" } }),
  });
  await assert.rejects(
    () =>
      gatewayTimeoutClient.createQr({
        bankAccountId: "ba_real_test",
        amountCentavos: 100,
        concept: "Timeout 504",
        numRef: "1234567",
        expirationSeconds: 600,
      }),
    (err) => err instanceof PeyTimeoutError && err.requestId === "pey-gw-504",
  );

  // HTTP 422 -> PeyApiError without leaking apiKey
  const rejectClient = new RealPeyClient({
    baseUrl: "https://api.pey.mx",
    apiKey: testApiKey,
    timeoutMs: 500,
    fetchImpl: async () =>
      new Response(JSON.stringify({ code: "INVALID_CONCEPT" }), {
        status: 422,
        headers: { "x-request-id": "pey-err-422" },
      }),
  });
  await assert.rejects(
    () =>
      rejectClient.createQr({
        bankAccountId: "ba_real_test",
        amountCentavos: 100,
        concept: "Reject",
        numRef: "1234567",
        expirationSeconds: 600,
      }),
    (err) =>
      err instanceof PeyApiError &&
      err.statusCode === 422 &&
      err.providerCode === "INVALID_CONCEPT" &&
      err.requestId === "pey-err-422" &&
      !err.message.includes(testApiKey),
  );

  // createPush hits /codi/push with phoneNumber
  const pushCalls = [];
  const pushClient = new RealPeyClient({
    baseUrl: "https://api.pey.mx",
    apiKey: testApiKey,
    timeoutMs: 2000,
    fetchImpl: async (url, init) => {
      pushCalls.push({ url, init });
      return new Response(JSON.stringify({ id: "pey_push_real_01" }), { status: 201 });
    },
  });
  const pushResult = await pushClient.createPush({
    bankAccountId: "ba_real_test",
    amountCentavos: 2500,
    concept: "Aporte push",
    numRef: "4455667",
    expirationSeconds: 600,
    phoneE164: "+525512345678",
  });
  assert.equal(pushCalls[0].url, "https://api.pey.mx/codi/push");
  assert.equal(JSON.parse(pushCalls[0].init.body).phoneNumber, "+525512345678");
  assert.equal(pushResult.peyResourceId, "pey_push_real_01");
});
