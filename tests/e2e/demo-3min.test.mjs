import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { Pool } from "pg";

const { AbortController, TextDecoder } = globalThis;

const require = createRequire(import.meta.url);
const { signStandardWebhook } = require("../../dist/lib/webhooks/standard-webhooks.js");

const BASE_URL = process.env.APP_BASE_URL ?? "http://127.0.0.1:3000";
const WEBHOOK_SECRET = process.env.PEY_WEBHOOK_SECRET;
const ownerUrl = process.env.DATABASE_URL_OWNER;
assert.ok(ownerUrl, "DATABASE_URL_OWNER is required");
assert.ok(WEBHOOK_SECRET, "PEY_WEBHOOK_SECRET is required");
assert.notEqual(
  process.env.PEY_CLIENT,
  "real",
  "Demo E2E suite must never run against real Pey API (PEY_CLIENT=fake required)",
);

const ownerPool = new Pool({ connectionString: ownerUrl, max: 4 });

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
  const contentType = res.headers.get("content-type") ?? "";
  return {
    status: res.status,
    headers: res.headers,
    text,
    body: text && contentType.includes("json") ? JSON.parse(text) : null,
  };
}

async function sendSignedWebhook(payloadObj) {
  const rawBody = JSON.stringify(payloadObj);
  const webhookId = `wh_demo_${tag()}_${crypto.randomUUID().slice(0, 6)}`;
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
  return { status: res.status, webhookId, timestamp, rawBody, signature, body: text ? JSON.parse(text) : null };
}

async function replaySignedWebhook({ webhookId, timestamp, rawBody, signature }) {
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
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function openSseClient(path, { token, merchantId }) {
  const controller = new AbortController();
  const res = await fetch(`${BASE_URL}${path}`, {
    method: "GET",
    headers: {
      Accept: "text/event-stream",
      Authorization: `Bearer ${token}`,
      "X-Merchant-Id": merchantId,
    },
    signal: controller.signal,
  });
  assert.equal(res.status, 200);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const events = [];
  const waiters = [];
  let buffer = "";
  let closed = false;
  let cursor = 0;

  const pump = (async () => {
    try {
      while (!closed) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        let sep = buffer.indexOf("\n\n");
        while (sep !== -1) {
          const block = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          sep = buffer.indexOf("\n\n");

          let id = null;
          let event = null;
          const dataLines = [];
          for (const line of block.split("\n")) {
            if (!line || line.startsWith(":") || line.startsWith("retry:")) {
              continue;
            }
            if (line.startsWith("id: ")) {
              id = line.slice(4);
            } else if (line.startsWith("event: ")) {
              event = line.slice(7);
            } else if (line.startsWith("data: ")) {
              dataLines.push(line.slice(6));
            }
          }
          if (event && dataLines.length > 0) {
            events.push({ id, event, data: JSON.parse(dataLines.join("\n")) });
            while (waiters.length > 0 && events.length > 0) {
              waiters.shift().resolve();
            }
          }
        }
      }
    } catch {
      // Expected on close.
    } finally {
      closed = true;
      for (const w of waiters) {
        w.reject(new Error("SSE closed"));
      }
      waiters.length = 0;
    }
  })();

  async function nextEvent(timeoutMs = 5000) {
    if (cursor < events.length) {
      return events[cursor++];
    }
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("SSE timeout")), timeoutMs);
      waiters.push({
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
    });
    return events[cursor++];
  }

  async function waitForEvent(predicate, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const evt = await nextEvent(Math.max(100, deadline - Date.now()));
      if (predicate(evt)) {
        return evt;
      }
      if (Date.now() >= deadline) {
        throw new Error("Timed out waiting for SSE event");
      }
    }
  }

  return {
    nextEvent,
    waitForEvent,
    close: async () => {
      closed = true;
      controller.abort();
      await reader.cancel().catch(() => {});
      await pump.catch(() => {});
    },
  };
}

function assertNoSecretsInText(text, label) {
  assert.equal(text.includes(WEBHOOK_SECRET), false, `${label} must not leak PEY_WEBHOOK_SECRET`);
  assert.doesNotMatch(text, /whsec_[A-Za-z0-9+/=]{8,}/, `${label} must not leak whsec_ secret`);
  assert.doesNotMatch(text, /Bearer\s+[A-Za-z0-9._-]+/, `${label} must not leak Bearer token`);
  if (process.env.AUTH_SECRET) {
    assert.equal(text.includes(process.env.AUTH_SECRET), false, `${label} must not leak AUTH_SECRET`);
  }
  if (process.env.PEY_API_KEY && !process.env.PEY_API_KEY.startsWith("replace-with-")) {
    assert.equal(text.includes(process.env.PEY_API_KEY), false, `${label} must not leak PEY_API_KEY`);
  }
}

async function getPilotContext() {
  const session = await api("/api/v1/auth/session", {
    method: "POST",
    body: {
      auth_subject: "pilot:owner",
      email: "owner@piloto.notzara.local",
      display_name: "Propietario Piloto",
    },
  });
  assert.equal(session.status, 200);
  const token = session.body.token;

  const pilot = session.body.merchants.find((m) => m.name === "Fonda Notzara Piloto");
  assert.ok(pilot, "Seeded pilot merchant Fonda Notzara Piloto must exist");
  assert.equal(pilot.status, "active");
  const merchantId = pilot.merchant_id;

  const bankAccounts = await api("/api/v1/bank-accounts", { token, merchantId });
  assert.equal(bankAccounts.status, 200);
  const testAccount = bankAccounts.body.items.find(
    (a) => a.status === "active" && a.is_test_account === true,
  );
  assert.ok(testAccount, "Pilot merchant must have an active test bank account");

  const products = await api("/api/v1/products?limit=50", { token, merchantId });
  assert.equal(products.status, 200);
  const standardProduct = products.body.items.find((p) => p.name === "Comida corrida piloto");
  const scaledProduct = products.body.items.find((p) => p.price_centavos === 1);
  assert.ok(standardProduct, "Pilot product Comida corrida piloto (4000 centavos) must exist");
  assert.ok(scaledProduct, "Pilot scaled product ($0.01 = 1 centavo) must exist");

  const plans = await api("/api/v1/plans?limit=50", { token, merchantId });
  assert.equal(plans.status, 200);
  const pilotPlan = plans.body.items.find((p) => p.name === "Mensualidad taller piloto");
  assert.ok(pilotPlan, "Pilot plan Mensualidad taller piloto must exist");

  return {
    token,
    merchantId,
    peyBankAccountId: testAccount.provider_account_id,
    standardProduct,
    scaledProduct,
    pilotPlan,
  };
}

before(async () => {
  await ownerPool.query("SELECT 1");
});

after(async () => {
  await ownerPool.end();
});

test("Demo 3 min ($120 = 3x$40): Criteria 1-7 of context/12, concurrency, invariants, zero secret leaks", async () => {
  // Criterion 1: Active pilot merchant & active test receiving account
  const pilot = await getPilotContext();
  const { token, merchantId, peyBankAccountId, standardProduct, pilotPlan } = pilot;
  const runId = tag();

  // Criterion 2: Split purchase $120.00 (12000 centavos) in 3 equal parts ($40.00 = 4000), 0 QRs created yet
  const purchaseRes = await api("/api/v1/purchases", {
    method: "POST",
    token,
    merchantId,
    idempotencyKey: `demo120-${runId}`,
    body: {
      kind: "standard",
      concept: `Comida 3x40 ${runId}`,
      parts_count: 3,
      items: [{ product_id: standardProduct.id, quantity: 3 }],
    },
  });
  assert.equal(purchaseRes.status, 201);
  const purchase = purchaseRes.body;
  assert.equal(purchase.total_centavos, 12000);
  assert.equal(purchase.status, "open");
  assert.equal(purchase.contributions.length, 3);
  assert.deepEqual(
    purchase.contributions.map((c) => c.amount_centavos),
    [4000, 4000, 4000],
  );

  const reqsAtSplit = await ownerPool.query(
    `SELECT COUNT(*)::int AS cnt FROM app.payment_request pr
     JOIN app.contribution c ON c.id = pr.contribution_id
     WHERE c.purchase_id = $1`,
    [purchase.id],
  );
  assert.equal(reqsAtSplit.rows[0].cnt, 0, "Zero payment_requests allowed on split");

  const sse = await openSseClient(`/api/v1/purchases/${purchase.id}/events`, { token, merchantId });
  try {
    const evInit = await sse.nextEvent();
    assert.equal(evInit.event, "progress");
    const prog0 = await api(evInit.data.re_read_url, { token, merchantId });
    assert.equal(prog0.body.confirmed_centavos, 0);
    assert.equal(prog0.body.pending_requested_centavos, 0);
    assert.equal(prog0.body.remaining_centavos, 12000);

    // Criterion 3: 2 contributions paid via opened links -> exact partial (8000 / 4000 remaining)
    const c1 = purchase.contributions[0].id;
    const c2 = purchase.contributions[1].id;
    const c3 = purchase.contributions[2].id;

    const qrInfos = [];
    for (const cId of [c1, c2]) {
      const link = await api(`/api/v1/contributions/${cId}/payer-links`, {
        method: "POST",
        token,
        merchantId,
        body: {},
      });
      assert.equal(link.status, 201);

      const openView = await api(`/api/pay/${link.body.token}`);
      assert.equal(openView.status, 200);
      assert.equal(openView.body.contribution_amount_centavos, 4000);

      const qr = await api(`/api/pay/${link.body.token}/payment-requests`, { method: "POST" });
      assert.equal(qr.status, 201);
      assert.equal(qr.body.expiration_seconds, 600);

      const prRow = await ownerPool.query(
        `SELECT pey_resource_id FROM app.payment_request WHERE id = $1`,
        [qr.body.id],
      );
      const txId = `tx_demo_${runId}_${cId.slice(0, 6)}`;
      const wh = await sendSignedWebhook({
        eventType: "payment.paid",
        transactionId: txId,
        qrId: prRow.rows[0].pey_resource_id,
        amount: 40.0,
        numRef: qr.body.num_ref,
        bankAccountId: peyBankAccountId,
      });
      assert.equal(wh.status, 200);
      assert.equal(wh.body.classification, "applied");
      qrInfos.push({ qr: qr.body, peyResourceId: prRow.rows[0].pey_resource_id, wh, txId });
    }

    const evPartial = await sse.waitForEvent(
      (e) => e.event === "progress" && e.data.status === "partial",
    );
    const progPartial = await api(evPartial.data.re_read_url, { token, merchantId });
    assert.equal(progPartial.body.status, "partial");
    assert.equal(progPartial.body.confirmed_centavos, 8000);
    assert.equal(progPartial.body.remaining_centavos, 4000);

    // RF-23: Delivery blocked while partial
    const blockedDeliv = await api(`/api/v1/purchases/${purchase.id}/delivery`, {
      method: "POST",
      token,
      merchantId,
      body: {},
    });
    assert.equal(blockedDeliv.status, 422);
    assert.equal(blockedDeliv.body.code, "PURCHASE_NOT_PAID");

    // Criterion 4: Remote family member opens 3rd link, consents without account, pays -> paid -> receipt -> single delivery
    const link3 = await api(`/api/v1/contributions/${c3}/payer-links`, {
      method: "POST",
      token,
      merchantId,
      body: {},
    });
    assert.equal(link3.status, 201);

    const consent3 = await api(`/api/pay/${link3.body.token}/consent`, {
      method: "POST",
      body: {
        purpose: "codi_push",
        policy_version: "v1-demo",
        display_name: "Familiar Remoto",
        phone_e164: "+525599887766",
      },
    });
    assert.equal(consent3.status, 201);

    const qr3 = await api(`/api/pay/${link3.body.token}/payment-requests`, { method: "POST" });
    assert.equal(qr3.status, 201);
    const pr3Row = await ownerPool.query(
      `SELECT pey_resource_id FROM app.payment_request WHERE id = $1`,
      [qr3.body.id],
    );
    const wh3 = await sendSignedWebhook({
      eventType: "payment.paid",
      transactionId: `tx_demo_${runId}_fam`,
      qrId: pr3Row.rows[0].pey_resource_id,
      amount: 40.0,
      numRef: qr3.body.num_ref,
      bankAccountId: peyBankAccountId,
    });
    assert.equal(wh3.status, 200);
    assert.equal(wh3.body.classification, "applied");
    assert.equal(wh3.body.purchase_status, "paid");

    const evPaid = await sse.waitForEvent((e) => e.event === "paid");
    const progPaid = await api(evPaid.data.re_read_url, { token, merchantId });
    assert.equal(progPaid.body.status, "paid");
    assert.equal(progPaid.body.confirmed_centavos, 12000);
    assert.equal(progPaid.body.remaining_centavos, 0);

    const receipt3 = await api(`/api/pay/${link3.body.token}/receipt`);
    assert.equal(receipt3.status, 200);
    assert.equal(receipt3.body.amount_centavos, 4000);

    const deliv1 = await api(`/api/v1/purchases/${purchase.id}/delivery`, {
      method: "POST",
      token,
      merchantId,
      body: { notes: "Entregado en demo 3 min" },
    });
    assert.equal(deliv1.status, 201);
    assert.equal(deliv1.body.purchase_status, "delivered");

    const evDelivered = await sse.waitForEvent((e) => e.event === "delivered");
    assert.equal(evDelivered.data.status, "delivered");

    const deliv2 = await api(`/api/v1/purchases/${purchase.id}/delivery`, {
      method: "POST",
      token,
      merchantId,
      body: { notes: "Segundo intento" },
    });
    assert.equal(deliv2.status, 200);
    assert.equal(deliv2.body.created, false);
    assert.equal(deliv2.body.delivery.id, deliv1.body.delivery.id);

    // Criterion 7 (part A): Duplicate webhook-id, duplicate transactionId, and excess payment -> Review
    const dupWh = await replaySignedWebhook(wh3);
    assert.equal(dupWh.status, 200);
    assert.equal(dupWh.body.status, "duplicate");

    const dupTx = await sendSignedWebhook({
      eventType: "payment.paid",
      transactionId: qrInfos[0].txId,
      qrId: qrInfos[0].peyResourceId,
      amount: 40.0,
      numRef: qrInfos[0].qr.num_ref,
      bankAccountId: peyBankAccountId,
    });
    assert.equal(dupTx.status, 200);
    assert.equal(dupTx.body.status, "duplicate");

    const excessWh = await sendSignedWebhook({
      eventType: "payment.paid",
      transactionId: `tx_demo_excess_${runId}`,
      qrId: pr3Row.rows[0].pey_resource_id,
      amount: 40.0,
      numRef: qr3.body.num_ref,
      bankAccountId: peyBankAccountId,
    });
    assert.equal(excessWh.status, 200);
    assert.equal(excessWh.body.classification, "excess");

    const evReview = await sse.waitForEvent((e) => e.event === "review_opened");
    assert.equal(evReview.data.status, "review_opened");

    const progAfterControls = await api(`/api/v1/purchases/${purchase.id}/progress`, { token, merchantId });
    assert.equal(progAfterControls.body.confirmed_centavos, 12000);
    assert.equal(progAfterControls.body.status, "delivered");
  } finally {
    await sse.close();
  }

  // Criterion 5: Solidary purchase -> paid -> single atomic redeem -> second redeem 409
  const solPur = await api("/api/v1/purchases", {
    method: "POST",
    token,
    merchantId,
    idempotencyKey: `demo-sol-${runId}`,
    body: {
      kind: "solidary",
      concept: `Comida solidaria ${runId}`,
      parts_count: 1,
      items: [{ product_id: standardProduct.id, quantity: 1 }],
    },
  });
  assert.equal(solPur.status, 201);
  const solC = solPur.body.contributions[0].id;
  const solQr = await api(`/api/v1/contributions/${solC}/payment-requests`, {
    method: "POST",
    token,
    merchantId,
    body: { channel: "qr", expiration_seconds: 600 },
  });
  assert.equal(solQr.status, 201);
  const solPrRow = await ownerPool.query(
    `SELECT pey_resource_id FROM app.payment_request WHERE id = $1`,
    [solQr.body.id],
  );
  const solWh = await sendSignedWebhook({
    eventType: "payment.paid",
    transactionId: `tx_sol_${runId}`,
    qrId: solPrRow.rows[0].pey_resource_id,
    amount: 40.0,
    numRef: solQr.body.num_ref,
    bankAccountId: peyBankAccountId,
  });
  assert.equal(solWh.status, 200);
  assert.equal(solWh.body.purchase_status, "paid");

  const unitsRes = await api("/api/v1/solidary-units?status=available&limit=50", { token, merchantId });
  assert.equal(unitsRes.status, 200);
  const targetUnit = unitsRes.body.items.find((u) => u.purchase_id === solPur.body.id);
  assert.ok(targetUnit, "Solidary unit must exist after confirmed payment");

  const redeem1 = await api("/api/v1/solidary-units/redeem", {
    method: "POST",
    token,
    merchantId,
    body: { code: targetUnit.code },
  });
  assert.equal(redeem1.status, 200);
  assert.equal(redeem1.body.status, "redeemed");

  const redeem2 = await api("/api/v1/solidary-units/redeem", {
    method: "POST",
    token,
    merchantId,
    body: { code: targetUnit.code },
  });
  assert.equal(redeem2.status, 409);
  assert.equal(redeem2.body.code, "SOLIDARY_UNIT_NOT_AVAILABLE");

  // Criterion 6: Next-period installment generated idempotently with 0 payment_requests (awaiting fresh auth)
  const person = await api("/api/v1/people", {
    method: "POST",
    token,
    merchantId,
    body: { display_name: `Alumna ${runId}`, phone_e164: `+5255${String(Date.now()).slice(-8)}` },
  });
  assert.equal(person.status, 201);
  const sub = await api("/api/v1/subscriptions", {
    method: "POST",
    token,
    merchantId,
    body: { plan_id: pilotPlan.id, beneficiary_person_id: person.body.id },
  });
  assert.equal(sub.status, 201);

  const inst1 = await api(`/api/v1/subscriptions/${sub.body.id}/installments`, {
    method: "POST",
    token,
    merchantId,
    idempotencyKey: `demo-inst-${runId}`,
    body: { period_key: "2027-01" },
  });
  assert.equal(inst1.status, 201);
  assert.equal(inst1.body.created, true);
  assert.equal(inst1.body.purchase.kind, "installment");

  const inst2 = await api(`/api/v1/subscriptions/${sub.body.id}/installments`, {
    method: "POST",
    token,
    merchantId,
    idempotencyKey: `demo-inst-dup-${runId}`,
    body: { period_key: "2027-01" },
  });
  assert.equal(inst2.status, 200);
  assert.equal(inst2.body.created, false);
  assert.equal(inst2.body.purchase.id, inst1.body.purchase.id);

  const instReqs = await ownerPool.query(
    `SELECT COUNT(*)::int AS cnt FROM app.payment_request pr
     JOIN app.contribution c ON c.id = pr.contribution_id
     WHERE c.purchase_id = $1`,
    [inst1.body.purchase.id],
  );
  assert.equal(instReqs.rows[0].cnt, 0, "Installment must await fresh authorization (0 requests)");

  // Criterion 7 (part B): Discrepancy webhook (altered amount) -> Review + parallel concurrency test
  const discPur = await api("/api/v1/purchases", {
    method: "POST",
    token,
    merchantId,
    idempotencyKey: `demo-disc-${runId}`,
    body: {
      kind: "standard",
      concept: `Discrepancia ${runId}`,
      parts_count: 1,
      items: [{ product_id: standardProduct.id, quantity: 1 }],
    },
  });
  assert.equal(discPur.status, 201);
  const discQr = await api(`/api/v1/contributions/${discPur.body.contributions[0].id}/payment-requests`, {
    method: "POST",
    token,
    merchantId,
    body: { channel: "qr", expiration_seconds: 600 },
  });
  assert.equal(discQr.status, 201);
  const discPr = await ownerPool.query(
    `SELECT pey_resource_id FROM app.payment_request WHERE id = $1`,
    [discQr.body.id],
  );
  const discWh = await sendSignedWebhook({
    eventType: "payment.paid",
    transactionId: `tx_disc_${runId}`,
    qrId: discPr.rows[0].pey_resource_id,
    amount: 39.0,
    numRef: discQr.body.num_ref,
    bankAccountId: peyBankAccountId,
  });
  assert.equal(discWh.status, 200);
  assert.equal(discWh.body.classification, "discrepancy");
  const discProg = await api(`/api/v1/purchases/${discPur.body.id}/progress`, { token, merchantId });
  assert.equal(discProg.body.confirmed_centavos, 0);
  assert.equal(discProg.body.status, "open");

  // Concurrency: two distinct real webhook events racing on the same QR
  const racePur = await api("/api/v1/purchases", {
    method: "POST",
    token,
    merchantId,
    idempotencyKey: `demo-race-${runId}`,
    body: {
      kind: "standard",
      concept: `Concurrencia ${runId}`,
      parts_count: 1,
      items: [{ product_id: standardProduct.id, quantity: 1 }],
    },
  });
  assert.equal(racePur.status, 201);
  const raceQr = await api(`/api/v1/contributions/${racePur.body.contributions[0].id}/payment-requests`, {
    method: "POST",
    token,
    merchantId,
    body: { channel: "qr", expiration_seconds: 600 },
  });
  assert.equal(raceQr.status, 201);
  const racePr = await ownerPool.query(
    `SELECT pey_resource_id FROM app.payment_request WHERE id = $1`,
    [raceQr.body.id],
  );
  const [r1, r2] = await Promise.all([
    sendSignedWebhook({
      eventType: "payment.paid",
      transactionId: `tx_race_a_${runId}`,
      qrId: racePr.rows[0].pey_resource_id,
      amount: 40.0,
      numRef: raceQr.body.num_ref,
      bankAccountId: peyBankAccountId,
    }),
    sendSignedWebhook({
      eventType: "payment.paid",
      transactionId: `tx_race_b_${runId}`,
      qrId: racePr.rows[0].pey_resource_id,
      amount: 40.0,
      numRef: raceQr.body.num_ref,
      bankAccountId: peyBankAccountId,
    }),
  ]);
  assert.equal(r1.status, 200);
  assert.equal(r2.status, 200);
  assert.deepEqual([r1.body.classification, r2.body.classification].sort(), ["applied", "excess"]);
  const raceProg = await api(`/api/v1/purchases/${racePur.body.id}/progress`, { token, merchantId });
  assert.equal(raceProg.body.confirmed_centavos, 4000);

  // Operational health, audit chain, and zero-secret checks across outputs
  const healthOp = await api("/api/v1/health/operations", { token, merchantId });
  assert.equal(healthOp.status, 200);
  assert.equal(healthOp.body.audit_chain.valid, true);
  assert.ok(healthOp.body.open_review_cases >= 2);
  assertNoSecretsInText(healthOp.text, "health/operations");

  const auditEvents = await api("/api/v1/audit/events?limit=50", { token, merchantId });
  assert.equal(auditEvents.status, 200);
  assertNoSecretsInText(auditEvents.text, "audit/events");
});

test("Scaled 3 x $0.01 MXN script (3 = 1 + 1 + 1 centavos) passes end-to-end with FakePeyClient", async () => {
  const { token, merchantId, peyBankAccountId, scaledProduct } = await getPilotContext();
  const runId = tag();

  const pur = await api("/api/v1/purchases", {
    method: "POST",
    token,
    merchantId,
    idempotencyKey: `demo-003-${runId}`,
    body: {
      kind: "standard",
      concept: `Demo escalada 0.03 ${runId}`,
      parts_count: 3,
      items: [{ product_id: scaledProduct.id, quantity: 3 }],
    },
  });
  assert.equal(pur.status, 201);
  assert.equal(pur.body.total_centavos, 3);
  assert.deepEqual(
    pur.body.contributions.map((c) => c.amount_centavos),
    [1, 1, 1],
  );

  let expectedConfirmed = 0;
  let lastToken = null;
  for (const contrib of pur.body.contributions) {
    const link = await api(`/api/v1/contributions/${contrib.id}/payer-links`, {
      method: "POST",
      token,
      merchantId,
      body: {},
    });
    assert.equal(link.status, 201);
    lastToken = link.body.token;

    const qr = await api(`/api/pay/${lastToken}/payment-requests`, { method: "POST" });
    assert.equal(qr.status, 201);
    assert.equal(qr.body.amount_centavos, 1);
    assert.equal(qr.body.expiration_seconds, 600);

    const prRow = await ownerPool.query(
      `SELECT pey_resource_id FROM app.payment_request WHERE id = $1`,
      [qr.body.id],
    );
    const wh = await sendSignedWebhook({
      eventType: "payment.paid",
      transactionId: `tx_001_${runId}_${contrib.sequence_no}`,
      qrId: prRow.rows[0].pey_resource_id,
      amount: 0.01,
      numRef: qr.body.num_ref,
      bankAccountId: peyBankAccountId,
    });
    assert.equal(wh.status, 200);
    assert.equal(wh.body.classification, "applied");

    expectedConfirmed += 1;
    const prog = await api(`/api/v1/purchases/${pur.body.id}/progress`, { token, merchantId });
    assert.equal(prog.status, 200);
    assert.equal(prog.body.confirmed_centavos, expectedConfirmed);
    assert.equal(prog.body.remaining_centavos, 3 - expectedConfirmed);
    assert.equal(prog.body.status, expectedConfirmed === 3 ? "paid" : "partial");
  }

  const receipt = await api(`/api/pay/${lastToken}/receipt`);
  assert.equal(receipt.status, 200);
  assert.equal(receipt.body.amount_centavos, 1);

  const delivery = await api(`/api/v1/purchases/${pur.body.id}/delivery`, {
    method: "POST",
    token,
    merchantId,
    body: { notes: "Demo escalada 3x$0.01 completada" },
  });
  assert.equal(delivery.status, 201);
  assert.equal(delivery.body.purchase_status, "delivered");

  const csv = await api("/api/v1/exports/payments.csv", { token, merchantId });
  assert.equal(csv.status, 200);
  assert.match(csv.text, /,applied,1,/);
  assert.doesNotMatch(csv.text, /pey_/i);
  assertNoSecretsInText(csv.text, "exports/payments.csv");
});
