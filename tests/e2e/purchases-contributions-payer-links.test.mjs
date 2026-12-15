import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { Pool } from "pg";
import { signInWithFixture } from "../helpers/auth-fixture.mjs";
import { completeTestStepUp } from "../helpers/webauthn-test-client.mjs";

const BASE_URL = process.env.APP_BASE_URL ?? "http://127.0.0.1:3000";
const ownerUrl = process.env.DATABASE_URL_OWNER;
const systemUrl = process.env.DATABASE_URL_SYSTEM;
assert.ok(ownerUrl, "DATABASE_URL_OWNER is required");
assert.ok(systemUrl, "DATABASE_URL_SYSTEM is required");

const ownerPool = new Pool({ connectionString: ownerUrl, max: 4 });
const systemPool = new Pool({ connectionString: systemUrl, max: 4 });

function tag() {
  return crypto.randomUUID().slice(0, 8);
}

async function api(path, { method = "GET", token, merchantId, ifMatch, idempotencyKey, body } = {}) {
  const headers = {};
  if (token) {
    headers.Cookie = token;
  }
  if (merchantId) {
    headers["X-Merchant-Id"] = merchantId;
  }
  if (ifMatch) {
    headers["If-Match"] = ifMatch;
  }
  if (idempotencyKey) {
    headers["Idempotency-Key"] = idempotencyKey;
  }
  if (body !== undefined) {
    headers["Content-Type"] = "application/json";
  }
  if (token && method === "POST" && body !== undefined) {
    const requestedPath = path.split("?")[0];
    if (requestedPath === "/api/v1/bank-accounts") {
      await completeTestStepUp(api, token, { purpose: "bank_account_register", destination_account: body.provider_account_id });
    }
    const activation = /^\/api\/v1\/bank-accounts\/([0-9a-f-]+)\/activate$/i.exec(requestedPath);
    if (activation?.[1]) {
      await completeTestStepUp(api, token, { purpose: "bank_account_activate", destination_account_id: activation[1] });
    }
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
    etag: res.headers.get("etag"),
    body: text ? JSON.parse(text) : null,
  };
}

async function setupActiveMerchant() {
  const t = tag();
  const signInRes = await signInWithFixture(api, { authSubject: `p5_owner_${t}`, displayName: `Owner ${t}` });
  const token = signInRes.token;

  const mRes = await api("/api/v1/merchants", {
    method: "POST",
    token,
    body: { name: `Comercio P5 ${t}` },
  });
  assert.equal(mRes.status, 201);
  const merchantId = mRes.body.merchant.id;

  const peyBankAccountId = `pey_p5_${t}`;
  const baRes = await api("/api/v1/bank-accounts", {
    method: "POST",
    token,
    merchantId,
    body: {
      alias: "Cuenta prueba P5",
      provider_account_id: peyBankAccountId,
      clabe_last4: "5555",
      is_test_account: true,
    },
  });
  assert.equal(baRes.status, 201);
  const bankAccountId = baRes.body.id;

  const actRes = await api(`/api/v1/bank-accounts/${bankAccountId}/activate`, {
    method: "POST",
    token,
    merchantId,
  });
  assert.equal(actRes.status, 200);

  return { t, token, merchantId, bankAccountId, peyBankAccountId };
}

before(async () => {
  await ownerPool.query("SELECT 1");
  await systemPool.query("SELECT 1");
});

after(async () => {
  await Promise.all([ownerPool.end(), systemPool.end()]);
});

test("CU-03 & CU-04: idempotent purchase creation with catalog snapshot, equal split with remainder, and zero payment_requests", async () => {
  const { t, token, merchantId } = await setupActiveMerchant();

  const prodRes = await api("/api/v1/products", {
    method: "POST",
    token,
    merchantId,
    body: { name: `Menu ${t}`, price_centavos: 10000, is_solidary_eligible: false },
  });
  assert.equal(prodRes.status, 201);
  const productId = prodRes.body.id;

  // Missing Idempotency-Key -> 400
  const noIdem = await api("/api/v1/purchases", {
    method: "POST",
    token,
    merchantId,
    body: {
      items: [{ product_id: productId, quantity: 1 }],
      parts_count: 3,
    },
  });
  assert.equal(noIdem.status, 400);
  assert.equal(noIdem.body.code, "MISSING_IDEMPOTENCY_KEY");

  const idemKey = `idem_purchase_${t}`;
  const create1 = await api("/api/v1/purchases", {
    method: "POST",
    token,
    merchantId,
    idempotencyKey: idemKey,
    body: {
      items: [{ product_id: productId, quantity: 1 }],
      parts_count: 3,
      concept: "Comida entre 3",
    },
  });
  assert.equal(create1.status, 201);
  assert.equal(create1.body.status, "open");
  assert.equal(create1.body.total_centavos, 10000);
  assert.equal(create1.body.items.length, 1);
  assert.equal(create1.body.items[0].unit_price_centavos, 10000);
  assert.deepEqual(
    create1.body.contributions.map((c) => c.amount_centavos),
    [3333, 3333, 3334],
  );
  assert.ok(create1.body.contributions.every((c) => c.status === "pending"));

  // Verify ZERO payment_requests created when splitting (H-05)
  const prCount = await ownerPool.query(
    `SELECT COUNT(*)::int AS cnt
     FROM app.payment_request pr
     JOIN app.contribution c ON c.id = pr.contribution_id
     WHERE c.purchase_id = $1`,
    [create1.body.id],
  );
  assert.equal(prCount.rows[0].cnt, 0);

  // Change catalog price afterwards: purchase snapshot must stay 10000
  const updateProd = await api(`/api/v1/products/${productId}`, {
    method: "PATCH",
    token,
    merchantId,
    ifMatch: prodRes.etag,
    body: { price_centavos: 15000 },
  });
  assert.equal(updateProd.status, 200);

  // Duplicate POST with same Idempotency-Key returns same purchase without duplicating
  const create2 = await api("/api/v1/purchases", {
    method: "POST",
    token,
    merchantId,
    idempotencyKey: idemKey,
    body: {
      items: [{ product_id: productId, quantity: 1 }],
      parts_count: 3,
    },
  });
  assert.equal(create2.status, 200);
  assert.equal(create2.headers.get("idempotency-replayed"), "true");
  assert.equal(create2.body.id, create1.body.id);
  assert.equal(create2.body.items[0].unit_price_centavos, 10000);

  // Progress read (CU-08)
  const prog = await api(`/api/v1/purchases/${create1.body.id}/progress`, {
    token,
    merchantId,
  });
  assert.equal(prog.status, 200);
  assert.equal(prog.body.total_centavos, 10000);
  assert.equal(prog.body.confirmed_centavos, 0);
  assert.equal(prog.body.remaining_centavos, 10000);
  assert.equal(prog.body.total_contributions, 3);
  assert.equal(prog.body.paid_contributions, 0);
});

test("CU-05, CU-15 & RF-41: payer_link stores only hash, public open & consent work, revoked/expired return 410", async () => {
  const { t, token, merchantId } = await setupActiveMerchant();

  const benefRes = await api("/api/v1/people", {
    method: "POST",
    token,
    merchantId,
    body: { display_name: "Beneficiario Secreto", phone_e164: `+5255${Math.floor(10000000 + Math.random() * 89999999)}` },
  });
  assert.equal(benefRes.status, 201);

  const payerRes = await api("/api/v1/people", {
    method: "POST",
    token,
    merchantId,
    body: { display_name: "Familiar Pagador" },
  });
  assert.equal(payerRes.status, 201);

  const purRes = await api("/api/v1/purchases", {
    method: "POST",
    token,
    merchantId,
    idempotencyKey: `idem_link_${t}`,
    body: {
      items: [{ product_name: "Taller", unit_price_centavos: 12000, quantity: 1 }],
      parts_count: 3,
      beneficiary_person_id: benefRes.body.id,
      concept: "Taller mensual",
    },
  });
  assert.equal(purRes.status, 201);
  const contribId = purRes.body.contributions[2].id;

  // Reassign pending contribution payer (RF-41)
  const reassigned = await api(`/api/v1/contributions/${contribId}`, {
    method: "PATCH",
    token,
    merchantId,
    body: { payer_person_id: payerRes.body.id },
  });
  assert.equal(reassigned.status, 200);
  assert.equal(reassigned.body.payer_person_id, payerRes.body.id);

  // Issue payer link
  const issued = await api(`/api/v1/contributions/${contribId}/payer-links`, {
    method: "POST",
    token,
    merchantId,
    body: { expires_in_seconds: 3600 },
  });
  assert.equal(issued.status, 201);
  assert.ok(issued.body.token);
  assert.ok(issued.body.pay_url.endsWith(`/pay/${issued.body.token}`));

  // Verify DB stores ONLY SHA-256 hash, never raw token
  const dbLink = await ownerPool.query("SELECT token_hash FROM app.payer_link WHERE id = $1", [
    issued.body.id,
  ]);
  const expectedHash = crypto.createHash("sha256").update(issued.body.token, "utf8").digest("hex");
  assert.equal(dbLink.rows[0].token_hash, expectedHash);
  assert.notEqual(dbLink.rows[0].token_hash, issued.body.token);

  // Merchant list never leaks token or token_hash
  const linkList = await api(`/api/v1/contributions/${contribId}/payer-links`, { token, merchantId });
  assert.equal(linkList.status, 200);
  assert.equal("token_hash" in linkList.body.items[0], false);
  assert.equal("token" in linkList.body.items[0], false);

  // Unauthenticated public open shows minimal concept/amount without beneficiary PII
  const publicOpen = await api(`/api/pay/${issued.body.token}`);
  assert.equal(publicOpen.status, 200);
  assert.equal(publicOpen.body.contribution_id, contribId);
  assert.equal(publicOpen.body.contribution_amount_centavos, 4000);
  assert.equal(publicOpen.body.has_codi_push_consent, false);
  assert.equal(JSON.stringify(publicOpen.body).includes("Beneficiario Secreto"), false);
  assert.ok(publicOpen.body.last_opened_at);

  // Grant consent via public payer link
  const consentRes = await api(`/api/pay/${issued.body.token}/consent`, {
    method: "POST",
    body: { purpose: "codi_push", policy_version: "v1" },
  });
  assert.equal(consentRes.status, 201);
  assert.equal(consentRes.body.channel, "payer_link");

  const publicOpenAfter = await api(`/api/pay/${issued.body.token}`);
  assert.equal(publicOpenAfter.status, 200);
  assert.equal(publicOpenAfter.body.has_codi_push_consent, true);

  // Revoke link -> public open & consent return 410 PAYER_LINK_REVOKED
  const revoked = await api(`/api/v1/payer-links/${issued.body.id}/revoke`, {
    method: "POST",
    token,
    merchantId,
  });
  assert.equal(revoked.status, 200);
  assert.ok(revoked.body.revoked_at);

  const openRevoked = await api(`/api/pay/${issued.body.token}`);
  assert.equal(openRevoked.status, 410);
  assert.equal(openRevoked.body.code, "PAYER_LINK_REVOKED");

  const consentRevoked = await api(`/api/pay/${issued.body.token}/consent`, {
    method: "POST",
    body: { purpose: "payment_reminder", policy_version: "v1" },
  });
  assert.equal(consentRevoked.status, 410);

  // Expired link -> 410 PAYER_LINK_EXPIRED
  const issued2 = await api(`/api/v1/contributions/${contribId}/payer-links`, {
    method: "POST",
    token,
    merchantId,
    body: { expires_in_seconds: 600 },
  });
  assert.equal(issued2.status, 201);
  await ownerPool.query("UPDATE app.payer_link SET expires_at = now() - interval '1 minute' WHERE id = $1", [
    issued2.body.id,
  ]);
  const openExpired = await api(`/api/pay/${issued2.body.token}`);
  assert.equal(openExpired.status, 410);
  assert.equal(openExpired.body.code, "PAYER_LINK_EXPIRED");

  // Unknown token -> 404
  const openUnknown = await api(`/api/pay/${"a".repeat(32)}`);
  assert.equal(openUnknown.status, 404);
});

test("CU-13 & RN-26 + cross-tenant: cancel open -> cancelled, cancel partial -> review, cross-tenant -> 404", async () => {
  const mA = await setupActiveMerchant();
  const mB = await setupActiveMerchant();

  // Open purchase cancelled cleanly
  const pOpen = await api("/api/v1/purchases", {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    idempotencyKey: `idem_open_${mA.t}`,
    body: {
      items: [{ product_name: "Desayuno", unit_price_centavos: 5000, quantity: 1 }],
      parts_count: 1,
    },
  });
  assert.equal(pOpen.status, 201);

  // Cross-tenant access blocked (404)
  const crossGet = await api(`/api/v1/purchases/${pOpen.body.id}`, {
    token: mB.token,
    merchantId: mB.merchantId,
  });
  assert.equal(crossGet.status, 404);

  const cancelOpen = await api(`/api/v1/purchases/${pOpen.body.id}/cancel`, {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    body: { reason: "cliente cancelo" },
  });
  assert.equal(cancelOpen.status, 200);
  assert.equal(cancelOpen.body.status, "cancelled");

  // Partial purchase (1 confirmed contribution) -> cancel moves to review (RN-26)
  const pPartial = await api("/api/v1/purchases", {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    idempotencyKey: `idem_partial_${mA.t}`,
    body: {
      items: [{ product_name: "Paquete", unit_price_centavos: 8000, quantity: 1 }],
      parts_count: 2,
    },
  });
  assert.equal(pPartial.status, 201);
  const firstContribId = pPartial.body.contributions[0].id;
  const peyResId = `pey_qr_p5_${mA.t}`;

  await ownerPool.query(
    `INSERT INTO app.payment_request
       (merchant_id, contribution_id, bank_account_id, channel, amount_centavos, num_ref, expiration_seconds, status, pey_resource_id, expires_at)
     VALUES ($1, $2, $3, 'qr', 4000, '555001', 600, 'requested', $4, now() + interval '10 minutes')`,
    [mA.merchantId, firstContribId, mA.bankAccountId, peyResId],
  );
  await systemPool.query(
    `SELECT * FROM app.apply_payment_event($1, 'payment.paid', $2, $3, 4000, '555001', $4)`,
    [`wh_p5_${mA.t}`, peyResId, `tx_p5_${mA.t}`, mA.peyBankAccountId],
  );

  const cancelPartial = await api(`/api/v1/purchases/${pPartial.body.id}/cancel`, {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    body: { reason: "cancelar con pago parcial" },
  });
  assert.equal(cancelPartial.status, 200);
  assert.equal(cancelPartial.body.status, "review");
  assert.ok(cancelPartial.body.review_case_id);
});
