import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { Pool } from "pg";
import { signInWithFixture } from "../helpers/auth-fixture.mjs";
import { completeTestStepUp } from "../helpers/webauthn-test-client.mjs";

const BASE_URL = process.env.APP_BASE_URL ?? "http://127.0.0.1:3000";
const appUrl = process.env.DATABASE_URL;
assert.ok(appUrl, "DATABASE_URL is required");

const appPool = new Pool({ connectionString: appUrl, max: 4 });

function tag() {
  return crypto.randomUUID().slice(0, 8);
}

function randomPhone() {
  return `+5255${Math.floor(10000000 + Math.random() * 89999999)}`;
}

async function api(path, { method = "GET", token, merchantId, ifMatch, body } = {}) {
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

async function signIn(authSubject, displayName) {
  return signInWithFixture(api, { authSubject, displayName });
}

async function setupMerchantWithRoles() {
  const t = tag();
  const owner = await signIn(`p4_owner_${t}`, `Owner ${t}`);
  const mRes = await api("/api/v1/merchants", {
    method: "POST",
    token: owner.token,
    body: { name: `Comercio P4 ${t}` },
  });
  assert.equal(mRes.status, 201);
  const merchantId = mRes.body.merchant.id;

  const adminAdd = await api("/api/v1/members", {
    method: "POST",
    token: owner.token,
    merchantId,
    body: { auth_subject: `p4_admin_${t}`, display_name: `Admin ${t}`, role: "admin" },
  });
  assert.equal(adminAdd.status, 201);

  const staffAdd = await api("/api/v1/members", {
    method: "POST",
    token: owner.token,
    merchantId,
    body: { auth_subject: `p4_staff_${t}`, display_name: `Staff ${t}`, role: "staff" },
  });
  assert.equal(staffAdd.status, 201);

  const admin = await signIn(`p4_admin_${t}`, `Admin ${t}`);
  const staff = await signIn(`p4_staff_${t}`, `Staff ${t}`);
  return { t, owner, admin, staff, merchantId };
}

async function runAsTenant(userId, merchantId, fn) {
  const client = await appPool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT * FROM app.use_tenant($1::uuid, $2::uuid)", [userId, merchantId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

before(async () => {
  await appPool.query("SELECT 1");
});

after(async () => {
  await appPool.end();
});

test("CU-02 Catalog & Plans: centavos > 0, billing_day 1-28, cursor pagination, ETag/If-Match 412, staff 403", async () => {
  const { owner, admin, staff, merchantId } = await setupMerchantWithRoles();

  // Invalid price <= 0 rejected
  const badPrice = await api("/api/v1/products", {
    method: "POST",
    token: owner.token,
    merchantId,
    body: { name: "Gratis", price_centavos: 0 },
  });
  assert.equal(badPrice.status, 422);

  // Staff blocked from creating products & plans
  const staffProd = await api("/api/v1/products", {
    method: "POST",
    token: staff.token,
    merchantId,
    body: { name: "Prohibido", price_centavos: 1000 },
  });
  assert.equal(staffProd.status, 403);

  const staffPlan = await api("/api/v1/plans", {
    method: "POST",
    token: staff.token,
    merchantId,
    body: { name: "Plan Staff", amount_centavos: 1000, billing_day: 10 },
  });
  assert.equal(staffPlan.status, 403);

  // Admin creates standard and solidary products
  const p1 = await api("/api/v1/products", {
    method: "POST",
    token: admin.token,
    merchantId,
    body: { name: "Desayuno", price_centavos: 6500, is_solidary_eligible: false },
  });
  assert.equal(p1.status, 201);
  assert.equal(p1.etag, '"v1"');

  const p2 = await api("/api/v1/products", {
    method: "POST",
    token: admin.token,
    merchantId,
    body: { name: "Cafe suspendido", price_centavos: 3500, is_solidary_eligible: true },
  });
  assert.equal(p2.status, 201);

  // Cursor pagination limit=1
  const page1 = await api("/api/v1/products?limit=1", { token: staff.token, merchantId });
  assert.equal(page1.status, 200);
  assert.equal(page1.body.items.length, 1);
  assert.ok(page1.body.next_cursor);

  const page2 = await api(`/api/v1/products?limit=1&cursor=${encodeURIComponent(page1.body.next_cursor)}`, {
    token: staff.token,
    merchantId,
  });
  assert.equal(page2.status, 200);
  assert.equal(page2.body.items.length, 1);
  assert.equal(page2.body.next_cursor, null);
  assert.notEqual(page1.body.items[0].id, page2.body.items[0].id);

  // ETag / If-Match 412 checks on product
  const noIfMatch = await api(`/api/v1/products/${p1.body.id}`, {
    method: "PATCH",
    token: admin.token,
    merchantId,
    body: { price_centavos: 7000 },
  });
  assert.equal(noIfMatch.status, 412);
  assert.equal(noIfMatch.body.code, "PRECONDITION_FAILED");

  const staleIfMatch = await api(`/api/v1/products/${p1.body.id}`, {
    method: "PATCH",
    token: admin.token,
    merchantId,
    ifMatch: '"v99"',
    body: { price_centavos: 7000 },
  });
  assert.equal(staleIfMatch.status, 412);

  const okPatch = await api(`/api/v1/products/${p1.body.id}`, {
    method: "PATCH",
    token: admin.token,
    merchantId,
    ifMatch: p1.etag,
    body: { price_centavos: 7000, active: false },
  });
  assert.equal(okPatch.status, 200);
  assert.equal(okPatch.etag, '"v2"');
  assert.equal(okPatch.body.price_centavos, 7000);
  assert.equal(okPatch.body.active, false);

  // Plans: billing_day 1-28 + ETag 412
  const badDay = await api("/api/v1/plans", {
    method: "POST",
    token: owner.token,
    merchantId,
    body: { name: "Dia 29", amount_centavos: 15000, billing_day: 29 },
  });
  assert.equal(badDay.status, 422);

  const plan = await api("/api/v1/plans", {
    method: "POST",
    token: owner.token,
    merchantId,
    body: { name: "Club Mensual", amount_centavos: 20000, billing_day: 15 },
  });
  assert.equal(plan.status, 201);
  assert.equal(plan.etag, '"v1"');

  const planStale = await api(`/api/v1/plans/${plan.body.id}`, {
    method: "PATCH",
    token: owner.token,
    merchantId,
    ifMatch: '"v2"',
    body: { billing_day: 20 },
  });
  assert.equal(planStale.status, 412);

  const planOk = await api(`/api/v1/plans/${plan.body.id}`, {
    method: "PATCH",
    token: owner.token,
    merchantId,
    ifMatch: plan.etag,
    body: { billing_day: 20 },
  });
  assert.equal(planOk.status, 200);
  assert.equal(planOk.etag, '"v2"');
  assert.equal(planOk.body.billing_day, 20);
});

test("CU-16 & CU-25: people ETag 412, unique active consent + revoke + re-grant, subscription lifecycle", async () => {
  const { owner, staff, merchantId } = await setupMerchantWithRoles();

  const personRes = await api("/api/v1/people", {
    method: "POST",
    token: staff.token,
    merchantId,
    body: {
      display_name: "Ana Lopez",
      phone_e164: randomPhone(),
      email: "ana@example.test",
    },
  });
  assert.equal(personRes.status, 201);
  assert.equal(personRes.etag, '"v1"');
  const personId = personRes.body.id;

  const personStale = await api(`/api/v1/people/${personId}`, {
    method: "PATCH",
    token: staff.token,
    merchantId,
    ifMatch: '"v9"',
    body: { display_name: "Ana M. Lopez" },
  });
  assert.equal(personStale.status, 412);

  const personOk = await api(`/api/v1/people/${personId}`, {
    method: "PATCH",
    token: staff.token,
    merchantId,
    ifMatch: personRes.etag,
    body: { display_name: "Ana Maria Lopez" },
  });
  assert.equal(personOk.status, 200);
  assert.equal(personOk.etag, '"v2"');

  // Consents: unique active per (person, purpose), revoke, then re-grant
  const c1 = await api(`/api/v1/people/${personId}/consents`, {
    method: "POST",
    token: staff.token,
    merchantId,
    body: { purpose: "codi_push", channel: "payer_link", policy_version: "v1" },
  });
  assert.equal(c1.status, 201);

  const cDup = await api(`/api/v1/people/${personId}/consents`, {
    method: "POST",
    token: staff.token,
    merchantId,
    body: { purpose: "codi_push", channel: "web", policy_version: "v1" },
  });
  assert.equal(cDup.status, 409);

  const cRevoke = await api(`/api/v1/people/${personId}/consents/${c1.body.id}/revoke`, {
    method: "POST",
    token: staff.token,
    merchantId,
  });
  assert.equal(cRevoke.status, 200);
  assert.ok(cRevoke.body.revoked_at);

  const cRegrant = await api(`/api/v1/people/${personId}/consents`, {
    method: "POST",
    token: staff.token,
    merchantId,
    body: { purpose: "codi_push", channel: "in_person", policy_version: "v2" },
  });
  assert.equal(cRegrant.status, 201);

  // Subscriptions CU-25
  const planRes = await api("/api/v1/plans", {
    method: "POST",
    token: owner.token,
    merchantId,
    body: { name: "Academia", amount_centavos: 30000, billing_day: 5 },
  });
  assert.equal(planRes.status, 201);
  const planId = planRes.body.id;

  const staffSubDenied = await api("/api/v1/subscriptions", {
    method: "POST",
    token: staff.token,
    merchantId,
    body: { plan_id: planId, beneficiary_person_id: personId },
  });
  assert.equal(staffSubDenied.status, 403);

  const sub1 = await api("/api/v1/subscriptions", {
    method: "POST",
    token: owner.token,
    merchantId,
    body: { plan_id: planId, beneficiary_person_id: personId },
  });
  assert.equal(sub1.status, 201);
  assert.equal(sub1.body.status, "active");

  // Duplicate live (plan, beneficiary) rejected with 409
  const subDup = await api("/api/v1/subscriptions", {
    method: "POST",
    token: owner.token,
    merchantId,
    body: { plan_id: planId, beneficiary_person_id: personId },
  });
  assert.equal(subDup.status, 409);

  // Pause -> active -> cancel -> terminal 422 -> new subscription allowed
  const paused = await api(`/api/v1/subscriptions/${sub1.body.id}`, {
    method: "PATCH",
    token: owner.token,
    merchantId,
    body: { status: "paused" },
  });
  assert.equal(paused.status, 200);
  assert.equal(paused.body.status, "paused");
  assert.ok(paused.body.paused_at);

  const resumed = await api(`/api/v1/subscriptions/${sub1.body.id}`, {
    method: "PATCH",
    token: owner.token,
    merchantId,
    body: { status: "active" },
  });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.body.status, "active");

  const cancelled = await api(`/api/v1/subscriptions/${sub1.body.id}`, {
    method: "PATCH",
    token: owner.token,
    merchantId,
    body: { status: "cancelled" },
  });
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.status, "cancelled");
  assert.ok(cancelled.body.cancelled_at);

  const editCancelled = await api(`/api/v1/subscriptions/${sub1.body.id}`, {
    method: "PATCH",
    token: owner.token,
    merchantId,
    body: { status: "active" },
  });
  assert.equal(editCancelled.status, 422);

  const sub2 = await api("/api/v1/subscriptions", {
    method: "POST",
    token: owner.token,
    merchantId,
    body: { plan_id: planId, beneficiary_person_id: personId },
  });
  assert.equal(sub2.status, 201);
});

test("CU-23 Anonymization & cross-tenant isolation: anonymize scrubs PII, revokes consents, preserves finances", async () => {
  const mA = await setupMerchantWithRoles();
  const mB = await setupMerchantWithRoles();

  const personRes = await api("/api/v1/people", {
    method: "POST",
    token: mA.owner.token,
    merchantId: mA.merchantId,
    body: {
      display_name: "Carlos Ruiz",
      phone_e164: randomPhone(),
      email: "carlos@example.test",
    },
  });
  assert.equal(personRes.status, 201);
  const personId = personRes.body.id;

  const consentRes = await api(`/api/v1/people/${personId}/consents`, {
    method: "POST",
    token: mA.owner.token,
    merchantId: mA.merchantId,
    body: { purpose: "payment_reminder", channel: "web", policy_version: "v1" },
  });
  assert.equal(consentRes.status, 201);

  // Attach financial records (purchase + contribution) to this person
  const { purchaseId, contributionId } = await runAsTenant(mA.owner.user.id, mA.merchantId, async (tx) => {
    const p = await tx.query(
      `INSERT INTO app.purchase (merchant_id, total_centavos, beneficiary_person_id, concept, expires_at)
       VALUES ($1, 8000, $2, 'Compra vinculada', now() + interval '1 hour') RETURNING id`,
      [mA.merchantId, personId],
    );
    const c = await tx.query(
      `INSERT INTO app.contribution (merchant_id, purchase_id, payer_person_id, sequence_no, amount_centavos, concept)
       VALUES ($1, $2, $3, 1, 8000, 'Pago unico') RETURNING id`,
      [mA.merchantId, p.rows[0].id, personId],
    );
    return { purchaseId: p.rows[0].id, contributionId: c.rows[0].id };
  });

  // Cross-tenant access from Merchant B returns 404
  const crossGet = await api(`/api/v1/people/${personId}`, {
    token: mB.owner.token,
    merchantId: mB.merchantId,
  });
  assert.equal(crossGet.status, 404);

  const crossAnon = await api(`/api/v1/people/${personId}/anonymize`, {
    method: "POST",
    token: mB.owner.token,
    merchantId: mB.merchantId,
  });
  assert.equal(crossAnon.status, 404);

  // Staff cannot anonymize (403)
  const staffAnon = await api(`/api/v1/people/${personId}/anonymize`, {
    method: "POST",
    token: mA.staff.token,
    merchantId: mA.merchantId,
  });
  assert.equal(staffAnon.status, 403);

  // Admin anonymizes person
  const adminAnon = await api(`/api/v1/people/${personId}/anonymize`, {
    method: "POST",
    token: mA.admin.token,
    merchantId: mA.merchantId,
  });
  assert.equal(adminAnon.status, 200);
  assert.equal(adminAnon.body.phone_e164, null);
  assert.equal(adminAnon.body.email, null);
  assert.ok(adminAnon.body.anonymized_at);
  assert.equal(adminAnon.etag, '"v2"');

  // Consents revoked
  const consentsAfter = await api(`/api/v1/people/${personId}/consents`, {
    token: mA.owner.token,
    merchantId: mA.merchantId,
  });
  assert.equal(consentsAfter.status, 200);
  assert.ok(consentsAfter.body.items.every((c) => c.revoked_at !== null));

  // Financial records preserved + audit chain valid
  await runAsTenant(mA.owner.user.id, mA.merchantId, async (tx) => {
    const pur = await tx.query("SELECT total_centavos, beneficiary_person_id FROM app.purchase WHERE id = $1", [
      purchaseId,
    ]);
    assert.equal(BigInt(pur.rows[0].total_centavos), 8000n);
    assert.equal(pur.rows[0].beneficiary_person_id, personId);

    const con = await tx.query("SELECT amount_centavos, payer_person_id FROM app.contribution WHERE id = $1", [
      contributionId,
    ]);
    assert.equal(BigInt(con.rows[0].amount_centavos), 8000n);
    assert.equal(con.rows[0].payer_person_id, personId);

    const chain = await tx.query("SELECT * FROM app.verify_audit_chain($1::uuid)", [mA.merchantId]);
    assert.equal(chain.rows[0].valid, true);
  });
});
