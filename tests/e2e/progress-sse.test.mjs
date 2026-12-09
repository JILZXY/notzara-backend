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
  return {
    status: res.status,
    headers: res.headers,
    body: text ? JSON.parse(text) : null,
  };
}

async function sendSignedWebhook(payloadObj) {
  const rawBody = JSON.stringify(payloadObj);
  const webhookId = `wh_p10_${tag()}_${crypto.randomUUID().slice(0, 6)}`;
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

async function setupMerchant() {
  const t = tag();
  const signIn = await api("/api/v1/auth/session", {
    method: "POST",
    body: { auth_subject: `p10_owner_${t}`, display_name: `Owner ${t}` },
  });
  assert.equal(signIn.status, 200);
  const token = signIn.body.token;

  const merchant = await api("/api/v1/merchants", {
    method: "POST",
    token,
    body: { name: `Comercio P10 ${t}` },
  });
  assert.equal(merchant.status, 201);
  const merchantId = merchant.body.merchant.id;

  const peyBankAccountId = `pey_p10_${t}`;
  const ba = await api("/api/v1/bank-accounts", {
    method: "POST",
    token,
    merchantId,
    body: {
      alias: "Cuenta P10",
      provider_account_id: peyBankAccountId,
      clabe_last4: "1010",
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

async function openSseClient(path, { token, merchantId, lastEventId } = {}) {
  const controller = new AbortController();
  const headers = {
    Accept: "text/event-stream",
    Authorization: `Bearer ${token}`,
    "X-Merchant-Id": merchantId,
  };
  if (lastEventId) {
    headers["Last-Event-ID"] = lastEventId;
  }

  const res = await fetch(`${BASE_URL}${path}`, {
    method: "GET",
    headers,
    signal: controller.signal,
  });

  if (res.status !== 200) {
    const text = await res.text();
    controller.abort();
    return {
      status: res.status,
      headers: res.headers,
      errorBody: text ? JSON.parse(text) : null,
      close: () => {},
    };
  }

  assert.ok(res.body, "Expected readable SSE response stream");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const events = [];
  const waiters = [];
  let buffer = "";
  let closed = false;

  const notifyWaiters = () => {
    while (waiters.length > 0 && events.length > 0) {
      const waiter = waiters.shift();
      waiter.resolve();
    }
  };

  const pump = (async () => {
    try {
      while (!closed) {
        const { done, value } = await reader.read();
        if (done) {
          break;
        }
        buffer += decoder.decode(value, { stream: true });
        let sepIndex = buffer.indexOf("\n\n");
        while (sepIndex !== -1) {
          const rawBlock = buffer.slice(0, sepIndex);
          buffer = buffer.slice(sepIndex + 2);
          sepIndex = buffer.indexOf("\n\n");

          const lines = rawBlock.split("\n");
          let id = null;
          let event = null;
          const dataLines = [];
          for (const line of lines) {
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
            events.push({
              id,
              event,
              data: JSON.parse(dataLines.join("\n")),
            });
            notifyWaiters();
          }
        }
      }
    } catch {
      // Expected on abort/close.
    } finally {
      closed = true;
      for (const w of waiters) {
        w.reject(new Error("SSE stream closed"));
      }
      waiters.length = 0;
    }
  })();

  let cursor = 0;

  async function nextEvent(timeoutMs = 5000) {
    if (cursor < events.length) {
      const evt = events[cursor];
      cursor += 1;
      return evt;
    }
    if (closed) {
      throw new Error("SSE stream already closed");
    }

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(entry);
        if (idx >= 0) {
          waiters.splice(idx, 1);
        }
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for SSE event`));
      }, timeoutMs);

      const entry = {
        resolve: () => {
          clearTimeout(timer);
          resolve();
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
      waiters.push(entry);
    });

    const evt = events[cursor];
    cursor += 1;
    return evt;
  }

  async function waitForEvent(predicate, timeoutMs = 5000) {
    const deadline = Date.now() + timeoutMs;
    while (true) {
      const remaining = Math.max(100, deadline - Date.now());
      const evt = await nextEvent(remaining);
      if (predicate(evt)) {
        return evt;
      }
      if (Date.now() >= deadline) {
        throw new Error("Timed out waiting for matching SSE event");
      }
    }
  }

  return {
    status: res.status,
    headers: res.headers,
    events,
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

before(async () => {
  await ownerPool.query("SELECT 1");
});

after(async () => {
  await ownerPool.end();
});

test("CU-08 Live SSE 0 -> requested -> partial -> paid -> review_opened -> delivered with v_purchase_progress re-read", async () => {
  const mA = await setupMerchant();

  const prod = await api("/api/v1/products", {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    body: { name: `Despensa P10 ${mA.t}`, price_centavos: 1000 },
  });
  assert.equal(prod.status, 201);

  const pur = await api("/api/v1/purchases", {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    idempotencyKey: `p10-live-${tag()}`,
    body: {
      kind: "standard",
      concept: "Canasta SSE",
      parts_count: 2,
      items: [{ product_id: prod.body.id, quantity: 1 }],
    },
  });
  assert.equal(pur.status, 201);
  const purchaseId = pur.body.id;
  const c1 = pur.body.contributions[0].id;
  const c2 = pur.body.contributions[1].id;

  const sse = await openSseClient(`/api/v1/purchases/${purchaseId}/events`, {
    token: mA.token,
    merchantId: mA.merchantId,
  });
  assert.equal(sse.status, 200);
  assert.match(sse.headers.get("content-type") ?? "", /text\/event-stream/);

  try {
    // 1. Initial snapshot (0 confirmed, 0 pending requested, 1000 remaining)
    const evInit = await sse.nextEvent();
    assert.equal(evInit.event, "progress");
    assert.equal(evInit.data.purchase_id, purchaseId);
    assert.equal(evInit.data.status, "open");
    assert.equal(evInit.data.source, "initial");
    assert.equal(evInit.data.re_read_url, `/api/v1/purchases/${purchaseId}/progress`);
    assert.equal("confirmed_centavos" in evInit.data, false);

    const prog0 = await api(evInit.data.re_read_url, {
      token: mA.token,
      merchantId: mA.merchantId,
    });
    assert.equal(prog0.status, 200);
    assert.equal(prog0.body.confirmed_centavos, 0);
    assert.equal(prog0.body.pending_requested_centavos, 0);
    assert.equal(prog0.body.remaining_centavos, 1000);

    // 2. Open link + create QR for c1 -> pending_requested_centavos becomes 500
    const link1 = await api(`/api/v1/contributions/${c1}/payer-links`, {
      method: "POST",
      token: mA.token,
      merchantId: mA.merchantId,
      body: {},
    });
    assert.equal(link1.status, 201);

    const qr1 = await api(`/api/pay/${link1.body.token}/payment-requests`, {
      method: "POST",
    });
    assert.equal(qr1.status, 201);

    const evPending = await sse.waitForEvent(
      (e) => e.event === "progress" && e.data.source === "notify" && e.data.status === "progress",
    );
    const progPending = await api(evPending.data.re_read_url, {
      token: mA.token,
      merchantId: mA.merchantId,
    });
    assert.equal(progPending.status, 200);
    assert.equal(progPending.body.confirmed_centavos, 0);
    assert.equal(progPending.body.pending_requested_centavos, 500);
    assert.equal(progPending.body.remaining_centavos, 1000);

    // 3. Pay c1 via signed webhook -> partial (confirmed 500, remaining 500)
    const pr1Row = await ownerPool.query(
      `SELECT pey_resource_id FROM app.payment_request WHERE id = $1`,
      [qr1.body.id],
    );
    const wh1 = await sendSignedWebhook({
      eventType: "payment.paid",
      transactionId: `tx_p10_1_${tag()}`,
      qrId: pr1Row.rows[0].pey_resource_id,
      amount: 5.0,
      numRef: qr1.body.num_ref,
      bankAccountId: mA.peyBankAccountId,
    });
    assert.equal(wh1.status, 200);
    assert.equal(wh1.body.classification, "applied");

    const evPartial = await sse.waitForEvent(
      (e) => e.event === "progress" && e.data.status === "partial",
    );
    const progPartial = await api(evPartial.data.re_read_url, {
      token: mA.token,
      merchantId: mA.merchantId,
    });
    assert.equal(progPartial.status, 200);
    assert.equal(progPartial.body.status, "partial");
    assert.equal(progPartial.body.confirmed_centavos, 500);
    assert.equal(progPartial.body.pending_requested_centavos, 0);
    assert.equal(progPartial.body.remaining_centavos, 500);

    // 4. Open link + create QR for c2 + pay c2 -> paid (confirmed 1000, remaining 0)
    const link2 = await api(`/api/v1/contributions/${c2}/payer-links`, {
      method: "POST",
      token: mA.token,
      merchantId: mA.merchantId,
      body: {},
    });
    assert.equal(link2.status, 201);

    const qr2 = await api(`/api/pay/${link2.body.token}/payment-requests`, {
      method: "POST",
    });
    assert.equal(qr2.status, 201);

    const pr2Row = await ownerPool.query(
      `SELECT pey_resource_id FROM app.payment_request WHERE id = $1`,
      [qr2.body.id],
    );
    const wh2 = await sendSignedWebhook({
      eventType: "payment.paid",
      transactionId: `tx_p10_2_${tag()}`,
      qrId: pr2Row.rows[0].pey_resource_id,
      amount: 5.0,
      numRef: qr2.body.num_ref,
      bankAccountId: mA.peyBankAccountId,
    });
    assert.equal(wh2.status, 200);
    assert.equal(wh2.body.classification, "applied");

    const evPaid = await sse.waitForEvent((e) => e.event === "paid");
    assert.equal(evPaid.data.status, "paid");
    const progPaid = await api(evPaid.data.re_read_url, {
      token: mA.token,
      merchantId: mA.merchantId,
    });
    assert.equal(progPaid.status, 200);
    assert.equal(progPaid.body.status, "paid");
    assert.equal(progPaid.body.confirmed_centavos, 1000);
    assert.equal(progPaid.body.remaining_centavos, 0);

    // 5. Duplicate/excess real payment -> review_opened
    const whExcess = await sendSignedWebhook({
      eventType: "payment.paid",
      transactionId: `tx_p10_excess_${tag()}`,
      qrId: pr2Row.rows[0].pey_resource_id,
      amount: 5.0,
      numRef: qr2.body.num_ref,
      bankAccountId: mA.peyBankAccountId,
    });
    assert.equal(whExcess.status, 200);
    assert.equal(whExcess.body.classification, "excess");

    const evReview = await sse.waitForEvent((e) => e.event === "review_opened");
    assert.equal(evReview.data.status, "review_opened");

    // 6. Register delivery -> delivered
    const deliv = await api(`/api/v1/purchases/${purchaseId}/delivery`, {
      method: "POST",
      token: mA.token,
      merchantId: mA.merchantId,
      body: { notes: "Entregado en vivo SSE" },
    });
    assert.equal(deliv.status, 201);

    const evDelivered = await sse.waitForEvent((e) => e.event === "delivered");
    assert.equal(evDelivered.data.status, "delivered");
    const progDelivered = await api(evDelivered.data.re_read_url, {
      token: mA.token,
      merchantId: mA.merchantId,
    });
    assert.equal(progDelivered.status, 200);
    assert.equal(progDelivered.body.status, "delivered");
    assert.ok(progDelivered.body.delivered_at);
  } finally {
    await sse.close();
  }
});

test("CU-08 Cross-tenant SSE isolation (404 + zero leaked events) and reconnect re-read", async () => {
  const mA = await setupMerchant();
  const mB = await setupMerchant();

  const prodA = await api("/api/v1/products", {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    body: { name: `Prod A ${mA.t}`, price_centavos: 400 },
  });
  assert.equal(prodA.status, 201);

  const purA = await api("/api/v1/purchases", {
    method: "POST",
    token: mA.token,
    merchantId: mA.merchantId,
    idempotencyKey: `p10-iso-a-${tag()}`,
    body: {
      kind: "standard",
      concept: "Compra A",
      parts_count: 1,
      items: [{ product_id: prodA.body.id, quantity: 1 }],
    },
  });
  assert.equal(purA.status, 201);
  const purchaseA = purA.body.id;

  const prodB = await api("/api/v1/products", {
    method: "POST",
    token: mB.token,
    merchantId: mB.merchantId,
    body: { name: `Prod B ${mB.t}`, price_centavos: 400 },
  });
  assert.equal(prodB.status, 201);

  const purB = await api("/api/v1/purchases", {
    method: "POST",
    token: mB.token,
    merchantId: mB.merchantId,
    idempotencyKey: `p10-iso-b-${tag()}`,
    body: {
      kind: "standard",
      concept: "Compra B",
      parts_count: 1,
      items: [{ product_id: prodB.body.id, quantity: 1 }],
    },
  });
  assert.equal(purB.status, 201);
  const purchaseB = purB.body.id;

  // 1. Merchant B cannot subscribe to Merchant A's purchase events -> 404 before stream
  const crossAttempt = await openSseClient(`/api/v1/purchases/${purchaseA}/events`, {
    token: mB.token,
    merchantId: mB.merchantId,
  });
  assert.equal(crossAttempt.status, 404);

  // 2. Merchant B listens on its own purchaseB while Merchant A transitions purchaseA -> delivered
  const sseB = await openSseClient(`/api/v1/purchases/${purchaseB}/events`, {
    token: mB.token,
    merchantId: mB.merchantId,
  });
  assert.equal(sseB.status, 200);

  try {
    const initB = await sseB.nextEvent();
    assert.equal(initB.data.purchase_id, purchaseB);
    assert.equal(initB.data.source, "initial");

    const cA = purA.body.contributions[0].id;
    const qrA = await api(`/api/v1/contributions/${cA}/payment-requests`, {
      method: "POST",
      token: mA.token,
      merchantId: mA.merchantId,
      body: { channel: "qr", expiration_seconds: 600 },
    });
    assert.equal(qrA.status, 201);

    const prRow = await ownerPool.query(
      `SELECT pey_resource_id FROM app.payment_request WHERE id = $1`,
      [qrA.body.id],
    );
    const whA = await sendSignedWebhook({
      eventType: "payment.paid",
      transactionId: `tx_p10_iso_${tag()}`,
      qrId: prRow.rows[0].pey_resource_id,
      amount: 4.0,
      numRef: qrA.body.num_ref,
      bankAccountId: mA.peyBankAccountId,
    });
    assert.equal(whA.status, 200);

    const delivA = await api(`/api/v1/purchases/${purchaseA}/delivery`, {
      method: "POST",
      token: mA.token,
      merchantId: mA.merchantId,
      body: { notes: "Entregado A" },
    });
    assert.equal(delivA.status, 201);

    // Allow time for any misrouted NOTIFY to arrive
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(
      sseB.events.length,
      1,
      `Merchant B should only have received its initial event, got ${JSON.stringify(sseB.events)}`,
    );
  } finally {
    await sseB.close();
  }

  // 3. Reconnect with Last-Event-ID triggers sync event + v_purchase_progress re-read
  const sseReconnect = await openSseClient(`/api/v1/purchases/${purchaseA}/events`, {
    token: mA.token,
    merchantId: mA.merchantId,
    lastEventId: "1",
  });
  assert.equal(sseReconnect.status, 200);

  try {
    const evSync = await sseReconnect.nextEvent();
    assert.equal(evSync.event, "delivered");
    assert.equal(evSync.data.status, "delivered");
    assert.equal(evSync.data.source, "reconnect");

    const progA = await api(evSync.data.re_read_url, {
      token: mA.token,
      merchantId: mA.merchantId,
    });
    assert.equal(progA.status, 200);
    assert.equal(progA.body.status, "delivered");
    assert.equal(progA.body.confirmed_centavos, 400);
    assert.equal(progA.body.remaining_centavos, 0);
  } finally {
    await sseReconnect.close();
  }
});
