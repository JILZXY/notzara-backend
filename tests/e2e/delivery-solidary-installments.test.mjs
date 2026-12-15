import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { Pool } from "pg";
import { signInWithFixture } from "../helpers/auth-fixture.mjs";
import { completeTestStepUp } from "../helpers/webauthn-test-client.mjs";

const BASE_URL = process.env.APP_BASE_URL ?? "http://127.0.0.1:3000";
const WEBHOOK_SECRET = process.env.PEY_WEBHOOK_SECRET;
const ownerUrl = process.env.DATABASE_URL_OWNER;
assert.ok(ownerUrl, "DATABASE_URL_OWNER is required");
assert.ok(WEBHOOK_SECRET, "PEY_WEBHOOK_SECRET is required");

const ownerPool = new Pool({ connectionString: ownerUrl, max: 6 });

function tag() {
  return crypto.randomUUID().slice(0, 8);
}

async function api(path, { method = "GET", token, merchantId, idempotencyKey, body } = {}) {
  const headers = {};
  if (token) {
    headers.Cookie = token;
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
    body: text ? JSON.parse(text) : null,
  };
}

async function setupMerchant() {
  const t = tag();
  const signIn = await signInWithFixture(api, { authSubject: `p8_owner_${t}`, displayName: `Owner ${t}` });
  const token = signIn.token;

  const merchant = await api("/api/v1/merchants", {
    method: "POST",
    token,
    body: { name: `Comercio P8 ${t}` },
  });
  assert.equal(merchant.status, 201);
  const merchantId = merchant.body.merchant.id;

  const peyBankAccountId = `pey_p8_${t}`;
  const ba = await api("/api/v1/bank-accounts", {
    method: "POST",
    token,
    merchantId,
    body: {
      alias: "Cuenta P8",
      provider_account_id: peyBankAccountId,
      clabe_last4: "8888",
      is_test_account: true,
    },
  });
  assert.equal(ba.status, 201);

  const act = await api(`/api/v1/bank-accounts/${ba.body.id}/activate`, {
    method: "POST",
    token,
    merchantId,
  });
  assert.equal(act.status, 200);

  return { t, token, merchantId, peyBankAccountId };
}

before(async () => {
  await ownerPool.query("SELECT 1");
});

after(async () => {
  await ownerPool.end();
});

test("CU-11 Installments: idempotent per period, 0 payment_requests (RN-09/RN-17), paused blocked, staff 403", async () => {
  const m = await setupMerchant();

  const staffSub = `p8_inst_staff_${tag()}`;
  const staffAuth = await signInWithFixture(api, { authSubject: staffSub, displayName: "Staff Cuotas" });
  await api("/api/v1/members", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    body: { auth_subject: staffSub, role: "staff" },
  });

  const plan = await api("/api/v1/plans", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    body: { name: `Plan Mensual ${m.t}`, amount_centavos: 2500, billing_day: 15, active: true },
  });
  assert.equal(plan.status, 201);

  const person = await api("/api/v1/people", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    body: { display_name: "Alumna Cuota", phone_e164: `+5255${Math.floor(10000000 + Math.random() * 89999999)}` },
  });
  assert.equal(person.status, 201);

  const sub = await api("/api/v1/subscriptions", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    body: { plan_id: plan.body.id, beneficiary_person_id: person.body.id },
  });
  assert.equal(sub.status, 201);

  // Missing Idempotency-Key -> 400
  const missingIdem = await api(`/api/v1/subscriptions/${sub.body.id}/installments`, {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    body: { period_key: "2026-12" },
  });
  assert.equal(missingIdem.status, 400);

  // First generation -> 201 created: true, 1 pending contribution, 0 payment_requests
  const gen1 = await api(`/api/v1/subscriptions/${sub.body.id}/installments`, {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    idempotencyKey: `p8-gen1-${tag()}`,
    body: { period_key: "2026-12" },
  });
  assert.equal(gen1.status, 201);
  assert.equal(gen1.body.created, true);
  assert.equal(gen1.body.period_key, "2026-12");
  assert.equal(gen1.body.purchase.kind, "installment");
  assert.equal(gen1.body.purchase.total_centavos, 2500);
  assert.equal(gen1.body.purchase.contributions.length, 1);

  const prCount = await ownerPool.query(
    `SELECT COUNT(*)::int AS cnt
     FROM app.payment_request pr
     JOIN app.contribution c ON c.id = pr.contribution_id
     WHERE c.purchase_id = $1`,
    [gen1.body.purchase.id],
  );
  assert.equal(prCount.rows[0].cnt, 0);

  // Second generation with DIFFERENT Idempotency-Key and SAME period -> 200 created: false, same purchase id
  const gen2 = await api(`/api/v1/subscriptions/${sub.body.id}/installments`, {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    idempotencyKey: `p8-gen2-${tag()}`,
    body: { period_key: "2026-12" },
  });
  assert.equal(gen2.status, 200);
  assert.equal(gen2.body.created, false);
  assert.equal(gen2.body.purchase.id, gen1.body.purchase.id);

  // Batch generate for billing_day 15 ("2027-01-15") twice -> 1st >= 1, 2nd === 0
  const batch1 = await api("/api/v1/installments/generate", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    idempotencyKey: `p8-b1-${tag()}`,
    body: { target_date: "2027-01-15" },
  });
  assert.equal(batch1.status, 200);
  assert.equal(batch1.body.created_count, 1);
  assert.equal(batch1.body.period_key, "2027-01");

  const batch2 = await api("/api/v1/installments/generate", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    idempotencyKey: `p8-b2-${tag()}`,
    body: { target_date: "2027-01-15" },
  });
  assert.equal(batch2.status, 200);
  assert.equal(batch2.body.created_count, 0);

  const dbInstCount = await ownerPool.query(
    `SELECT COUNT(*)::int AS cnt FROM app.purchase WHERE subscription_id = $1`,
    [sub.body.id],
  );
  assert.equal(dbInstCount.rows[0].cnt, 2);

  // Staff -> 403
  const staffGen = await api("/api/v1/installments/generate", {
    method: "POST",
    token: staffAuth.token,
    merchantId: m.merchantId,
    idempotencyKey: `p8-staff-${tag()}`,
    body: { target_date: "2027-02-15" },
  });
  assert.equal(staffGen.status, 403);

  // Paused subscription -> 422 SUBSCRIPTION_NOT_ACTIVE
  const paused = await api(`/api/v1/subscriptions/${sub.body.id}`, {
    method: "PATCH",
    token: m.token,
    merchantId: m.merchantId,
    body: { status: "paused" },
  });
  assert.equal(paused.status, 200);

  const genPaused = await api(`/api/v1/subscriptions/${sub.body.id}/installments`, {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    idempotencyKey: `p8-paused-${tag()}`,
    body: { period_key: "2027-02" },
  });
  assert.equal(genPaused.status, 422);
  assert.equal(genPaused.body.code, "SUBSCRIPTION_NOT_ACTIVE");
});
