import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";
import { Pool } from "pg";
import { signInWithFixture } from "../helpers/auth-fixture.mjs";
import { completeTestStepUp } from "../helpers/webauthn-test-client.mjs";

const require = createRequire(import.meta.url);
const {
  lintOpenApiSpec,
  loadOpenApiSpec,
  validateOperationResponse,
} = require("../../dist/lib/openapi/validator.js");
const { signStandardWebhook } = require("../../dist/lib/webhooks/standard-webhooks.js");

const BASE_URL = process.env.APP_BASE_URL ?? "http://127.0.0.1:3000";
const WEBHOOK_SECRET = process.env.PEY_WEBHOOK_SECRET;
const ownerUrl = process.env.DATABASE_URL_OWNER;
assert.ok(ownerUrl, "DATABASE_URL_OWNER is required");
assert.ok(WEBHOOK_SECRET, "PEY_WEBHOOK_SECRET is required");

const ownerPool = new Pool({ connectionString: ownerUrl, max: 4 });
const spec = loadOpenApiSpec(path.join(process.cwd(), "openapi.yaml"));

function tag() {
  return crypto.randomUUID().slice(0, 8);
}

async function rawRequest(routePath, { method = "GET", token, merchantId, headers = {}, body } = {}) {
  const reqHeaders = { ...headers };
  if (token) {
    reqHeaders.Cookie = token;
  }
  if (merchantId) {
    reqHeaders["X-Merchant-Id"] = merchantId;
  }
  if (body !== undefined && !reqHeaders["Content-Type"]) {
    reqHeaders["Content-Type"] = "application/json";
  }
  if (token && method.toUpperCase() === "POST" && body !== undefined) {
    const requestedPath = routePath.split("?")[0];
    if (requestedPath === "/api/v1/bank-accounts") {
      await completeTestStepUp(rawRequest, token, { purpose: "bank_account_register", destination_account: body.provider_account_id });
    }
    const activation = /^\/api\/v1\/bank-accounts\/([0-9a-f-]+)\/activate$/i.exec(requestedPath);
    if (activation?.[1]) {
      await completeTestStepUp(rawRequest, token, { purpose: "bank_account_activate", destination_account_id: activation[1] });
    }
  }

  const res = await fetch(`${BASE_URL}${routePath}`, {
    method,
    headers: reqHeaders,
    body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  });

  const text = await res.text();
  const contentType = res.headers.get("content-type") ?? "";
  let parsed = null;
  if (text && contentType.includes("json")) {
    parsed = JSON.parse(text);
  }
  return {
    status: res.status,
    headers: res.headers,
    contentType,
    text,
    body: parsed,
  };
}

function assertMatchesContract({ method, pathTemplate, res, isWebhook = false }) {
  const errors = validateOperationResponse(spec, {
    method,
    pathTemplate,
    status: res.status,
    body: res.body,
    isWebhook,
  });
  assert.deepEqual(
    errors,
    [],
    `OpenAPI contract mismatch for ${method.toUpperCase()} ${pathTemplate} (${res.status}): ${errors.join("; ")}`,
  );
}

function assertProblemContract({ method, pathTemplate, res, expectedStatus, expectedCode, isWebhook = false }) {
  assert.equal(res.status, expectedStatus, `Expected ${expectedStatus}, got ${res.status}: ${res.text}`);
  assert.match(res.contentType, /application\/problem\+json/);
  assert.ok(res.body && typeof res.body === "object");
  assert.equal(res.body.status, expectedStatus);
  if (expectedCode) {
    assert.equal(res.body.code, expectedCode);
  }
  const traceHeader = res.headers.get("x-trace-id");
  assert.ok(traceHeader && res.body.trace_id === traceHeader, "X-Trace-Id must match body.trace_id");
  assert.doesNotMatch(
    res.text,
    /PostgresError|PrismaClient|SELECT\s+|INSERT\s+INTO|UPDATE\s+app\.|pey_api|whsec_|Bearer\s+/i,
  );
  assertMatchesContract({ method, pathTemplate, res, isWebhook });
}

before(async () => {
  await ownerPool.query("SELECT 1");
});

after(async () => {
  await ownerPool.end();
});

test("OpenAPI 3.1 contract passes lint, 1:1 route parity, and domain invariants", () => {
  const { errors, stats } = lintOpenApiSpec(spec, path.join(process.cwd(), "src", "app"));
  assert.deepEqual(errors, [], `OpenAPI lint errors:\n${errors.join("\n")}`);
  assert.equal(spec.openapi, "3.1.0");
  assert.ok(stats.operationCount >= 59, `Expected >= 59 path operations, got ${stats.operationCount}`);
  assert.ok(stats.webhookCount >= 1, "Expected >= 1 webhook in webhooks:");
});

test("Live HTTP responses & RFC 9457 error payloads conform to openapi.yaml across modules", async () => {
  // 1. Health & readiness
  const health = await rawRequest("/healthz");
  assert.equal(health.status, 200);
  assertMatchesContract({ method: "get", pathTemplate: "/healthz", res: health });

  const ready = await rawRequest("/readyz");
  assert.equal(ready.status, 200);
  assertMatchesContract({ method: "get", pathTemplate: "/readyz", res: ready });

  // 2. Unauthenticated 401 check
  const unauth = await rawRequest("/api/v1/auth/me");
  assertProblemContract({
    method: "get",
    pathTemplate: "/api/v1/auth/me",
    res: unauth,
    expectedStatus: 401,
    expectedCode: "UNAUTHORIZED",
  });

  // 3. Auth session + me + merchant + team + bank account
  const t = tag();
  const sOwner = await signInWithFixture(rawRequest, {
    authSubject: `c11_owner_${t}`,
    displayName: `Owner ${t}`,
  });
  assert.equal(sOwner.status, 200);
  assertMatchesContract({ method: "post", pathTemplate: "/api/v1/auth/session", res: sOwner });
  const ownerToken = sOwner.token;

  const meRes = await rawRequest("/api/v1/auth/me", { token: ownerToken });
  assert.equal(meRes.status, 200);
  assertMatchesContract({ method: "get", pathTemplate: "/api/v1/auth/me", res: meRes });

  const createMerchant = await rawRequest("/api/v1/merchants", {
    method: "POST",
    token: ownerToken,
    body: { name: `Contrato ${t}` },
  });
  assert.equal(createMerchant.status, 201);
  assertMatchesContract({ method: "post", pathTemplate: "/api/v1/merchants", res: createMerchant });
  const merchantId = createMerchant.body.merchant.id;

  const listMerchants = await rawRequest("/api/v1/merchants", { token: ownerToken });
  assert.equal(listMerchants.status, 200);
  assertMatchesContract({ method: "get", pathTemplate: "/api/v1/merchants", res: listMerchants });

  const curMerchant = await rawRequest("/api/v1/merchants/current", {
    token: ownerToken,
    merchantId,
  });
  assert.equal(curMerchant.status, 200);
  assertMatchesContract({ method: "get", pathTemplate: "/api/v1/merchants/current", res: curMerchant });

  // Staff member for 403 contract tests
  const staffSub = `c11_staff_${t}`;
  const sStaff = await signInWithFixture(rawRequest, { authSubject: staffSub, displayName: `Staff ${t}` });
  assert.equal(sStaff.status, 200);
  const staffToken = sStaff.token;

  const addStaff = await rawRequest("/api/v1/members", {
    method: "POST",
    token: ownerToken,
    merchantId,
    body: { auth_subject: staffSub, role: "staff" },
  });
  assert.equal(addStaff.status, 201);
  assertMatchesContract({ method: "post", pathTemplate: "/api/v1/members", res: addStaff });

  const peyBankId = `pey_c11_${t}`;
  const createBa = await rawRequest("/api/v1/bank-accounts", {
    method: "POST",
    token: ownerToken,
    merchantId,
    body: {
      alias: "Cuenta Contrato",
      provider_account_id: peyBankId,
      clabe_last4: "4321",
      is_test_account: true,
    },
  });
  assert.equal(createBa.status, 201);
  assertMatchesContract({ method: "post", pathTemplate: "/api/v1/bank-accounts", res: createBa });

  const activateBa = await rawRequest(`/api/v1/bank-accounts/${createBa.body.id}/activate`, {
    method: "POST",
    token: ownerToken,
    merchantId,
  });
  assert.equal(activateBa.status, 200);
  assertMatchesContract({
    method: "post",
    pathTemplate: "/api/v1/bank-accounts/{bankAccountId}/activate",
    res: activateBa,
  });

  // 4. Product & ETag 412 + Zod 422 contract
  const badProd = await rawRequest("/api/v1/products", {
    method: "POST",
    token: ownerToken,
    merchantId,
    body: { name: "Invalido", price_centavos: 1.5 },
  });
  assertProblemContract({
    method: "post",
    pathTemplate: "/api/v1/products",
    res: badProd,
    expectedStatus: 422,
    expectedCode: "VALIDATION_ERROR",
  });

  const prod = await rawRequest("/api/v1/products", {
    method: "POST",
    token: ownerToken,
    merchantId,
    body: { name: `Canasta ${t}`, price_centavos: 700, is_solidary_eligible: true },
  });
  assert.equal(prod.status, 201);
  assertMatchesContract({ method: "post", pathTemplate: "/api/v1/products", res: prod });
  const etag = prod.headers.get("etag");
  assert.ok(etag, "Expected ETag header on product creation");

  const stalePatch = await rawRequest(`/api/v1/products/${prod.body.id}`, {
    method: "PATCH",
    token: ownerToken,
    merchantId,
    headers: { "If-Match": '"v999"' },
    body: { price_centavos: 800 },
  });
  assertProblemContract({
    method: "patch",
    pathTemplate: "/api/v1/products/{productId}",
    res: stalePatch,
    expectedStatus: 412,
    expectedCode: "PRECONDITION_FAILED",
  });

  const goodPatch = await rawRequest(`/api/v1/products/${prod.body.id}`, {
    method: "PATCH",
    token: ownerToken,
    merchantId,
    headers: { "If-Match": etag },
    body: { price_centavos: 750 },
  });
  assert.equal(goodPatch.status, 200);
  assertMatchesContract({ method: "patch", pathTemplate: "/api/v1/products/{productId}", res: goodPatch });

  // 5. Person, consent, plan, subscription & cursor pagination
  const person = await rawRequest("/api/v1/people", {
    method: "POST",
    token: ownerToken,
    merchantId,
    body: { display_name: `Cliente ${t}`, phone_e164: "+525511223344" },
  });
  assert.equal(person.status, 201);
  assertMatchesContract({ method: "post", pathTemplate: "/api/v1/people", res: person });

  const plan = await rawRequest("/api/v1/plans", {
    method: "POST",
    token: ownerToken,
    merchantId,
    body: { name: `Plan ${t}`, amount_centavos: 500, billing_day: 15 },
  });
  assert.equal(plan.status, 201);
  assertMatchesContract({ method: "post", pathTemplate: "/api/v1/plans", res: plan });

  const sub = await rawRequest("/api/v1/subscriptions", {
    method: "POST",
    token: ownerToken,
    merchantId,
    body: { plan_id: plan.body.id, beneficiary_person_id: person.body.id },
  });
  assert.equal(sub.status, 201);
  assertMatchesContract({ method: "post", pathTemplate: "/api/v1/subscriptions", res: sub });

  // 6. Purchase (Idempotency-Key 400 + 201 + 200 replay) & cross-tenant 404
  const noIdem = await rawRequest("/api/v1/purchases", {
    method: "POST",
    token: ownerToken,
    merchantId,
    body: { kind: "solidary", items: [{ product_id: prod.body.id, quantity: 1 }] },
  });
  assertProblemContract({
    method: "post",
    pathTemplate: "/api/v1/purchases",
    res: noIdem,
    expectedStatus: 400,
    expectedCode: "MISSING_IDEMPOTENCY_KEY",
  });

  const idemKey = `c11-pur-${t}`;
  const pur = await rawRequest("/api/v1/purchases", {
    method: "POST",
    token: ownerToken,
    merchantId,
    headers: { "Idempotency-Key": idemKey },
    body: { kind: "solidary", concept: "Solidaria Contrato", parts_count: 1, items: [{ product_id: prod.body.id, quantity: 1 }] },
  });
  assert.equal(pur.status, 201);
  assertMatchesContract({ method: "post", pathTemplate: "/api/v1/purchases", res: pur });

  const purReplay = await rawRequest("/api/v1/purchases", {
    method: "POST",
    token: ownerToken,
    merchantId,
    headers: { "Idempotency-Key": idemKey },
    body: { kind: "solidary", concept: "Solidaria Contrato", parts_count: 1, items: [{ product_id: prod.body.id, quantity: 1 }] },
  });
  assert.equal(purReplay.status, 200);
  assertMatchesContract({ method: "post", pathTemplate: "/api/v1/purchases", res: purReplay });

  const progress = await rawRequest(`/api/v1/purchases/${pur.body.id}/progress`, {
    token: ownerToken,
    merchantId,
  });
  assert.equal(progress.status, 200);
  assertMatchesContract({
    method: "get",
    pathTemplate: "/api/v1/purchases/{purchaseId}/progress",
    res: progress,
  });

  // Bad UUID 400 & not found 404
  const badUuid = await rawRequest("/api/v1/purchases/not-a-uuid", { token: ownerToken, merchantId });
  assertProblemContract({
    method: "get",
    pathTemplate: "/api/v1/purchases/{purchaseId}",
    res: badUuid,
    expectedStatus: 400,
    expectedCode: "INVALID_ID",
  });

  const notFound = await rawRequest(`/api/v1/purchases/${crypto.randomUUID()}`, {
    token: ownerToken,
    merchantId,
  });
  assertProblemContract({
    method: "get",
    pathTemplate: "/api/v1/purchases/{purchaseId}",
    res: notFound,
    expectedStatus: 404,
    expectedCode: "NOT_FOUND",
  });

  // 7. Payer link, public open, payment request, unpaid receipt (409), signed webhook (200), paid receipt (200)
  const cId = pur.body.contributions[0].id;
  const link = await rawRequest(`/api/v1/contributions/${cId}/payer-links`, {
    method: "POST",
    token: ownerToken,
    merchantId,
    body: {},
  });
  assert.equal(link.status, 201);
  assertMatchesContract({
    method: "post",
    pathTemplate: "/api/v1/contributions/{contributionId}/payer-links",
    res: link,
  });

  const payToken = link.body.token;
  const openView = await rawRequest(`/api/pay/${payToken}`);
  assert.equal(openView.status, 200);
  assertMatchesContract({ method: "get", pathTemplate: "/api/pay/{token}", res: openView });

  const pubQr = await rawRequest(`/api/pay/${payToken}/payment-requests`, { method: "POST" });
  assert.equal(pubQr.status, 201);
  assertMatchesContract({
    method: "post",
    pathTemplate: "/api/pay/{token}/payment-requests",
    res: pubQr,
  });

  const unpaidReceipt = await rawRequest(`/api/pay/${payToken}/receipt`);
  assertProblemContract({
    method: "get",
    pathTemplate: "/api/pay/{token}/receipt",
    res: unpaidReceipt,
    expectedStatus: 409,
    expectedCode: "RECEIPT_NOT_AVAILABLE",
  });

  // Invalid webhook 401
  const badWh = await rawRequest("/api/webhooks/pey", {
    method: "POST",
    headers: {
      "webhook-id": `wh_bad_${t}`,
      "webhook-timestamp": String(Math.floor(Date.now() / 1000)),
      "webhook-signature": "v1,invalid",
    },
    body: { eventType: "payment.paid" },
  });
  assertProblemContract({
    method: "post",
    pathTemplate: "peyPaymentEvent",
    res: badWh,
    expectedStatus: 401,
    expectedCode: "INVALID_WEBHOOK_SIGNATURE",
    isWebhook: true,
  });

  // Valid signed webhook
  const prRow = await ownerPool.query(
    `SELECT pey_resource_id FROM app.payment_request WHERE id = $1`,
    [pubQr.body.id],
  );
  const whPayload = JSON.stringify({
    eventType: "payment.paid",
    transactionId: `tx_c11_${t}`,
    qrId: prRow.rows[0].pey_resource_id,
    amount: 7.5,
    numRef: pubQr.body.num_ref,
    bankAccountId: peyBankId,
  });
  const whId = `wh_c11_${t}`;
  const whTs = Math.floor(Date.now() / 1000);
  const whSig = signStandardWebhook({
    secret: WEBHOOK_SECRET,
    webhookId: whId,
    timestamp: whTs,
    rawBody: whPayload,
  });
  const goodWh = await rawRequest("/api/webhooks/pey", {
    method: "POST",
    headers: {
      "webhook-id": whId,
      "webhook-timestamp": String(whTs),
      "webhook-signature": whSig,
    },
    body: whPayload,
  });
  assert.equal(goodWh.status, 200);
  assertMatchesContract({
    method: "post",
    pathTemplate: "peyPaymentEvent",
    res: goodWh,
    isWebhook: true,
  });

  // Paid receipt 200
  const paidReceipt = await rawRequest(`/api/pay/${payToken}/receipt`);
  assert.equal(paidReceipt.status, 200);
  assertMatchesContract({ method: "get", pathTemplate: "/api/pay/{token}/receipt", res: paidReceipt });
  assert.equal(paidReceipt.body.amount_centavos, 750);

  // 8. Delivery, solidary units, installment, health/audit, CSV export & staff 403
  const delivery = await rawRequest(`/api/v1/purchases/${pur.body.id}/delivery`, {
    method: "POST",
    token: ownerToken,
    merchantId,
    body: { notes: "Contrato OK" },
  });
  assert.equal(delivery.status, 201);
  assertMatchesContract({
    method: "post",
    pathTemplate: "/api/v1/purchases/{purchaseId}/delivery",
    res: delivery,
  });

  const solidary = await rawRequest("/api/v1/solidary-units?limit=10", {
    token: ownerToken,
    merchantId,
  });
  assert.equal(solidary.status, 200);
  assertMatchesContract({ method: "get", pathTemplate: "/api/v1/solidary-units", res: solidary });

  const inst = await rawRequest(`/api/v1/subscriptions/${sub.body.id}/installments`, {
    method: "POST",
    token: ownerToken,
    merchantId,
    headers: { "Idempotency-Key": `c11-inst-${t}` },
    body: { period_key: "2026-12" },
  });
  assert.equal(inst.status, 201);
  assertMatchesContract({
    method: "post",
    pathTemplate: "/api/v1/subscriptions/{subscriptionId}/installments",
    res: inst,
  });

  const opHealth = await rawRequest("/api/v1/health/operations", {
    token: ownerToken,
    merchantId,
  });
  assert.equal(opHealth.status, 200);
  assertMatchesContract({ method: "get", pathTemplate: "/api/v1/health/operations", res: opHealth });

  const staffCsv = await rawRequest("/api/v1/exports/payments.csv", {
    token: staffToken,
    merchantId,
  });
  assertProblemContract({
    method: "get",
    pathTemplate: "/api/v1/exports/payments.csv",
    res: staffCsv,
    expectedStatus: 403,
    expectedCode: "FORBIDDEN",
  });

  const ownerCsv = await rawRequest("/api/v1/exports/payments.csv", {
    token: ownerToken,
    merchantId,
  });
  assert.equal(ownerCsv.status, 200);
  assert.match(ownerCsv.contentType, /text\/csv/);
  assert.match(ownerCsv.text, /^payment_tx_id,confirmed_at,classification,amount_centavos,/);
  assert.match(ownerCsv.text, /,applied,750,/);
  assert.doesNotMatch(ownerCsv.text, /pey_/i);

  const auditEvents = await rawRequest("/api/v1/audit/events?limit=5", {
    token: ownerToken,
    merchantId,
  });
  assert.equal(auditEvents.status, 200);
  assertMatchesContract({ method: "get", pathTemplate: "/api/v1/audit/events", res: auditEvents });

  const signOut = await rawRequest("/api/v1/auth/session", { method: "DELETE", token: ownerToken });
  assert.equal(signOut.status, 200);
  assertMatchesContract({ method: "delete", pathTemplate: "/api/v1/auth/session", res: signOut });
  const revoked = await rawRequest("/api/v1/auth/me", { token: ownerToken });
  assert.equal(revoked.status, 401);
});
