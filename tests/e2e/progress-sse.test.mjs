import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { Pool } from "pg";
import { signInWithFixture } from "../helpers/auth-fixture.mjs";
import { completeTestStepUp } from "../helpers/webauthn-test-client.mjs";

const { AbortController, TextDecoder } = globalThis;

const BASE_URL = process.env.APP_BASE_URL ?? "http://127.0.0.1:3000";
const ownerUrl = process.env.DATABASE_URL_OWNER;
assert.ok(ownerUrl, "DATABASE_URL_OWNER is required");

const ownerPool = new Pool({ connectionString: ownerUrl, max: 4 });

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
  const signIn = await signInWithFixture(api, { authSubject: `p10_owner_${t}`, displayName: `Owner ${t}` });
  const token = signIn.token;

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
    Cookie: token,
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

  // 2. Merchant B listens only to its own purchase.
  const sseB = await openSseClient(`/api/v1/purchases/${purchaseB}/events`, {
    token: mB.token,
    merchantId: mB.merchantId,
  });
  assert.equal(sseB.status, 200);

  try {
    const initB = await sseB.nextEvent();
    assert.equal(initB.data.purchase_id, purchaseB);
    assert.equal(initB.data.source, "initial");

    // Allow time for any misrouted notification to arrive.
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.equal(
      sseB.events.length,
      1,
      `Merchant B should only have received its initial event, got ${JSON.stringify(sseB.events)}`,
    );
  } finally {
    await sseB.close();
  }

  // 3. Reconnect and re-read Merchant B's open purchase.
  const sseReconnect = await openSseClient(`/api/v1/purchases/${purchaseB}/events`, {
    token: mB.token,
    merchantId: mB.merchantId,
    lastEventId: "1",
  });
  assert.equal(sseReconnect.status, 200);

  try {
    const evSync = await sseReconnect.nextEvent();
    assert.equal(evSync.event, "progress");
    assert.equal(evSync.data.status, "open");
    assert.equal(evSync.data.source, "reconnect");

    const progA = await api(evSync.data.re_read_url, {
      token: mB.token,
      merchantId: mB.merchantId,
    });
    assert.equal(progA.status, 200);
    assert.equal(progA.body.status, "open");
    assert.equal(progA.body.confirmed_centavos, 0);
    assert.equal(progA.body.remaining_centavos, 400);
  } finally {
    await sseReconnect.close();
  }
});
