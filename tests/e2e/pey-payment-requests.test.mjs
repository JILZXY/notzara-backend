import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { Pool } from "pg";

const BASE_URL = process.env.APP_BASE_URL ?? "http://127.0.0.1:3000";
const ownerUrl = process.env.DATABASE_URL_OWNER;
assert.ok(ownerUrl, "DATABASE_URL_OWNER is required");

const ownerPool = new Pool({ connectionString: ownerUrl, max: 4 });

function tag() {
  return crypto.randomUUID().slice(0, 8);
}

function assertNoPeyKeys(value) {
  if (Array.isArray(value)) {
    for (const item of value) {
      assertNoPeyKeys(item);
    }
    return;
  }
  if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      assert.equal(k.startsWith("pey_"), false, `Unexpected internal key ${k} in public payload`);
      assertNoPeyKeys(v);
    }
  }
}

async function api(path, { method = "GET", token, merchantId, idempotencyKey, body } = {}) {
  const headers = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (merchantId) {
    headers["X-Merchant-Id"] = merchantId;
  }
  if (idempotencyKey) {
    headers["Idempotency-Key"] = idempotencyKey;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const text = await res.text();
  return {
    status: res.status,
    headers: res.headers,
    body: text ? JSON.parse(text) : null,
  };
}

async function setupMerchant({ activateBank = true } = {}) {
  const t = tag();
  const signInRes = await api("/api/v1/auth/session", {
    method: "POST",
    body: { auth_subject: `p6_owner_${t}`, display_name: `Owner ${t}` },
  });
  assert.equal(signInRes.status, 200);
  const token = signInRes.body.token;

  const mRes = await api("/api/v1/merchants", {
    method: "POST",
    token,
    body: { name: `Comercio P6 ${t}` },
  });
  assert.equal(mRes.status, 201);
  const merchantId = mRes.body.merchant.id;

  const baRes = await api("/api/v1/bank-accounts", {
    method: "POST",
    token,
    merchantId,
    body: {
      alias: "Cuenta prueba P6",
      provider_account_id: `pey_p6_${t}`,
      clabe_last4: "6666",
      is_test_account: true,
    },
  });
  assert.equal(baRes.status, 201);
  const bankAccountId = baRes.body.id;

  if (activateBank) {
    const actRes = await api(`/api/v1/bank-accounts/${bankAccountId}/activate`, {
      method: "POST",
      token,
      merchantId,
    });
    assert.equal(actRes.status, 200);
  }

  const prodRes = await api("/api/v1/products", {
    method: "POST",
    token,
    merchantId,
    body: { name: `Canasta ${t}`, price_centavos: 1000 },
  });
  assert.equal(prodRes.status, 201);

  return { t, token, merchantId, bankAccountId, productId: prodRes.body.id };
}

async function createSplitPurchase({ token, merchantId, productId, concept, partsCount = 2 }) {
  const res = await api("/api/v1/purchases", {
    method: "POST",
    token,
    merchantId,
    idempotencyKey: `p6-idem-${tag()}`,
    body: {
      kind: "standard",
      concept,
      parts_count: partsCount,
      items: [{ product_id: productId, quantity: 1 }],
    },
  });
  assert.equal(res.status, 201);
  return res.body;
}

async function issueLink({ token, merchantId, contributionId }) {
  const res = await api(`/api/v1/contributions/${contributionId}/payer-links`, {
    method: "POST",
    token,
    merchantId,
    body: {},
  });
  assert.equal(res.status, 201);
  return res.body;
}

before(async () => {
  await ownerPool.query("SELECT 1");
});

after(async () => {
  await ownerPool.end();
});

test("QR created on link open (not split), 300s rejected, idempotent reuse, and 409 LIVE_REQUEST_EXISTS", async () => {
  const { token, merchantId, productId } = await setupMerchant();
  const purchase = await createSplitPurchase({
    token,
    merchantId,
    productId,
    concept: "Despensa P6",
    partsCount: 2,
  });

  const c1 = purchase.contributions[0].id;

  // 0 payment_requests created when splitting
  const beforeSplitCount = await ownerPool.query(
    `SELECT COUNT(*)::int AS cnt FROM app.payment_request WHERE contribution_id = $1`,
    [c1],
  );
  assert.equal(beforeSplitCount.rows[0].cnt, 0);

  const link = await issueLink({ token, merchantId, contributionId: c1 });
  const linkOpen = await api(`/api/pay/${link.token}`);
  assert.equal(linkOpen.status, 200);

  // GET /api/pay/{token} alone did not insert payment_requests; 300s is impossible
  const badTtl = await api(`/api/pay/${link.token}/payment-requests`, {
    method: "POST",
    body: { channel: "qr", expiration_seconds: 300 },
  });
  assert.equal(badTtl.status, 422);
  assert.equal(badTtl.body.code, "VALIDATION_ERROR");

  // Create QR with default 600s when opening payment request
  const qrRes = await api(`/api/pay/${link.token}/payment-requests`, {
    method: "POST",
  });
  assert.equal(qrRes.status, 201);
  assert.equal(qrRes.body.contribution_id, c1);
  assert.equal(qrRes.body.channel, "qr");
  assert.equal(qrRes.body.status, "requested");
  assert.equal(qrRes.body.expiration_seconds, 600);
  assert.match(qrRes.body.num_ref, /^[0-9]{1,7}$/);
  assert.ok(typeof qrRes.body.qr_string === "string" && qrRes.body.qr_string.length > 0);
  assertNoPeyKeys(qrRes.body);

  // Re-opening same public link reuses live QR idempotently (200)
  const reuseRes = await api(`/api/pay/${link.token}/payment-requests`, {
    method: "POST",
    body: { channel: "qr", expiration_seconds: 600 },
  });
  assert.equal(reuseRes.status, 200);
  assert.equal(reuseRes.body.id, qrRes.body.id);
  assert.equal(reuseRes.body.qr_string, qrRes.body.qr_string);

  // Merchant POST while live request exists -> 409 LIVE_REQUEST_EXISTS
  const dupMerchant = await api(`/api/v1/contributions/${c1}/payment-requests`, {
    method: "POST",
    token,
    merchantId,
    body: { channel: "qr", expiration_seconds: 600 },
  });
  assert.equal(dupMerchant.status, 409);
  assert.equal(dupMerchant.body.code, "LIVE_REQUEST_EXISTS");

  const dbCount = await ownerPool.query(
    `SELECT COUNT(*)::int AS cnt FROM app.payment_request WHERE contribution_id = $1`,
    [c1],
  );
  assert.equal(dbCount.rows[0].cnt, 1);

  const listRes = await api(`/api/v1/contributions/${c1}/payment-requests`, {
    token,
    merchantId,
  });
  assert.equal(listRes.status, 200);
  assert.equal(listRes.body.items.length, 1);
  assert.equal(listRes.body.items[0].id, qrRes.body.id);
  assertNoPeyKeys(listRes.body);
});

test("Reissue after expiration transitions expired request and creates a fresh live QR", async () => {
  const { token, merchantId, productId } = await setupMerchant();
  const purchase = await createSplitPurchase({
    token,
    merchantId,
    productId,
    concept: "Reemision expirada",
    partsCount: 1,
  });
  const c1 = purchase.contributions[0].id;
  const link = await issueLink({ token, merchantId, contributionId: c1 });

  const first = await api(`/api/pay/${link.token}/payment-requests`, { method: "POST" });
  assert.equal(first.status, 201);

  await ownerPool.query(
    `UPDATE app.payment_request SET expires_at = now() - interval '5 seconds' WHERE id = $1`,
    [first.body.id],
  );

  const reissued = await api(`/api/pay/${link.token}/payment-requests`, { method: "POST" });
  assert.equal(reissued.status, 201);
  assert.notEqual(reissued.body.id, first.body.id);
  assert.equal(reissued.body.status, "requested");

  const statuses = await ownerPool.query(
    `SELECT id, status::text AS status FROM app.payment_request WHERE contribution_id = $1 ORDER BY created_at ASC`,
    [c1],
  );
  assert.equal(statuses.rows.length, 2);
  assert.equal(statuses.rows[0].status, "expired");
  assert.equal(statuses.rows[1].status, "requested");
});

test("Simulated Pey timeout marks creation_unknown and retry never creates a second payment_request", async () => {
  const { token, merchantId, productId } = await setupMerchant();
  const purchase = await createSplitPurchase({
    token,
    merchantId,
    productId,
    concept: "Cobro SIM_TIMEOUT",
    partsCount: 1,
  });
  const c1 = purchase.contributions[0].id;
  const link = await issueLink({ token, merchantId, contributionId: c1 });

  const res1 = await api(`/api/pay/${link.token}/payment-requests`, { method: "POST" });
  assert.equal(res1.status, 503);
  assert.equal(res1.body.code, "PAYMENT_CREATION_UNKNOWN");

  const dbRows1 = await ownerPool.query(
    `SELECT id, status::text AS status, unknown_reason FROM app.payment_request WHERE contribution_id = $1`,
    [c1],
  );
  assert.equal(dbRows1.rows.length, 1);
  assert.equal(dbRows1.rows[0].status, "creation_unknown");
  assert.equal(dbRows1.rows[0].unknown_reason, "timeout");

  // Retry via public link AND merchant endpoint must not create a second charge
  const res2 = await api(`/api/pay/${link.token}/payment-requests`, { method: "POST" });
  assert.equal(res2.status, 503);
  assert.equal(res2.body.code, "PAYMENT_CREATION_UNKNOWN");

  const res3 = await api(`/api/v1/contributions/${c1}/payment-requests`, {
    method: "POST",
    token,
    merchantId,
    body: { channel: "qr", expiration_seconds: 600 },
  });
  assert.equal(res3.status, 503);
  assert.equal(res3.body.code, "PAYMENT_CREATION_UNKNOWN");

  const dbRowsAfter = await ownerPool.query(
    `SELECT COUNT(*)::int AS cnt FROM app.payment_request WHERE contribution_id = $1`,
    [c1],
  );
  assert.equal(dbRowsAfter.rows[0].cnt, 1);
});

test("Pending bank account rejects requests (ACCOUNT_NOT_ACTIVE); push requires codi_push consent", async () => {
  const inactiveMerchant = await setupMerchant({ activateBank: false });
  const pendingPurchase = await createSplitPurchase({
    token: inactiveMerchant.token,
    merchantId: inactiveMerchant.merchantId,
    productId: inactiveMerchant.productId,
    concept: "Cuenta inactiva",
    partsCount: 1,
  });
  const pendingContrib = pendingPurchase.contributions[0].id;
  const pendingLink = await issueLink({
    token: inactiveMerchant.token,
    merchantId: inactiveMerchant.merchantId,
    contributionId: pendingContrib,
  });

  const inactiveRes = await api(`/api/pay/${pendingLink.token}/payment-requests`, { method: "POST" });
  assert.equal(inactiveRes.status, 422);
  assert.equal(inactiveRes.body.code, "ACCOUNT_NOT_ACTIVE");

  const m = await setupMerchant({ activateBank: true });
  const purchase = await createSplitPurchase({
    token: m.token,
    merchantId: m.merchantId,
    productId: m.productId,
    concept: "Prueba push",
    partsCount: 1,
  });
  const c1 = purchase.contributions[0].id;
  const link = await issueLink({ token: m.token, merchantId: m.merchantId, contributionId: c1 });

  const pushNoConsent = await api(`/api/pay/${link.token}/payment-requests`, {
    method: "POST",
    body: { channel: "push", expiration_seconds: 600 },
  });
  assert.equal(pushNoConsent.status, 422);
  assert.equal(pushNoConsent.body.code, "CONSENT_REQUIRED");

  const consentRes = await api(`/api/pay/${link.token}/consent`, {
    method: "POST",
    body: {
      purpose: "codi_push",
      policy_version: "v1",
      display_name: "Pagador Push",
      phone_e164: "+525512345678",
    },
  });
  assert.equal(consentRes.status, 201);

  const pushOk = await api(`/api/pay/${link.token}/payment-requests`, {
    method: "POST",
    body: { channel: "push", expiration_seconds: 600 },
  });
  assert.equal(pushOk.status, 201);
  assert.equal(pushOk.body.channel, "push");
  assert.equal(pushOk.body.status, "requested");
  assert.equal(pushOk.body.qr_string, null);
});

test("Bounded reminders require payment_reminder consent, enqueue outbox max 3, and block cross-tenant", async () => {
  const mA = await setupMerchant();
  const mB = await setupMerchant();

  const purchase = await createSplitPurchase({
    token: mA.token,
    merchantId: mA.merchantId,
    productId: mA.productId,
    concept: "Recordatorio",
    partsCount: 1,
  });
  const c1 = purchase.contributions[0].id;
  const link = await issueLink({ token: mA.token, merchantId: mA.merchantId, contributionId: c1 });

  const noConsent = await api(`/api/v1/contributions/${c1}/remind`, {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
  });
  assert.equal(noConsent.status, 422);
  assert.equal(noConsent.body.code, "CONSENT_REQUIRED");

  const consent = await api(`/api/pay/${link.token}/consent`, {
    method: "POST",
    body: {
      purpose: "payment_reminder",
      policy_version: "v1",
      display_name: "Pagador Recordatorio",
      phone_e164: "+525598765432",
    },
  });
  assert.equal(consent.status, 201);

  for (let i = 1; i <= 3; i += 1) {
    const r = await api(`/api/v1/contributions/${c1}/remind`, {
      method: "POST",
      token: mA.token,
      merchantId: mA.merchantId,
    });
    assert.equal(r.status, 201);
    assert.equal(r.body.reminder_count, i);
    assert.equal(r.body.remaining_reminders, 3 - i);
    assert.ok(r.body.outbox_id);
  }

  const outboxCount = await ownerPool.query(
    `SELECT COUNT(*)::int AS cnt
     FROM app.outbox
     WHERE merchant_id = $1
       AND topic = 'contribution.reminder.requested'
       AND payload->>'contribution_id' = $2`,
    [mA.merchantId, c1],
  );
  assert.equal(outboxCount.rows[0].cnt, 3);

  const fourth = await api(`/api/v1/contributions/${c1}/remind`, {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
  });
  assert.equal(fourth.status, 429);
  assert.equal(fourth.body.code, "REMINDER_LIMIT_REACHED");

  // Cross-tenant isolation -> 404
  const crossGet = await api(`/api/v1/contributions/${c1}/payment-requests`, {
    token: mB.token,
    merchantId: mB.merchantId,
  });
  assert.equal(crossGet.status, 404);

  const crossRemind = await api(`/api/v1/contributions/${c1}/remind`, {
    method: "POST",
    token: mB.token,
    merchantId: mB.merchantId,
  });
  assert.equal(crossRemind.status, 404);
});
