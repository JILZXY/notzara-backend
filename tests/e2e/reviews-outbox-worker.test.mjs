import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { Pool } from "pg";
import { signInWithFixture } from "../helpers/auth-fixture.mjs";
import { completeTestStepUp } from "../helpers/webauthn-test-client.mjs";

const require = createRequire(import.meta.url);
const { processOutboxBatch } = require("../../dist/worker/outbox.js");

const BASE_URL = process.env.APP_BASE_URL ?? "http://127.0.0.1:3000";
const ownerUrl = process.env.DATABASE_URL_OWNER;
const systemUrl = process.env.DATABASE_URL_SYSTEM;
assert.ok(ownerUrl, "DATABASE_URL_OWNER is required");
assert.ok(systemUrl, "DATABASE_URL_SYSTEM is required");

const ownerPool = new Pool({ connectionString: ownerUrl, max: 6 });
const systemPool = new Pool({ connectionString: systemUrl, max: 6 });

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

async function setupMerchant({ withStaff = false } = {}) {
  const t = tag();
  const signIn = await signInWithFixture(api, { authSubject: `p9_owner_${t}`, displayName: `Owner ${t}` });
  const token = signIn.token;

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
    const staffAuth = await signInWithFixture(api, { authSubject: staffSub, displayName: `Staff ${t}` });
    staffToken = staffAuth.token;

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

test("Outbox guarantees SKIP LOCKED disjoint claims, live worker delivery, and dead after 8 retries", async () => {
  const m = await setupMerchant();

  // 1) Concurrent SKIP LOCKED proof: 4 pending rows claimed by two parallel workers -> 0 overlap
  const insertedIds = [];
  for (let i = 0; i < 4; i += 1) {
    const ins = await ownerPool.query(
      `INSERT INTO app.outbox (merchant_id, event_key, topic, payload, next_attempt_at)
       VALUES ($1, $2, 'purchase.progress', '{"seq":1}'::jsonb, '1970-01-01T00:00:00Z'::timestamptz)
       RETURNING id`,
      [m.merchantId, `purchase.progress:${tag()}:${i}`],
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
  await ownerPool.query(
    `INSERT INTO app.outbox (merchant_id, event_key, topic, payload)
     VALUES ($1, $2, 'purchase.paid', jsonb_build_object('purchase_id', $3::text))`,
    [m.merchantId, `purchase.paid:${tag()}`, pur.body.id],
  );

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
     VALUES ($1, $2, 'unsupported.worker.topic', '{}'::jsonb) RETURNING id`,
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
