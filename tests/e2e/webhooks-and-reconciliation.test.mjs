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

async function sendSignedWebhook(payloadObj, overrides = {}) {
  const rawBody = overrides.rawBody ?? JSON.stringify(payloadObj);
  const webhookId = overrides.webhookId ?? `wh_${tag()}_${crypto.randomUUID().slice(0, 6)}`;
  const timestamp = overrides.timestamp ?? Math.floor(Date.now() / 1000);
  const signature =
    overrides.signature ??
    signStandardWebhook({
      secret: overrides.secret ?? WEBHOOK_SECRET,
      webhookId,
      timestamp,
      rawBody,
    });

  const headers = {
    "Content-Type": "application/json",
    "webhook-id": webhookId,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": signature,
  };

  const res = await fetch(`${BASE_URL}/api/webhooks/pey`, {
    method: "POST",
    headers,
    body: rawBody,
  });
  const text = await res.text();
  return {
    status: res.status,
    webhookId,
    body: text ? JSON.parse(text) : null,
  };
}

async function setupMerchant({ priceCentavos = 1000, bankSuffix = tag() } = {}) {
  const t = tag();
  const signIn = await api("/api/v1/auth/session", {
    method: "POST",
    body: { auth_subject: `p7_owner_${t}`, display_name: `Owner ${t}` },
  });
  assert.equal(signIn.status, 200);
  const token = signIn.body.token;

  const merchant = await api("/api/v1/merchants", {
    method: "POST",
    token,
    body: { name: `Comercio P7 ${t}` },
  });
  assert.equal(merchant.status, 201);
  const merchantId = merchant.body.merchant.id;

  const peyBankAccountId = `pey_p7_${bankSuffix}`;
  const ba = await api("/api/v1/bank-accounts", {
    method: "POST",
    token,
    merchantId,
    body: {
      alias: "Cuenta prueba P7",
      provider_account_id: peyBankAccountId,
      clabe_last4: "7777",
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

  const prod = await api("/api/v1/products", {
    method: "POST",
    token,
    merchantId,
    body: { name: `Prod P7 ${t}`, price_centavos: priceCentavos },
  });
  assert.equal(prod.status, 201);

  return {
    t,
    token,
    merchantId,
    bankAccountId: ba.body.id,
    peyBankAccountId,
    productId: prod.body.id,
  };
}

async function createPurchaseWithQrs({ token, merchantId, productId, concept, partsCount }) {
  const purchaseRes = await api("/api/v1/purchases", {
    method: "POST",
    token,
    merchantId,
    idempotencyKey: `p7-pur-${tag()}`,
    body: {
      kind: "standard",
      concept,
      parts_count: partsCount,
      items: [{ product_id: productId, quantity: 1 }],
    },
  });
  assert.equal(purchaseRes.status, 201);

  const requests = [];
  for (const contrib of purchaseRes.body.contributions) {
    const reqRes = await api(`/api/v1/contributions/${contrib.id}/payment-requests`, {
      method: "POST",
      token,
      merchantId,
      body: { channel: "qr", expiration_seconds: 600 },
    });
    assert.equal(reqRes.status, 201);

    const dbRow = await ownerPool.query(
      `SELECT pey_resource_id FROM app.payment_request WHERE id = $1`,
      [reqRes.body.id],
    );
    requests.push({
      ...reqRes.body,
      pey_resource_id: dbRow.rows[0].pey_resource_id,
    });
  }

  return { purchase: purchaseRes.body, requests };
}

before(async () => {
  await ownerPool.query("SELECT 1");
});

after(async () => {
  await ownerPool.end();
});

test("Invalid Standard Webhooks signatures and expired timestamps reject 401 without writing to DB", async () => {
  const badSigId = `wh_badsig_${tag()}`;
  const badSig = await sendSignedWebhook(
    { eventType: "payment.paid", transactionId: `tx_${tag()}`, amount: 10 },
    { webhookId: badSigId, signature: "v1,bm90X2FfdmFsaWRfc2ln" },
  );
  assert.equal(badSig.status, 401);
  assert.equal(badSig.body.code, "INVALID_WEBHOOK_SIGNATURE");

  const tamperedId = `wh_tamp_${tag()}`;
  const origBody = JSON.stringify({ eventType: "payment.paid", transactionId: "tx_t", amount: 10 });
  const validSig = signStandardWebhook({
    secret: WEBHOOK_SECRET,
    webhookId: tamperedId,
    timestamp: Math.floor(Date.now() / 1000),
    rawBody: origBody,
  });
  const tampered = await sendSignedWebhook(null, {
    webhookId: tamperedId,
    rawBody: origBody.replace("10", "1"),
    signature: validSig,
  });
  assert.equal(tampered.status, 401);
  assert.equal(tampered.body.code, "INVALID_WEBHOOK_SIGNATURE");

  const staleId = `wh_stale_${tag()}`;
  const staleTs = Math.floor(Date.now() / 1000) - 600;
  const stale = await sendSignedWebhook(
    { eventType: "payment.paid", transactionId: `tx_${tag()}`, amount: 10 },
    { webhookId: staleId, timestamp: staleTs },
  );
  assert.equal(stale.status, 401);
  assert.equal(stale.body.code, "INVALID_WEBHOOK_SIGNATURE");

  const dbCheck = await ownerPool.query(
    `SELECT COUNT(*)::int AS cnt FROM app.webhook_event WHERE webhook_id = ANY($1::text[])`,
    [[badSigId, tamperedId, staleId]],
  );
  assert.equal(dbCheck.rows[0].cnt, 0);
});

test("CU-07 Happy path, duplicate webhook-id, duplicate transactionId, monotonic PAID, and excess second payment (RN-03/05/06)", async () => {
  const m = await setupMerchant({ priceCentavos: 1000 });
  const { purchase, requests } = await createPurchaseWithQrs({
    token: m.token,
    merchantId: m.merchantId,
    productId: m.productId,
    concept: "Canasta P7",
    partsCount: 2,
  });

  const q1 = requests[0];
  const q2 = requests[1];
  const tx1 = `tx_ok1_${tag()}`;

  // 1st payment -> partial
  const wh1 = await sendSignedWebhook({
    eventType: "payment.paid",
    transactionId: tx1,
    qrId: q1.pey_resource_id,
    amount: 5.0,
    numRef: q1.num_ref,
    bankAccountId: m.peyBankAccountId,
  });
  assert.equal(wh1.status, 200);
  assert.equal(wh1.body.status, "processed");
  assert.equal(wh1.body.classification, "applied");
  assert.equal(wh1.body.purchase_status, "partial");

  // Exact replay of webhook-id -> duplicate, no double count
  const replay = await sendSignedWebhook(
    {
      eventType: "payment.paid",
      transactionId: tx1,
      qrId: q1.pey_resource_id,
      amount: 5.0,
      numRef: q1.num_ref,
      bankAccountId: m.peyBankAccountId,
    },
    { webhookId: wh1.webhookId },
  );
  assert.equal(replay.status, 200);
  assert.equal(replay.body.status, "duplicate");

  // New webhook-id with same transactionId -> duplicate, no double count
  const dupTx = await sendSignedWebhook({
    eventType: "payment.paid",
    transactionId: tx1,
    qrId: q1.pey_resource_id,
    amount: 5.0,
    numRef: q1.num_ref,
    bankAccountId: m.peyBankAccountId,
  });
  assert.equal(dupTx.status, 200);
  assert.equal(dupTx.body.status, "duplicate");

  // 2nd contribution payment -> paid
  const wh2 = await sendSignedWebhook({
    eventType: "payment.paid",
    transactionId: `tx_ok2_${tag()}`,
    qrId: q2.pey_resource_id,
    amount: 5.0,
    numRef: q2.num_ref,
    bankAccountId: m.peyBankAccountId,
  });
  assert.equal(wh2.status, 200);
  assert.equal(wh2.body.classification, "applied");
  assert.equal(wh2.body.purchase_status, "paid");

  const progress = await api(`/api/v1/purchases/${purchase.id}/progress`, {
    token: m.token,
    merchantId: m.merchantId,
  });
  assert.equal(progress.status, 200);
  assert.equal(progress.body.status, "paid");
  assert.equal(progress.body.confirmed_centavos, 1000);
  assert.equal(progress.body.remaining_centavos, 0);

  // Second real payment on q2 -> excess + review_case opened, purchase stays paid (RN-03/05)
  const excessWh = await sendSignedWebhook({
    eventType: "payment.paid",
    transactionId: `tx_excess_${tag()}`,
    qrId: q2.pey_resource_id,
    amount: 5.0,
    numRef: q2.num_ref,
    bankAccountId: m.peyBankAccountId,
  });
  assert.equal(excessWh.status, 200);
  assert.equal(excessWh.body.status, "processed");
  assert.equal(excessWh.body.classification, "excess");
  assert.equal(excessWh.body.purchase_status, "paid");

  const rev = await ownerPool.query(
    `SELECT reason::text AS reason, status::text AS status FROM app.review_case WHERE purchase_id = $1`,
    [purchase.id],
  );
  assert.equal(rev.rows.length, 1);
  assert.equal(rev.rows[0].reason, "excess_payment");
  assert.equal(rev.rows[0].status, "open");
});

test("Altered amount (verified by Pey) triggers discrepancy review and never marks purchase paid", async () => {
  const m = await setupMerchant({ priceCentavos: 1000 });
  const { purchase, requests } = await createPurchaseWithQrs({
    token: m.token,
    merchantId: m.merchantId,
    productId: m.productId,
    concept: "Monto alterado",
    partsCount: 1,
  });
  const q1 = requests[0];

  // Even if webhook payload claimed 10.00, verified Pey response says 800 centavos (SIM_AMOUNT_800)
  const wh = await sendSignedWebhook({
    eventType: "payment.paid",
    transactionId: `tx_SIM_AMOUNT_800_${tag()}`,
    qrId: q1.pey_resource_id,
    amount: 10.0,
    numRef: q1.num_ref,
    bankAccountId: m.peyBankAccountId,
  });
  assert.equal(wh.status, 200);
  assert.equal(wh.body.status, "processed");
  assert.equal(wh.body.classification, "discrepancy");
  assert.equal(wh.body.purchase_status, "open");

  const check = await api(`/api/v1/purchases/${purchase.id}/progress`, {
    token: m.token,
    merchantId: m.merchantId,
  });
  assert.equal(check.body.status, "open");
  assert.equal(check.body.confirmed_centavos, 0);

  const rev = await ownerPool.query(
    `SELECT reason::text AS reason, detail FROM app.review_case WHERE purchase_id = $1`,
    [purchase.id],
  );
  assert.equal(rev.rows.length, 1);
  assert.equal(rev.rows[0].reason, "discrepancy");
  assert.match(rev.rows[0].detail, /amount_mismatch/);
});

test("RN-23: late exact payment on expired QR is accepted; payment on cancelled purchase goes to Review", async () => {
  const m = await setupMerchant({ priceCentavos: 1000 });
  const pLate = await createPurchaseWithQrs({
    token: m.token,
    merchantId: m.merchantId,
    productId: m.productId,
    concept: "Tardio exacto",
    partsCount: 1,
  });
  const qLate = pLate.requests[0];

  await ownerPool.query(
    `UPDATE app.payment_request SET status = 'expired', expires_at = now() - interval '1 minute' WHERE id = $1`,
    [qLate.id],
  );

  const lateRes = await sendSignedWebhook({
    eventType: "payment.paid",
    transactionId: `tx_late_${tag()}`,
    qrId: qLate.pey_resource_id,
    amount: 10.0,
    numRef: qLate.num_ref,
    bankAccountId: m.peyBankAccountId,
  });
  assert.equal(lateRes.status, 200);
  assert.equal(lateRes.body.classification, "applied");
  assert.equal(lateRes.body.purchase_status, "paid");

  // Cancelled purchase receives payment -> orphan + late_payment_closed, stays cancelled
  const pCancel = await createPurchaseWithQrs({
    token: m.token,
    merchantId: m.merchantId,
    productId: m.productId,
    concept: "Cancelada antes",
    partsCount: 1,
  });
  const qCancel = pCancel.requests[0];
  const cancelRes = await api(`/api/v1/purchases/${pCancel.purchase.id}/cancel`, {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    body: { reason: "Cliente canceló" },
  });
  assert.equal(cancelRes.status, 200);
  assert.equal(cancelRes.body.status, "cancelled");

  const closedWh = await sendSignedWebhook({
    eventType: "payment.paid",
    transactionId: `tx_closed_${tag()}`,
    qrId: qCancel.pey_resource_id,
    amount: 10.0,
    numRef: qCancel.num_ref,
    bankAccountId: m.peyBankAccountId,
  });
  assert.equal(closedWh.status, 200);
  assert.equal(closedWh.body.classification, "orphan");
  assert.equal(closedWh.body.purchase_status, "cancelled");
});

test("Concurrency: parallel webhooks on same charge apply exactly once without race errors", async () => {
  const m = await setupMerchant({ priceCentavos: 1000 });
  const { purchase, requests } = await createPurchaseWithQrs({
    token: m.token,
    merchantId: m.merchantId,
    productId: m.productId,
    concept: "Concurrencia",
    partsCount: 1,
  });
  const q1 = requests[0];

  const parallel = await Promise.all(
    Array.from({ length: 5 }, (_, idx) =>
      sendSignedWebhook({
        eventType: "payment.paid",
        transactionId: `tx_conc_${idx}_${tag()}`,
        qrId: q1.pey_resource_id,
        amount: 10.0,
        numRef: q1.num_ref,
        bankAccountId: m.peyBankAccountId,
      }),
    ),
  );

  for (const res of parallel) {
    assert.equal(res.status, 200);
  }
  const classifications = parallel.map((r) => r.body.classification);
  assert.equal(classifications.filter((c) => c === "applied").length, 1);
  assert.equal(classifications.filter((c) => c === "excess").length, 4);

  const txCounts = await ownerPool.query(
    `SELECT classification::text AS classification, COUNT(*)::int AS cnt
     FROM app.payment_tx
     WHERE purchase_id = $1
     GROUP BY classification`,
    [purchase.id],
  );
  const byClass = Object.fromEntries(txCounts.rows.map((r) => [r.classification, r.cnt]));
  assert.equal(byClass.applied, 1);
  assert.equal(byClass.excess, 4);
});

test("Deferred webhook (202 received) and unmatched webhook are reprocessed by running worker", async () => {
  const m = await setupMerchant({ priceCentavos: 1000 });
  const { purchase, requests } = await createPurchaseWithQrs({
    token: m.token,
    merchantId: m.merchantId,
    productId: m.productId,
    concept: "Reproceso",
    partsCount: 1,
  });
  const q1 = requests[0];

  // Trigger simulated Pey timeout on webhook verification -> 202 received
  const deferred = await sendSignedWebhook({
    eventType: "payment.paid",
    transactionId: `tx_SIM_RETRY_OK_${tag()}`,
    qrId: q1.pey_resource_id,
    amount: 10.0,
    numRef: q1.num_ref,
    bankAccountId: m.peyBankAccountId,
  });
  assert.equal(deferred.status, 202);
  assert.equal(deferred.body.status, "received");

  // Also test unmatched bank account that gets registered afterwards
  const lateBankId = `pey_unmatched_${tag()}`;
  const unmatchedTx = `tx_unmatched_${tag()}`;
  const unmatched = await sendSignedWebhook({
    eventType: "payment.paid",
    transactionId: unmatchedTx,
    qrId: `qr_unknown_${tag()}`,
    amount: 10.0,
    numRef: "9876543",
    bankAccountId: lateBankId,
  });
  assert.equal(unmatched.status, 200);
  assert.equal(unmatched.body.status, "unmatched");

  // Register and activate that bank account on merchant m
  const baLate = await api("/api/v1/bank-accounts", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    body: {
      alias: "Cuenta tardia",
      provider_account_id: lateBankId,
      clabe_last4: "8888",
      is_test_account: true,
    },
  });
  assert.equal(baLate.status, 201);

  // Wait up to 20s for Docker worker loop (poll interval 5s) to reprocess both webhooks
  let deferredDone = false;
  let unmatchedDone = false;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && (!deferredDone || !unmatchedDone)) {
    const pRes = await api(`/api/v1/purchases/${purchase.id}`, {
      token: m.token,
      merchantId: m.merchantId,
    });
    if (pRes.body?.status === "paid") {
      deferredDone = true;
    }

    const uRow = await ownerPool.query(
      `SELECT we.status::text AS we_status, pt.classification::text AS tx_class
       FROM app.webhook_event we
       LEFT JOIN app.payment_tx pt ON pt.webhook_event_id = we.id
       WHERE we.webhook_id = $1`,
      [unmatched.webhookId],
    );
    if (uRow.rows[0]?.we_status === "processed" && uRow.rows[0]?.tx_class === "orphan") {
      unmatchedDone = true;
    }

    if (!deferredDone || !unmatchedDone) {
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  assert.equal(deferredDone, true, "Worker should reprocess 202 received webhook to paid");
  assert.equal(unmatchedDone, true, "Worker should reprocess unmatched webhook to orphan review");
});

test("CU-17 reconciliation resolves creation_unknown (requested / cancelled / paid), enforces roles, and worker auto-reconciles aged items", async () => {
  const m = await setupMerchant({ priceCentavos: 1000 });

  // Staff member setup to verify 403 on reconcile
  const staffSub = `p7_staff_${tag()}`;
  const staffSession = await api("/api/v1/auth/session", {
    method: "POST",
    body: { auth_subject: staffSub, display_name: "Staff P7" },
  });
  const addStaff = await api("/api/v1/members", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    body: { auth_subject: staffSub, role: "staff" },
  });
  assert.equal(addStaff.status, 201);

  const createUnknownReq = async (concept) => {
    const p = await api("/api/v1/purchases", {
      method: "POST",
      token: m.token,
      merchantId: m.merchantId,
      idempotencyKey: `p7-unk-${tag()}`,
      body: {
        kind: "standard",
        concept,
        parts_count: 1,
        items: [{ product_id: m.productId, quantity: 1 }],
      },
    });
    assert.equal(p.status, 201);
    const cId = p.body.contributions[0].id;
    const reqRes = await api(`/api/v1/contributions/${cId}/payment-requests`, {
      method: "POST",
      token: m.token,
      merchantId: m.merchantId,
      body: { channel: "qr", expiration_seconds: 600 },
    });
    assert.equal(reqRes.status, 503);
    const prRow = await ownerPool.query(
      `SELECT id FROM app.payment_request WHERE contribution_id = $1`,
      [cId],
    );
    return { purchaseId: p.body.id, contributionId: cId, requestId: prRow.rows[0].id };
  };

  // 1) found_requested + staff 403
  const recFound = await createUnknownReq("SIM_TIMEOUT SIM_RECONCILE_FOUND");
  const listUnknown = await api("/api/v1/payment-requests/unknown", {
    token: m.token,
    merchantId: m.merchantId,
  });
  assert.equal(listUnknown.status, 200);
  assert.ok(listUnknown.body.items.some((r) => r.id === recFound.requestId));

  const staffAttempt = await api(`/api/v1/payment-requests/${recFound.requestId}/reconcile`, {
    method: "POST",
    token: staffSession.body.token,
    merchantId: m.merchantId,
  });
  assert.equal(staffAttempt.status, 403);

  const okFound = await api(`/api/v1/payment-requests/${recFound.requestId}/reconcile`, {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
  });
  assert.equal(okFound.status, 200);
  assert.equal(okFound.body.outcome, "requested");
  assert.equal(okFound.body.payment_request.status, "requested");
  assert.ok(okFound.body.payment_request.qr_string);

  // 2) not_found -> cancelled, same contribution can issue fresh request
  const recNotFound = await createUnknownReq("SIM_TIMEOUT SIM_RECONCILE_NOT_FOUND");
  const okCancelled = await api(`/api/v1/payment-requests/${recNotFound.requestId}/reconcile`, {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
  });
  assert.equal(okCancelled.status, 200);
  assert.equal(okCancelled.body.outcome, "cancelled");
  assert.equal(okCancelled.body.payment_request.status, "cancelled");

  // 3) found_paid -> manual reconcile marks paid
  const recPaid = await createUnknownReq("SIM_TIMEOUT SIM_RECONCILE_PAID");
  const okPaid = await api(`/api/v1/payment-requests/${recPaid.requestId}/reconcile`, {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
  });
  assert.equal(okPaid.status, 200);
  assert.equal(okPaid.body.outcome, "paid");
  assert.equal(okPaid.body.classification, "applied");
  assert.equal(okPaid.body.payment_request.status, "paid");

  const purchaseAfterPaid = await api(`/api/v1/purchases/${recPaid.purchaseId}`, {
    token: m.token,
    merchantId: m.merchantId,
  });
  assert.equal(purchaseAfterPaid.body.status, "paid");

  // 4) Aged creation_unknown (>30s) auto-reconciled by Docker worker loop
  const workerRec = await createUnknownReq("SIM_TIMEOUT SIM_RECONCILE_PAID");
  await ownerPool.query(
    `UPDATE app.payment_request SET created_at = now() - interval '60 seconds' WHERE id = $1`,
    [workerRec.requestId],
  );
  let autoPaid = false;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && !autoPaid) {
    const pCheck = await api(`/api/v1/purchases/${workerRec.purchaseId}`, {
      token: m.token,
      merchantId: m.merchantId,
    });
    if (pCheck.body?.status === "paid") {
      autoPaid = true;
    } else {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  assert.equal(autoPaid, true, "Worker should auto-reconcile aged creation_unknown requests");
});
