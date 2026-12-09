import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { Pool } from "pg";

const require = createRequire(import.meta.url);
const { signStandardWebhook } = require("../../dist/lib/webhooks/standard-webhooks.js");
const { processOutboxBatch } = require("../../dist/worker/outbox.js");

const BASE_URL = process.env.APP_BASE_URL ?? "http://127.0.0.1:3000";
const WEBHOOK_SECRET = process.env.PEY_WEBHOOK_SECRET;
const ownerUrl = process.env.DATABASE_URL_OWNER;
const systemUrl = process.env.DATABASE_URL_SYSTEM;
assert.ok(ownerUrl, "DATABASE_URL_OWNER is required");
assert.ok(systemUrl, "DATABASE_URL_SYSTEM is required");
assert.ok(WEBHOOK_SECRET, "PEY_WEBHOOK_SECRET is required");

const ownerPool = new Pool({ connectionString: ownerUrl, max: 6 });
const systemPool = new Pool({ connectionString: systemUrl, max: 6 });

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

async function sendSignedWebhook(payloadObj) {
  const rawBody = JSON.stringify(payloadObj);
  const webhookId = `wh_p9_${tag()}_${crypto.randomUUID().slice(0, 6)}`;
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = signStandardWebhook({
    secret: WEBHOOK_SECRET,
    webhookId,
    timestamp,
    rawBody,
  });

  const res = await fetch(`${BASE_URL}/api/webhooks/pey`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "webhook-id": webhookId,
      "webhook-timestamp": String(timestamp),
      "webhook-signature": signature,
    },
    body: rawBody,
  });
  const text = await res.text();
  return { status: res.status, webhookId, body: text ? JSON.parse(text) : null };
}

async function setupMerchant({ withStaff = false } = {}) {
  const t = tag();
  const signIn = await api("/api/v1/auth/session", {
    method: "POST",
    body: { auth_subject: `p9_owner_${t}`, display_name: `Owner ${t}` },
  });
  assert.equal(signIn.status, 200);
  const token = signIn.body.token;

  const merchant = await api("/api/v1/merchants", {
    method: "POST",
    token,
    body: { name: `Comercio P9 ${t}` },
  });
  assert.equal(merchant.status, 201);
  const merchantId = merchant.body.merchant.id;

  const peyBankAccountId = `pey_p9_${t}`;
  const ba = await api("/api/v1/bank-accounts", {
    method: "POST",
    token,
    merchantId,
    body: {
      alias: "Cuenta P9",
      provider_account_id: peyBankAccountId,
      clabe_last4: "9999",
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

  let staffToken = null;
  if (withStaff) {
    const staffSub = `p9_staff_${t}`;
    const staffAuth = await api("/api/v1/auth/session", {
      method: "POST",
      body: { auth_subject: staffSub, display_name: `Staff ${t}` },
    });
    assert.equal(staffAuth.status, 200);
    staffToken = staffAuth.body.token;

    const addMember = await api("/api/v1/members", {
      method: "POST",
      token,
      merchantId,
      body: { auth_subject: staffSub, role: "staff" },
    });
    assert.equal(addMember.status, 201);
  }

  return { t, token, merchantId, peyBankAccountId, staffToken };
}

before(async () => {
  await ownerPool.query("SELECT 1");
  await systemPool.query("SELECT 1");
});

after(async () => {
  await ownerPool.end();
  await systemPool.end();
});

test("CU-12 Review excess payment: list, get, resolve_review (admin/owner only, RN-18 offline), audit trail & chain verify", async () => {
  const mA = await setupMerchant({ withStaff: true });
  const mB = await setupMerchant();

  const prod = await api("/api/v1/products", {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    body: { name: `Canasta P9 ${mA.t}`, price_centavos: 1000 },
  });
  assert.equal(prod.status, 201);

  const pur = await api("/api/v1/purchases", {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    idempotencyKey: `p9-rev-${tag()}`,
    body: {
      kind: "standard",
      concept: "Excedente CU-12",
      parts_count: 1,
      items: [{ product_id: prod.body.id, quantity: 1 }],
    },
  });
  assert.equal(pur.status, 201);
  const c1 = pur.body.contributions[0].id;

  const qr = await api(`/api/v1/contributions/${c1}/payment-requests`, {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    body: { channel: "qr", expiration_seconds: 600 },
  });
  assert.equal(qr.status, 201);

  const prRow = await ownerPool.query(
    `SELECT pey_resource_id FROM app.payment_request WHERE id = $1`,
    [qr.body.id],
  );
  const peyResourceId = prRow.rows[0].pey_resource_id;

  // 1st payment -> paid
  const wh1 = await sendSignedWebhook({
    eventType: "payment.paid",
    transactionId: `tx_p9_ok_${tag()}`,
    qrId: peyResourceId,
    amount: 10.0,
    numRef: qr.body.num_ref,
    bankAccountId: mA.peyBankAccountId,
  });
  assert.equal(wh1.status, 200);
  assert.equal(wh1.body.classification, "applied");

  // 2nd real payment -> excess review case
  const wh2 = await sendSignedWebhook({
    eventType: "payment.paid",
    transactionId: `tx_p9_excess_${tag()}`,
    qrId: peyResourceId,
    amount: 10.0,
    numRef: qr.body.num_ref,
    bankAccountId: mA.peyBankAccountId,
  });
  assert.equal(wh2.status, 200);
  assert.equal(wh2.body.classification, "excess");

  // List open excess reviews
  const listRes = await api("/api/v1/reviews?status=open&reason=excess_payment", {
    token: mA.token,
    merchantId: mA.merchantId,
  });
  assert.equal(listRes.status, 200);
  const targetCase = listRes.body.items.find((r) => r.purchase_id === pur.body.id);
  assert.ok(targetCase);
  assert.equal(targetCase.status, "open");
  assert.equal(targetCase.reason, "excess_payment");

  // Staff can view but CANNOT resolve -> 403
  const staffGet = await api(`/api/v1/reviews/${targetCase.id}`, {
    token: mA.staffToken,
    merchantId: mA.merchantId,
  });
  assert.equal(staffGet.status, 200);

  const staffResolve = await api(`/api/v1/reviews/${targetCase.id}/resolve`, {
    method: "POST",
    token: mA.staffToken,
    merchantId: mA.merchantId,
    body: { resolution: "refund_offline", note: "Staff intento" },
  });
  assert.equal(staffResolve.status, 403);

  // Cross-tenant -> 404
  const crossGet = await api(`/api/v1/reviews/${targetCase.id}`, {
    token: mB.token,
    merchantId: mB.merchantId,
  });
  assert.equal(crossGet.status, 404);

  // Owner resolves with refund_offline -> 200, audit trail intact
  const resolved = await api(`/api/v1/reviews/${targetCase.id}/resolve`, {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    body: {
      resolution: "refund_offline",
      note: "Comercio realizo devolucion manual SPEI folio 4412",
    },
  });
  assert.equal(resolved.status, 200);
  assert.equal(resolved.body.status, "resolved");
  assert.equal(resolved.body.resolution, "refund_offline");
  assert.ok(resolved.body.resolved_by_member_id);
  assert.ok(resolved.body.resolved_at);

  // Double resolve -> 409 REVIEW_ALREADY_RESOLVED
  const repeatResolve = await api(`/api/v1/reviews/${targetCase.id}/resolve`, {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    body: { resolution: "ignored", note: "Segundo intento" },
  });
  assert.equal(repeatResolve.status, 409);
  assert.equal(repeatResolve.body.code, "REVIEW_ALREADY_RESOLVED");

  // Verify audit event + chain integrity
  const auditEvents = await api("/api/v1/audit/events?action=review_case.resolved", {
    token: mA.token,
    merchantId: mA.merchantId,
  });
  assert.equal(auditEvents.status, 200);
  assert.ok(auditEvents.body.items.some((e) => e.entity_id === targetCase.id));

  const verify = await api("/api/v1/audit/verify", {
    token: mA.token,
    merchantId: mA.merchantId,
  });
  assert.equal(verify.status, 200);
  assert.equal(verify.body.valid, true);
  assert.equal(verify.body.broken_seq, null);
  assert.ok(verify.body.total_events >= 1);
});

test("Outbox guarantees SKIP LOCKED disjoint claims, live worker delivery, and dead after 8 retries", async () => {
  const m = await setupMerchant();

  // 1) Concurrent SKIP LOCKED proof: 4 pending rows claimed by two parallel workers -> 0 overlap
  const insertedIds = [];
  for (let i = 0; i < 4; i += 1) {
    const ins = await ownerPool.query(
      `INSERT INTO app.outbox (merchant_id, event_key, topic, payload, next_attempt_at)
       VALUES ($1, $2, 'test.retry', '{"seq":1}'::jsonb, '1970-01-01T00:00:00Z'::timestamptz)
       RETURNING id`,
      [m.merchantId, `test.concurrent:${tag()}:${i}`],
    );
    insertedIds.push(ins.rows[0].id);
  }

  const [c1, c2] = await Promise.all([
    systemPool.query("SELECT id FROM app.claim_outbox_for_worker('w-conc-1', 2, ARRAY[]::text[])"),
    systemPool.query("SELECT id FROM app.claim_outbox_for_worker('w-conc-2', 2, ARRAY[]::text[])"),
  ]);
  const ids1 = c1.rows.map((r) => r.id);
  const ids2 = c2.rows.map((r) => r.id);
  const union = new Set([...ids1, ...ids2]);
  assert.equal(ids1.length + ids2.length, union.size, "Concurrent claims must never overlap");
  for (const id of union) {
    await systemPool.query("SELECT * FROM app.finish_outbox($1::uuid, true, NULL)", [id]);
  }
  // Finish any remaining test rows inserted in case previous dead rows existed
  for (const id of insertedIds) {
    if (!union.has(id)) {
      await systemPool.query("SELECT * FROM app.finish_outbox($1::uuid, true, NULL)", [id]);
    }
  }

  // 2) Live Docker worker dispatches real purchase.paid outbox row -> status = done
  const prod = await api("/api/v1/products", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    body: { name: `Outbox Live ${m.t}`, price_centavos: 1000 },
  });
  const pur = await api("/api/v1/purchases", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    idempotencyKey: `p9-ob-${tag()}`,
    body: {
      kind: "standard",
      concept: "Outbox Live",
      parts_count: 1,
      items: [{ product_id: prod.body.id, quantity: 1 }],
    },
  });
  const contribId = pur.body.contributions[0].id;
  const qr = await api(`/api/v1/contributions/${contribId}/payment-requests`, {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    body: { channel: "qr", expiration_seconds: 600 },
  });
  const prRow = await ownerPool.query(
    `SELECT pey_resource_id FROM app.payment_request WHERE id = $1`,
    [qr.body.id],
  );
  const wh = await sendSignedWebhook({
    eventType: "payment.paid",
    transactionId: `tx_p9_ob_${tag()}`,
    qrId: prRow.rows[0].pey_resource_id,
    amount: 10.0,
    numRef: qr.body.num_ref,
    bankAccountId: m.peyBankAccountId,
  });
  assert.equal(wh.status, 200);

  let outboxDone = false;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && !outboxDone) {
    const ob = await ownerPool.query(
      `SELECT status::text AS status, processed_at
       FROM app.outbox
       WHERE merchant_id = $1 AND topic = 'purchase.paid' AND payload->>'purchase_id' = $2`,
      [m.merchantId, pur.body.id],
    );
    if (ob.rows[0]?.status === "done" && ob.rows[0]?.processed_at) {
      outboxDone = true;
    } else {
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  assert.equal(outboxDone, true, "Live worker should dispatch outbox item to status done");

  // 3) Dead after 8 retries with exponential backoff
  const deadIns = await ownerPool.query(
    `INSERT INTO app.outbox (merchant_id, event_key, topic, payload)
     VALUES ($1, $2, 'test.retry', '{}'::jsonb) RETURNING id`,
    [m.merchantId, `test.dead8:${tag()}`],
  );
  const deadId = deadIns.rows[0].id;

  for (let i = 1; i <= 8; i += 1) {
    await ownerPool.query(
      `UPDATE app.outbox SET next_attempt_at = '1970-01-01T00:00:00Z'::timestamptz WHERE id = $1`,
      [deadId],
    );
    const res = await processOutboxBatch(systemPool, `p9-dead-${i}`, {
      excludeTopics: [],
      dispatcher: async (item) => {
        if (item.id === deadId) {
          throw new Error("boom");
        }
      },
    });
    if (i < 8) {
      assert.equal(res.dead, 0);
    } else {
      assert.equal(res.dead, 1);
    }
  }

  const deadCheck = await ownerPool.query(
    `SELECT status::text AS status, attempts FROM app.outbox WHERE id = $1`,
    [deadId],
  );
  assert.equal(deadCheck.rows[0].status, "dead");
  assert.equal(deadCheck.rows[0].attempts, 8);
});

test("CU-24 Operational health reports unknown/unmatched/reviews/dead/audit, staff blocked 403, and worker purges old webhook payloads", async () => {
  const m = await setupMerchant({ withStaff: true });

  // Staff blocked on operational health & audit verify -> 403
  const staffHealth = await api("/api/v1/health/operations", {
    token: m.staffToken,
    merchantId: m.merchantId,
  });
  assert.equal(staffHealth.status, 403);

  const staffVerify = await api("/api/v1/audit/verify", {
    token: m.staffToken,
    merchantId: m.merchantId,
  });
  assert.equal(staffVerify.status, 403);

  // Create creation_unknown request (SIM_TIMEOUT)
  const prod = await api("/api/v1/products", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    body: { name: `Salud ${m.t}`, price_centavos: 1000 },
  });
  const pur = await api("/api/v1/purchases", {
    method: "POST",
    token: m.token,
    merchantId: m.merchantId,
    idempotencyKey: `p9-hlth-${tag()}`,
    body: {
      kind: "standard",
      concept: "Salud SIM_TIMEOUT",
      parts_count: 1,
      items: [{ product_id: prod.body.id, quantity: 1 }],
    },
  });
  const unkRes = await api(
    `/api/v1/contributions/${pur.body.contributions[0].id}/payment-requests`,
    {
      method: "POST",
      token: m.token,
      merchantId: m.merchantId,
      body: { channel: "qr", expiration_seconds: 600 },
    },
  );
  assert.equal(unkRes.status, 503);

  // Create an open review case & a dead outbox item + unmatched webhook
  await ownerPool.query(
    `INSERT INTO app.review_case (merchant_id, purchase_id, reason, status, detail)
     VALUES ($1, $2, 'orphan_payment', 'open', 'Health test review')`,
    [m.merchantId, pur.body.id],
  );
  await ownerPool.query(
    `INSERT INTO app.outbox (merchant_id, event_key, topic, payload, status, attempts)
     VALUES ($1, $2, 'purchase.paid', '{}'::jsonb, 'dead', 8)`,
    [m.merchantId, `health.dead:${tag()}`],
  );
  const unmWh = await sendSignedWebhook({
    eventType: "payment.paid",
    transactionId: `tx_p9_unm_${tag()}`,
    qrId: `qr_none_${tag()}`,
    amount: 10.0,
    numRef: "1234567",
    bankAccountId: `ba_missing_${tag()}`,
  });
  assert.equal(unmWh.status, 200);
  assert.equal(unmWh.body.status, "unmatched");

  const health = await api("/api/v1/health/operations", {
    token: m.token,
    merchantId: m.merchantId,
  });
  assert.equal(health.status, 200);
  assert.equal(health.body.merchant_id, m.merchantId);
  assert.ok(health.body.open_review_cases >= 1);
  assert.ok(health.body.unknown_payment_requests >= 1);
  assert.ok(health.body.outbox.dead >= 1);
  assert.ok(health.body.webhooks.unmatched >= 1);
  assert.equal(health.body.audit_chain.valid, true);

  // Verify worker never created a second payment_request for creation_unknown
  const prCount = await ownerPool.query(
    `SELECT COUNT(*)::int AS cnt FROM app.payment_request WHERE contribution_id = $1`,
    [pur.body.contributions[0].id],
  );
  assert.equal(prCount.rows[0].cnt, 1);

  // Old webhook raw_payload is purged automatically by running worker
  const oldWhId = `wh_p9_purge_${tag()}`;
  await ownerPool.query(
    `INSERT INTO app.webhook_event (merchant_id, webhook_id, event_type, status, raw_payload, received_at)
     VALUES ($1, $2, 'payment.paid', 'processed', '{"sensitive":"redact"}'::jsonb, now() - interval '35 days')`,
    [m.merchantId, oldWhId],
  );

  let purged = false;
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline && !purged) {
    const pRow = await ownerPool.query(
      `SELECT raw_payload, payload_purged_at FROM app.webhook_event WHERE webhook_id = $1`,
      [oldWhId],
    );
    if (pRow.rows[0]?.raw_payload === null && pRow.rows[0]?.payload_purged_at) {
      purged = true;
    } else {
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  assert.equal(purged, true, "Live worker should purge raw_payload older than retention window");
});
