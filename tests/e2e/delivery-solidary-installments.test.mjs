import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { Pool } from "pg";

const require = createRequire(import.meta.url);
const { signStandardWebhook } = require("../../dist/lib/webhooks/standard-webhooks.js");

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

async function payContributionViaWebhook({
  token,
  merchantId,
  contributionId,
  amountPesos,
  peyBankAccountId,
}) {
  const reqRes = await api(`/api/v1/contributions/${contributionId}/payment-requests`, {
    method: "POST",
    token,
    merchantId,
    body: { channel: "qr", expiration_seconds: 600 },
  });
  assert.equal(reqRes.status, 201);

  const row = await ownerPool.query(
    `SELECT pey_resource_id FROM app.payment_request WHERE id = $1`,
    [reqRes.body.id],
  );
  const peyResourceId = row.rows[0].pey_resource_id;

  const webhookId = `wh_p8_${tag()}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const rawBody = JSON.stringify({
    eventType: "payment.paid",
    transactionId: `tx_p8_${tag()}`,
    qrId: peyResourceId,
    amount: amountPesos,
    numRef: reqRes.body.num_ref,
    bankAccountId: peyBankAccountId,
  });
  const signature = signStandardWebhook({
    secret: WEBHOOK_SECRET,
    webhookId,
    timestamp,
    rawBody,
  });

  const whRes = await fetch(`${BASE_URL}/api/webhooks/pey`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "webhook-id": webhookId,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": signature,
    },
    body: rawBody,
  });
  assert.equal(whRes.status, 200);
}

async function setupMerchant() {
  const t = tag();
  const signIn = await api("/api/v1/auth/session", {
    method: "POST",
    body: { auth_subject: `p8_owner_${t}`, display_name: `Owner ${t}` },
  });
  assert.equal(signIn.status, 200);
  const token = signIn.body.token;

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

test("CU-09 Delivery: requires paid, single delivery idempotent, cross-tenant isolated", async () => {
  const mA = await setupMerchant();
  const mB = await setupMerchant();

  const prod = await api("/api/v1/products", {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    body: { name: `Kit ${mA.t}`, price_centavos: 1000 },
  });
  assert.equal(prod.status, 201);

  const purchase = await api("/api/v1/purchases", {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    idempotencyKey: `p8-del-${tag()}`,
    body: {
      kind: "standard",
      concept: "Pedido entrega",
      parts_count: 2,
      items: [{ product_id: prod.body.id, quantity: 1 }],
    },
  });
  assert.equal(purchase.status, 201);
  const purchaseId = purchase.body.id;

  // Open purchase -> 422 PURCHASE_NOT_PAID
  const openDel = await api(`/api/v1/purchases/${purchaseId}/delivery`, {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    body: { notes: "Intento temprano" },
  });
  assert.equal(openDel.status, 422);
  assert.equal(openDel.body.code, "PURCHASE_NOT_PAID");

  // Pay part 1 (partial) -> 422 PURCHASE_NOT_PAID
  await payContributionViaWebhook({
    token: mA.token,
    merchantId: mA.merchantId,
    contributionId: purchase.body.contributions[0].id,
    amountPesos: 5.0,
    peyBankAccountId: mA.peyBankAccountId,
  });

  const partialDel = await api(`/api/v1/purchases/${purchaseId}/delivery`, {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
  });
  assert.equal(partialDel.status, 422);
  assert.equal(partialDel.body.code, "PURCHASE_NOT_PAID");

  // Pay part 2 (paid) -> 201 Created
  await payContributionViaWebhook({
    token: mA.token,
    merchantId: mA.merchantId,
    contributionId: purchase.body.contributions[1].id,
    amountPesos: 5.0,
    peyBankAccountId: mA.peyBankAccountId,
  });

  const firstDel = await api(`/api/v1/purchases/${purchaseId}/delivery`, {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    body: { notes: "Entregado en mostrador" },
  });
  assert.equal(firstDel.status, 201);
  assert.equal(firstDel.body.created, true);
  assert.equal(firstDel.body.purchase_status, "delivered");
  assert.equal(firstDel.body.delivery.notes, "Entregado en mostrador");

  // Second POST -> 200 idempotent repeat returning existing delivery
  const repeatDel = await api(`/api/v1/purchases/${purchaseId}/delivery`, {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    body: { notes: "Otra nota ignorada" },
  });
  assert.equal(repeatDel.status, 200);
  assert.equal(repeatDel.body.created, false);
  assert.equal(repeatDel.body.delivery.id, firstDel.body.delivery.id);

  const getDel = await api(`/api/v1/purchases/${purchaseId}/delivery`, {
    token: mA.token,
    merchantId: mA.merchantId,
  });
  assert.equal(getDel.status, 200);
  assert.equal(getDel.body.id, firstDel.body.delivery.id);

  // Cross-tenant GET/POST -> 404
  const crossGet = await api(`/api/v1/purchases/${purchaseId}/delivery`, {
    token: mB.token,
    merchantId: mB.merchantId,
  });
  assert.equal(crossGet.status, 404);
});

test("CU-10 & CU-26 Solidary units: created only on paid, anonymous (RN-15), single atomic redeem, voiding", async () => {
  const m = await setupMerchant();

  const staffSub = `p8_staff_${tag()}`;
  const staffAuth = await api("/api/v1/auth/session", {
    method: "POST",
    body: { auth_subject: staffSub, display_name: "Staff P8" },
  });
  await api("/api/v1/members", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    body: { auth_subject: staffSub, role: "staff" },
  });

  const prod = await api("/api/v1/products", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    body: { name: `Beca solidaria ${m.t}`, price_centavos: 1500, is_solidary_eligible: true },
  });
  assert.equal(prod.status, 201);

  const person = await api("/api/v1/people", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    body: { display_name: "Beneficiario Anonimo", phone_e164: `+5255${Math.floor(10000000 + Math.random() * 89999999)}` },
  });
  assert.equal(person.status, 201);

  const pur1 = await api("/api/v1/purchases", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    idempotencyKey: `p8-sol1-${tag()}`,
    body: {
      kind: "solidary",
      concept: "Unidad solidaria 1",
      beneficiary_person_id: person.body.id,
      parts_count: 1,
      items: [{ product_id: prod.body.id, quantity: 1 }],
    },
  });
  assert.equal(pur1.status, 201);

  // Before paid -> 0 solidary units
  const beforePaid = await api("/api/v1/solidary-units", {
    token: m.token,
    merchantId: m.merchantId,
  });
  assert.equal(beforePaid.status, 200);
  assert.equal(beforePaid.body.items.length, 0);

  // Pay pur1 -> 1 available unit
  await payContributionViaWebhook({
    token: m.token,
    merchantId: m.merchantId,
    contributionId: pur1.body.contributions[0].id,
    amountPesos: 15.0,
    peyBankAccountId: m.peyBankAccountId,
  });

  const avail = await api("/api/v1/solidary-units?status=available", {
    token: m.token,
    merchantId: m.merchantId,
  });
  assert.equal(avail.status, 200);
  assert.equal(avail.body.items.length, 1);
  const unit1 = avail.body.items[0];
  assert.match(unit1.code, /^SOL-/);
  assert.equal(unit1.status, "available");
  // RN-15: no donor/beneficiary PII fields on solidary unit
  assert.equal("beneficiary_person_id" in unit1, false);
  assert.equal("payer_person_id" in unit1, false);
  assert.equal(JSON.stringify(unit1).includes("Beneficiario Anonimo"), false);

  // Concurrent double redeem: exactly one 200 and one 409 SOLIDARY_UNIT_NOT_AVAILABLE
  const [r1, r2] = await Promise.all([
    api("/api/v1/solidary-units/redeem", {
      method: "POST",
      token: m.token,
      merchantId: m.merchantId,
      body: { code: unit1.code },
    }),
    api("/api/v1/solidary-units/redeem", {
      method: "POST",
      token: m.token,
      merchantId: m.merchantId,
      body: { code: unit1.code },
    }),
  ]);
  const statuses = [r1.status, r2.status].sort();
  assert.deepEqual(statuses, [200, 409]);
  const failedRedeem = r1.status === 409 ? r1 : r2;
  assert.equal(failedRedeem.body.code, "SOLIDARY_UNIT_NOT_AVAILABLE");

  // 2nd solidary purchase -> staff void rejected 403 -> owner voids -> redeem voided rejected 409
  const pur2 = await api("/api/v1/purchases", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    idempotencyKey: `p8-sol2-${tag()}`,
    body: {
      kind: "solidary",
      concept: "Unidad solidaria 2",
      parts_count: 1,
      items: [{ product_id: prod.body.id, quantity: 1 }],
    },
  });
  assert.equal(pur2.status, 201);
  await payContributionViaWebhook({
    token: m.token,
    merchantId: m.merchantId,
    contributionId: pur2.body.contributions[0].id,
    amountPesos: 15.0,
    peyBankAccountId: m.peyBankAccountId,
  });

  const avail2 = await api("/api/v1/solidary-units?status=available", {
    token: m.token,
    merchantId: m.merchantId,
  });
  assert.equal(avail2.body.items.length, 1);
  const unit2 = avail2.body.items[0];

  const staffVoid = await api(`/api/v1/solidary-units/${unit2.id}/void`, {
    method: "POST",
    token: staffAuth.body.token,
    merchantId: m.merchantId,
    body: { reason: "Staff no puede" },
  });
  assert.equal(staffVoid.status, 403);

  const ownerVoid = await api(`/api/v1/solidary-units/${unit2.id}/void`, {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    body: { reason: "Vencida manualmente" },
  });
  assert.equal(ownerVoid.status, 200);
  assert.equal(ownerVoid.body.status, "void");
  assert.ok(ownerVoid.body.voided_at);

  const redeemVoided = await api("/api/v1/solidary-units/redeem", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    body: { code: unit2.code },
  });
  assert.equal(redeemVoided.status, 409);
  assert.equal(redeemVoided.body.code, "SOLIDARY_UNIT_NOT_AVAILABLE");
});

test("CU-11 Installments: idempotent per period, 0 payment_requests (RN-09/RN-17), paused blocked, staff 403", async () => {
  const m = await setupMerchant();

  const staffSub = `p8_inst_staff_${tag()}`;
  const staffAuth = await api("/api/v1/auth/session", {
    method: "POST",
    body: { auth_subject: staffSub, display_name: "Staff Cuotas" },
  });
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
    token: staffAuth.body.token,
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

test("RF-31 & RN-26: worker expires unpaid due purchase to expired and partial due purchase to review", async () => {
  const m = await setupMerchant();

  const prod = await api("/api/v1/products", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    body: { name: `Vencimiento ${m.t}`, price_centavos: 1000 },
  });
  assert.equal(prod.status, 201);

  const pUnpaid = await api("/api/v1/purchases", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    idempotencyKey: `p8-exp1-${tag()}`,
    body: {
      kind: "standard",
      concept: "Compra vence sin pago",
      parts_count: 1,
      items: [{ product_id: prod.body.id, quantity: 1 }],
    },
  });
  assert.equal(pUnpaid.status, 201);

  const pPartial = await api("/api/v1/purchases", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    idempotencyKey: `p8-exp2-${tag()}`,
    body: {
      kind: "standard",
      concept: "Compra vence parcial",
      parts_count: 2,
      items: [{ product_id: prod.body.id, quantity: 1 }],
    },
  });
  assert.equal(pPartial.status, 201);

  await payContributionViaWebhook({
    token: m.token,
    merchantId: m.merchantId,
    contributionId: pPartial.body.contributions[0].id,
    amountPesos: 5.0,
    peyBankAccountId: m.peyBankAccountId,
  });

  // Backdate both purchases so worker expire_due processes them
  await ownerPool.query(
    `UPDATE app.purchase SET expires_at = now() - interval '1 minute' WHERE id = ANY($1::uuid[])`,
    [[pUnpaid.body.id, pPartial.body.id]],
  );

  let unpaidExpired = false;
  let partialReview = false;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && (!unpaidExpired || !partialReview)) {
    const r1 = await api(`/api/v1/purchases/${pUnpaid.body.id}/progress`, {
      token: m.token,
      merchantId: m.merchantId,
    });
    const r2 = await api(`/api/v1/purchases/${pPartial.body.id}/progress`, {
      token: m.token,
      merchantId: m.merchantId,
    });
    if (r1.body?.status === "expired") {
      unpaidExpired = true;
    }
    if (r2.body?.status === "review") {
      partialReview = true;
    }
    if (!unpaidExpired || !partialReview) {
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  assert.equal(unpaidExpired, true, "Worker should expire unpaid due purchase");
  assert.equal(partialReview, true, "Worker should move partially-paid due purchase to review (RN-26)");

  const revCase = await ownerPool.query(
    `SELECT reason::text AS reason, status::text AS status FROM app.review_case WHERE purchase_id = $1`,
    [pPartial.body.id],
  );
  assert.equal(revCase.rows.length, 1);
  assert.equal(revCase.rows[0].reason, "expired_with_paid");
  assert.equal(revCase.rows[0].status, "open");
});
