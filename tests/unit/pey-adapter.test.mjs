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
  normalizeMxPhoneNumber,
  classifyPeyVerificationError,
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
  assert.throws(() => peyPesosToCentavos(0.015));
  assert.equal(peyPesosToCentavos(0.01), 1);
  assert.equal(peyPesosToCentavos(1234.56), 123456);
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
      phoneE164: "12345",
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
    metadata: { contributionId: "c-1" },
  });
  assert.equal("bankAccountId" in sentBody, false);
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
      new Response(
        JSON.stringify({ error: { message: "bad concept", type: "INVALID_PARAMETER", requestId: "body-req" } }),
        {
          status: 422,
          headers: { "x-request-id": "pey-err-422" },
        },
      ),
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
      err.providerCode === "INVALID_PARAMETER" &&
      err.requestId === "pey-err-422" &&
      !err.message.includes(testApiKey),
  );
});

const REAL_KEY = "test_fake_key_only_do_not_leak";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function realClient(fetchImpl, extra = {}) {
  return new RealPeyClient({
    baseUrl: "https://api.pey.mx",
    apiKey: REAL_KEY,
    timeoutMs: 2000,
    fetchImpl,
    ...extra,
  });
}

test("RealPeyClient sends bankAccountId only when the env override is configured", async () => {
  const bodies = [];
  const fetchImpl = async (_url, init) => {
    bodies.push(JSON.parse(init.body));
    return jsonResponse({ id: "AB12CD34EF", qrString: "QR" }, 201);
  };
  const input = {
    bankAccountId: "pey_pilot_test_account",
    amountCentavos: 1,
    concept: "Aportación demo",
    numRef: "1234567",
    expirationSeconds: 0,
  };

  await realClient(fetchImpl).createQr(input);
  assert.equal("bankAccountId" in bodies[0], false);
  assert.equal(bodies[0].expiration, 0);

  await realClient(fetchImpl, { bankAccountId: "01HZX0000000000000000000AB" }).createQr(input);
  assert.equal(bodies[1].bankAccountId, "01HZX0000000000000000000AB");
});

test("RealPeyClient.createPush uses POST /codi/pn with a 10-digit phone and reads transactionId and codiId", async () => {
  const calls = [];
  const client = realClient(async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return jsonResponse({ transactionId: "01JTXN000000000000000000AA", codiId: "20260101123456789012" });
  });

  const result = await client.createPush({
    bankAccountId: "pey_pilot_test_account",
    amountCentavos: 1,
    concept: "Aportación demo",
    numRef: "4455667",
    expirationSeconds: 600,
    phoneE164: "+52 55 1234 5678",
    metadata: { paymentRequestId: "pr_1" },
  });

  assert.equal(calls[0].url, "https://api.pey.mx/codi/pn");
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(calls[0].body, {
    amount: 0.01,
    phoneNumber: "5512345678",
    concept: "Aportación demo",
    expiration: 600,
    numRef: "4455667",
    metadata: { paymentRequestId: "pr_1" },
  });
  assert.equal(result.peyResourceId, "01JTXN000000000000000000AA");
  assert.equal(result.codiId, "20260101123456789012");

  const defaultExpiry = realClient(async (_url, init) => {
    calls.push({ body: JSON.parse(init.body) });
    return jsonResponse({ transactionId: "01JTXN000000000000000000AB", codiId: "1" });
  });
  const withoutExpiry = await defaultExpiry.createPush({
    bankAccountId: "x",
    amountCentavos: 1,
    concept: "Sin expiración",
    numRef: "1",
    expirationSeconds: 0,
    phoneE164: "5512345678",
  });
  assert.equal("expiration" in calls[1].body, false);
  assert.ok(withoutExpiry.expiresAt instanceof Date);

  await assert.rejects(() =>
    client.createPush({
      bankAccountId: "x",
      amountCentavos: 1,
      concept: "Teléfono inválido",
      numRef: "1",
      expirationSeconds: 600,
      phoneE164: "123",
    }),
  );
  assert.equal(calls.length, 2);

  const missingId = realClient(async () => jsonResponse({ codiId: "1" }));
  await assert.rejects(
    () =>
      missingId.createPush({
        bankAccountId: "x",
        amountCentavos: 1,
        concept: "Respuesta incompleta",
        numRef: "1",
        expirationSeconds: 600,
        phoneE164: "5512345678",
      }),
    (err) => err instanceof PeyApiError && err.providerCode === "INVALID_PEY_RESPONSE",
  );
});

test("normalizeMxPhoneNumber accepts only Mexican numbers that reduce to ten digits", () => {
  assert.equal(normalizeMxPhoneNumber("5512345678"), "5512345678");
  assert.equal(normalizeMxPhoneNumber("+525512345678"), "5512345678");
  assert.equal(normalizeMxPhoneNumber("52 (55) 1234-5678"), "5512345678");
  assert.equal(normalizeMxPhoneNumber("+5215512345678"), "5512345678");
  assert.equal(normalizeMxPhoneNumber("551234567"), null);
  assert.equal(normalizeMxPhoneNumber("+14155550123"), null);
  assert.equal(normalizeMxPhoneNumber("55123456789"), null);
  assert.equal(normalizeMxPhoneNumber("abcdefghij"), null);
});

test("RealPeyClient.getTransaction parses PAID and PENDING transactions from GET /transaction/:id", async () => {
  const calls = [];
  const paid = {
    id: "01JTXN000000000000000000AA",
    status: "PAID",
    amount: 0.01,
    currency: "MXN",
    paymentMethod: "CODI",
    payableType: "API_CODI_QR",
    payableId: "AB12CD34EF",
    dateCreated: 1767268800,
    datePaid: 1767269100,
    metadata: { externalMetadata: { paymentRequestId: "pr_1" } },
  };
  const client = realClient(async (url, init) => {
    calls.push({ url, method: init.method });
    return url.endsWith("PENDING1") ? jsonResponse({ ...paid, id: "PENDING1", status: "PENDING", datePaid: undefined }) : jsonResponse(paid);
  });

  const tx = await client.getTransaction("01JTXN000000000000000000AA");
  assert.equal(calls[0].url, "https://api.pey.mx/transaction/01JTXN000000000000000000AA");
  assert.equal(calls[0].method, "GET");
  assert.equal(tx.status, "paid");
  assert.equal(tx.peyTransactionId, "01JTXN000000000000000000AA");
  assert.equal(tx.peyResourceId, "AB12CD34EF");
  assert.equal(tx.payableType, "API_CODI_QR");
  assert.equal(tx.amountCentavos, 1);
  assert.equal(tx.confirmedAt.getTime(), 1767269100 * 1000);
  assert.equal(tx.numRef, null);
  assert.equal(tx.bankAccountId, null);

  const pending = await client.verifyTransaction("PENDING1", { source: "webhook" });
  assert.equal(pending.status, "pending");
  assert.equal(pending.confirmedAt, null);

  const mismatch = realClient(async () => jsonResponse({ ...paid, id: "OTHER" }));
  await assert.rejects(
    () => mismatch.getTransaction("01JTXN000000000000000000AA"),
    (err) => err instanceof PeyApiError && err.providerCode === "TRANSACTION_ID_MISMATCH",
  );

  const notFound = realClient(async () =>
    jsonResponse({ error: { message: "not found", type: "NOT_FOUND", requestId: "rq-404" } }, 404),
  );
  await assert.rejects(
    () => notFound.getTransaction("missing"),
    (err) =>
      err instanceof PeyApiError &&
      err.statusCode === 404 &&
      err.providerCode === "NOT_FOUND" &&
      err.requestId === "rq-404" &&
      classifyPeyVerificationError(err) === "not_found",
  );
});

test("classifyPeyVerificationError separates transient, not found and rejected failures", () => {
  assert.equal(classifyPeyVerificationError(new PeyTimeoutError("t")), "transient");
  assert.equal(classifyPeyVerificationError(new PeyApiError("x", { statusCode: 503 })), "transient");
  assert.equal(classifyPeyVerificationError(new PeyApiError("x", { statusCode: 429 })), "transient");
  assert.equal(classifyPeyVerificationError(new PeyApiError("x", { statusCode: 404 })), "not_found");
  assert.equal(classifyPeyVerificationError(new PeyApiError("x", { statusCode: 401 })), "rejected");
  assert.equal(classifyPeyVerificationError(new Error("boom")), "rejected");
});

test("RealPeyClient.reconcileRequest scans API-key transactions by metadata and never concludes not_found", async () => {
  const calls = [];
  const items = [
    {
      id: "01JTXN000000000000000000ZZ",
      status: "PAID",
      amount: 0.01,
      payableType: "API_CODI_QR",
      payableId: "QR00000001",
      datePaid: 1767269100,
      metadata: { externalMetadata: { paymentRequestId: "pr_paid" } },
    },
    {
      id: "01JTXN000000000000000000YY",
      status: "PENDING",
      amount: 0.01,
      payableType: "API_CODI_PN",
      payableId: "01JTXN000000000000000000YY",
      metadata: { externalMetadata: { paymentRequestId: "pr_pending" } },
    },
  ];
  const client = realClient(async (url) => {
    calls.push(url);
    return jsonResponse({ items });
  });
  const base = { bankAccountId: "x", amountCentavos: 1, numRef: "1234567", concept: "c", expirationSeconds: 600 };

  const paid = await client.reconcileRequest({ ...base, paymentRequestId: "pr_paid" });
  assert.equal(paid.state, "found_paid");
  assert.equal(paid.peyResourceId, "QR00000001");
  assert.equal(paid.peyTransactionId, "01JTXN000000000000000000ZZ");
  assert.equal(paid.amountCentavos, 1);
  assert.equal(paid.numRef, "1234567");
  assert.equal(paid.bankAccountId, null);
  assert.equal(calls[0], "https://api.pey.mx/transaction/api-key");

  const pending = await client.reconcileRequest({ ...base, paymentRequestId: "pr_pending" });
  assert.equal(pending.state, "found_requested");
  assert.equal(pending.peyResourceId, "01JTXN000000000000000000YY");

  const unknown = await client.reconcileRequest({ ...base, paymentRequestId: "pr_missing" });
  assert.equal(unknown.state, "unknown");

  const failing = realClient(async () => jsonResponse({ error: { type: "SERVICE_UNAVAILABLE" } }, 503));
  assert.equal((await failing.reconcileRequest({ ...base, paymentRequestId: "pr_x" })).state, "unknown");

  const unauthorized = realClient(async () => jsonResponse({ error: { type: "UNAUTHORIZED" } }, 401));
  await assert.rejects(() => unauthorized.reconcileRequest({ ...base, paymentRequestId: "pr_x" }), PeyApiError);
});
