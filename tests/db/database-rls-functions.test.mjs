import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { Pool } from "pg";

const require = createRequire(import.meta.url);
const { withTenant, disconnectAllDb } = require("../../dist/lib/db.js");

const ownerUrl = process.env.DATABASE_URL_OWNER;
const appUrl = process.env.DATABASE_URL;
const systemUrl = process.env.DATABASE_URL_SYSTEM;

assert.ok(ownerUrl, "DATABASE_URL_OWNER is required for DB integration tests");
assert.ok(appUrl, "DATABASE_URL is required for DB integration tests");
assert.ok(systemUrl, "DATABASE_URL_SYSTEM is required for DB integration tests");

const ownerPool = new Pool({ connectionString: ownerUrl, max: 4 });
const appPool = new Pool({ connectionString: appUrl, max: 6 });
const systemPool = new Pool({ connectionString: systemUrl, max: 6 });

function suffix() {
  return crypto.randomUUID().slice(0, 8);
}

function futureIso(seconds = 3600) {
  return new Date(Date.now() + seconds * 1000).toISOString();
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

async function assertRejectsInTx(tx, fn, predicate) {
  await tx.query("SAVEPOINT sp_expect_fail");
  try {
    await assert.rejects(fn(), predicate);
  } finally {
    await tx.query("ROLLBACK TO SAVEPOINT sp_expect_fail");
    await tx.query("RELEASE SAVEPOINT sp_expect_fail");
  }
}

async function createTestMerchant({ withActiveBank = true } = {}) {
  const tag = suffix();
  const client = await appPool.connect();
  try {
    const userRes = await client.query(
      "SELECT * FROM app.ensure_user($1, $2, $3)",
      [`auth_${tag}`, `owner_${tag}@example.test`, `Owner ${tag}`],
    );
    const userId = userRes.rows[0].id;

    const merchRes = await client.query(
      "SELECT * FROM app.create_merchant($1::uuid, $2, $3)",
      [userId, `Comercio ${tag}`, "America/Mexico_City"],
    );
    const merchantId = merchRes.rows[0].merchant_id;
    const ownerMemberId = merchRes.rows[0].member_id;

    let bankAccountId = null;
    const peyBankAccountId = `pey_ba_${tag}`;

    if (withActiveBank) {
      await runAsTenant(userId, merchantId, async (tx) => {
        const ba = await tx.query(
          `INSERT INTO app.merchant_bank_account (merchant_id, pey_bank_account_id, alias, clabe_last4, is_test_account)
           VALUES ($1, $2, $3, $4, true)
           RETURNING id`,
          [merchantId, peyBankAccountId, `Cuenta ${tag}`, "1234"],
        );
        bankAccountId = ba.rows[0].id;
        await tx.query("SELECT * FROM app.activate_bank_account($1::uuid)", [bankAccountId]);
      });
    }

    return { userId, merchantId, ownerMemberId, bankAccountId, peyBankAccountId, tag };
  } finally {
    client.release();
  }
}

async function addMember(ownerUserId, merchantId, role) {
  const tag = suffix();
  const userRes = await appPool.query(
    "SELECT * FROM app.ensure_user($1, $2, $3)",
    [`auth_${role}_${tag}`, `${role}_${tag}@example.test`, `${role} ${tag}`],
  );
  const userId = userRes.rows[0].id;

  const memberId = await runAsTenant(ownerUserId, merchantId, async (tx) => {
    const res = await tx.query(
      `INSERT INTO app.merchant_member (merchant_id, user_id, role, status)
       VALUES ($1, $2, $3::app.member_role, 'active')
       RETURNING id`,
      [merchantId, userId, role],
    );
    return res.rows[0].id;
  });

  return { userId, memberId };
}

async function createStandardPurchaseWithSplits({
  userId,
  merchantId,
  memberId,
  totalCentavos = 12000n,
  parts = [4000n, 4000n, 4000n],
  kind = "standard",
  expiresAt = futureIso(3600),
}) {
  return runAsTenant(userId, merchantId, async (tx) => {
    const pRes = await tx.query(
      `INSERT INTO app.purchase (merchant_id, kind, total_centavos, concept, expires_at, created_by_member_id, idempotency_key)
       VALUES ($1, $2::app.purchase_kind, $3, $4, $5, $6, $7)
       RETURNING id`,
      [merchantId, kind, totalCentavos.toString(), `Compra ${suffix()}`, expiresAt, memberId, `idem_${suffix()}`],
    );
    const purchaseId = pRes.rows[0].id;

    const contributionIds = [];
    for (let i = 0; i < parts.length; i += 1) {
      const cRes = await tx.query(
        `INSERT INTO app.contribution (merchant_id, purchase_id, sequence_no, amount_centavos, concept)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id`,
        [merchantId, purchaseId, i + 1, parts[i].toString(), `Parte ${i + 1}`],
      );
      contributionIds.push(cRes.rows[0].id);
    }
    return { purchaseId, contributionIds };
  });
}

async function createAndMarkRequested({
  userId,
  merchantId,
  contributionId,
  bankAccountId,
  amountCentavos,
  numRef,
  expirationSeconds = 600,
  expiresAt = futureIso(600),
  peyResourceId = `pey_qr_${suffix()}`,
}) {
  return runAsTenant(userId, merchantId, async (tx) => {
    const prRes = await tx.query(
      `INSERT INTO app.payment_request
         (merchant_id, contribution_id, bank_account_id, channel, amount_centavos, num_ref, expiration_seconds, expires_at)
       VALUES ($1, $2, $3, 'qr', $4, $5, $6, $7)
       RETURNING id`,
      [merchantId, contributionId, bankAccountId, amountCentavos.toString(), numRef, expirationSeconds, expiresAt],
    );
    const requestId = prRes.rows[0].id;
    await tx.query(
      `SELECT * FROM app.mark_request_requested($1::uuid, $2, $3, $4, $5::timestamptz)`,
      [requestId, peyResourceId, `CODI:${peyResourceId}`, `https://pay.example.test/${peyResourceId}`, expiresAt],
    );
    return { requestId, peyResourceId };
  });
}

before(async () => {
  await ownerPool.query("SELECT 1");
  await appPool.query("SELECT 1");
  await systemPool.query("SELECT 1");
});

after(async () => {
  await Promise.all([ownerPool.end(), appPool.end(), systemPool.end(), disconnectAllDb()]);
});

test("T1: cross-merchant RLS isolation blocks reads, writes, and views across tenants", async () => {
  const mA = await createTestMerchant();
  const mB = await createTestMerchant();

  const prodA = await runAsTenant(mA.userId, mA.merchantId, async (tx) => {
    const res = await tx.query(
      `INSERT INTO app.product (merchant_id, name, price_centavos)
       VALUES ($1, 'Cafe A', 4000) RETURNING id`,
      [mA.merchantId],
    );
    return res.rows[0].id;
  });

  await createStandardPurchaseWithSplits({
    userId: mA.userId,
    merchantId: mA.merchantId,
    memberId: mA.ownerMemberId,
  });

  // Without use_tenant, notzara_app sees 0 products
  const noTenantRes = await appPool.query("SELECT id FROM app.product WHERE id = $1", [prodA]);
  assert.equal(noTenantRes.rowCount, 0);

  // Tenant B cannot see Tenant A's product or purchase progress view
  await runAsTenant(mB.userId, mB.merchantId, async (tx) => {
    const rProd = await tx.query("SELECT id FROM app.product WHERE id = $1", [prodA]);
    assert.equal(rProd.rowCount, 0);

    const rView = await tx.query("SELECT purchase_id FROM app.v_purchase_progress WHERE merchant_id = $1", [
      mA.merchantId,
    ]);
    assert.equal(rView.rowCount, 0);

    await assert.rejects(
      tx.query("INSERT INTO app.product (merchant_id, name, price_centavos) VALUES ($1, 'Hack', 100)", [mA.merchantId]),
      (err) => err.code === "42501",
    );
  });

  // User A cannot call use_tenant for Merchant B
  await assert.rejects(
    runAsTenant(mA.userId, mB.merchantId, async () => {}),
    (err) => err.code === "42501",
  );
});

test("T2: least privilege — staff blocked on catalog/review, app cannot write money status/webhook, system has zero table access", async () => {
  const m = await createTestMerchant();
  const staff = await addMember(m.userId, m.merchantId, "staff");
  const { purchaseId } = await createStandardPurchaseWithSplits({
    userId: m.userId,
    merchantId: m.merchantId,
    memberId: m.ownerMemberId,
    parts: [12000n],
  });

  // Staff blocked from inserting products/plans
  await runAsTenant(staff.userId, m.merchantId, async (tx) => {
    await assert.rejects(
      tx.query("INSERT INTO app.product (merchant_id, name, price_centavos) VALUES ($1, 'Prohibido', 500)", [
        m.merchantId,
      ]),
      (err) => err.code === "42501",
    );
  });

  // notzara_app cannot read webhook_event, update purchase.status, insert audit_event, or delete purchase
  await runAsTenant(m.userId, m.merchantId, async (tx) => {
    await assertRejectsInTx(tx, () => tx.query("SELECT * FROM app.webhook_event"), (err) => err.code === "42501");
    await assertRejectsInTx(
      tx,
      () => tx.query("UPDATE app.purchase SET status = 'paid' WHERE id = $1", [purchaseId]),
      (err) => err.code === "42501",
    );
    await assertRejectsInTx(
      tx,
      () => tx.query("DELETE FROM app.purchase WHERE id = $1", [purchaseId]),
      (err) => err.code === "42501",
    );
    await assertRejectsInTx(
      tx,
      () =>
        tx.query(
          `INSERT INTO app.audit_event (merchant_id, seq, actor_type, action, entity_type, entity_id, prev_hash, event_hash)
           VALUES ($1, 999, 'member', 'unauthorized_action', 'purchase', $2, 'x', 'y')`,
          [m.merchantId, purchaseId],
        ),
      (err) => err.code === "42501",
    );
  });

  // notzara_system has zero direct access to tables and views
  await assert.rejects(systemPool.query("SELECT * FROM app.purchase"), (err) => err.code === "42501");
  await assert.rejects(systemPool.query("SELECT * FROM app.webhook_event"), (err) => err.code === "42501");
  await assert.rejects(systemPool.query("SELECT * FROM app.v_purchase_progress"), (err) => err.code === "42501");
});

test("T3: money bigint > 0 and deferred sum triggers for purchase_item and contribution", async () => {
  const m = await createTestMerchant();

  // Zero/negative centavos rejected
  await assert.rejects(
    runAsTenant(m.userId, m.merchantId, async (tx) => {
      await tx.query("INSERT INTO app.product (merchant_id, name, price_centavos) VALUES ($1, 'Gratis', 0)", [
        m.merchantId,
      ]);
    }),
    (err) => err.code === "23514",
  );

  // Mismatched contribution sum fails at COMMIT (deferred trigger)
  await assert.rejects(
    runAsTenant(m.userId, m.merchantId, async (tx) => {
      const pRes = await tx.query(
        `INSERT INTO app.purchase (merchant_id, total_centavos, concept, expires_at)
         VALUES ($1, 10000, 'Suma mala', $2) RETURNING id`,
        [m.merchantId, futureIso(3600)],
      );
      await tx.query(
        `INSERT INTO app.contribution (merchant_id, purchase_id, sequence_no, amount_centavos, concept)
         VALUES ($1, $2, 1, 5000, 'P1'), ($1, $2, 2, 4999, 'P2')`,
        [m.merchantId, pRes.rows[0].id],
      );
    }),
    (err) => err.code === "23514",
  );

  // Mismatched purchase_item sum fails at COMMIT
  await assert.rejects(
    runAsTenant(m.userId, m.merchantId, async (tx) => {
      const pRes = await tx.query(
        `INSERT INTO app.purchase (merchant_id, total_centavos, concept, expires_at)
         VALUES ($1, 10000, 'Items mal', $2) RETURNING id`,
        [m.merchantId, futureIso(3600)],
      );
      await tx.query(
        `INSERT INTO app.purchase_item (merchant_id, purchase_id, product_name, quantity, unit_price_centavos, line_total_centavos)
         VALUES ($1, $2, 'Taco', 2, 3000, 6000)`,
        [m.merchantId, pRes.rows[0].id],
      );
    }),
    (err) => err.code === "23514",
  );
});

test("T4: single active bank account per merchant and RN-16 active-account guard on payment_request", async () => {
  const m = await createTestMerchant({ withActiveBank: false });
  const { contributionIds } = await createStandardPurchaseWithSplits({
    userId: m.userId,
    merchantId: m.merchantId,
    memberId: m.ownerMemberId,
    totalCentavos: 5000n,
    parts: [5000n],
  });

  let ba1;
  let ba2;
  await runAsTenant(m.userId, m.merchantId, async (tx) => {
    const r1 = await tx.query(
      `INSERT INTO app.merchant_bank_account (merchant_id, pey_bank_account_id, alias, clabe_last4, is_test_account)
       VALUES ($1, $2, 'Cuenta 1', '1111', true) RETURNING id`,
      [m.merchantId, `ba1_${suffix()}`],
    );
    ba1 = r1.rows[0].id;

    // Pending bank account cannot back a payment_request (RN-16)
    await assertRejectsInTx(
      tx,
      () =>
        tx.query(
          `INSERT INTO app.payment_request
             (merchant_id, contribution_id, bank_account_id, channel, amount_centavos, num_ref, expiration_seconds, expires_at)
           VALUES ($1, $2, $3, 'qr', 5000, '100001', 600, $4)`,
          [m.merchantId, contributionIds[0], ba1, futureIso(600)],
        ),
      (err) => err.code === "23514",
    );

    await tx.query("SELECT * FROM app.activate_bank_account($1::uuid)", [ba1]);
    const merchCheck = await tx.query("SELECT status FROM app.merchant WHERE id = $1", [m.merchantId]);
    assert.equal(merchCheck.rows[0].status, "active");

    const r2 = await tx.query(
      `INSERT INTO app.merchant_bank_account (merchant_id, pey_bank_account_id, alias, clabe_last4, is_test_account)
       VALUES ($1, $2, 'Cuenta 2', '2222', true) RETURNING id`,
      [m.merchantId, `ba2_${suffix()}`],
    );
    ba2 = r2.rows[0].id;
    await tx.query("SELECT * FROM app.activate_bank_account($1::uuid)", [ba2]);

    const accounts = await tx.query(
      "SELECT id, status FROM app.merchant_bank_account WHERE merchant_id = $1 ORDER BY clabe_last4",
      [m.merchantId],
    );
    assert.equal(accounts.rows[0].status, "inactive");
    assert.equal(accounts.rows[1].status, "active");
  });
});

test("T5: one live payment_request per contribution, unique live num_ref, and expiration >= 360 (600 standard)", async () => {
  const m = await createTestMerchant();
  const { contributionIds } = await createStandardPurchaseWithSplits({
    userId: m.userId,
    merchantId: m.merchantId,
    memberId: m.ownerMemberId,
    totalCentavos: 8000n,
    parts: [4000n, 4000n],
  });

  // expiration_seconds = 300 must fail CHECK
  await assert.rejects(
    runAsTenant(m.userId, m.merchantId, async (tx) => {
      await tx.query(
        `INSERT INTO app.payment_request
           (merchant_id, contribution_id, bank_account_id, channel, amount_centavos, num_ref, expiration_seconds, expires_at)
         VALUES ($1, $2, $3, 'qr', 4000, '123456', 300, $4)`,
        [m.merchantId, contributionIds[0], m.bankAccountId, futureIso(300)],
      );
    }),
    (err) => err.code === "23514",
  );

  // Valid 600 s request
  await createAndMarkRequested({
    userId: m.userId,
    merchantId: m.merchantId,
    contributionId: contributionIds[0],
    bankAccountId: m.bankAccountId,
    amountCentavos: 4000n,
    numRef: "777001",
  });

  // Second live request on same contribution rejected
  await assert.rejects(
    runAsTenant(m.userId, m.merchantId, async (tx) => {
      await tx.query(
        `INSERT INTO app.payment_request
           (merchant_id, contribution_id, bank_account_id, channel, amount_centavos, num_ref, expiration_seconds, expires_at)
         VALUES ($1, $2, $3, 'qr', 4000, '777002', 600, $4)`,
        [m.merchantId, contributionIds[0], m.bankAccountId, futureIso(600)],
      );
    }),
    (err) => err.code === "23505",
  );

  // Duplicate live num_ref within same merchant rejected
  await assert.rejects(
    runAsTenant(m.userId, m.merchantId, async (tx) => {
      await tx.query(
        `INSERT INTO app.payment_request
           (merchant_id, contribution_id, bank_account_id, channel, amount_centavos, num_ref, expiration_seconds, expires_at)
         VALUES ($1, $2, $3, 'qr', 4000, '777001', 600, $4)`,
        [m.merchantId, contributionIds[1], m.bankAccountId, futureIso(600)],
      );
    }),
    (err) => err.code === "23505",
  );
});

test("T6: purchase_status has no COVERED and invalid state transitions are rejected", async () => {
  const enumRes = await ownerPool.query(
    `SELECT e.enumlabel
     FROM pg_enum e
     JOIN pg_type t ON t.oid = e.enumtypid
     JOIN pg_namespace n ON n.oid = t.typnamespace
     WHERE n.nspname = 'app' AND t.typname = 'purchase_status'`,
  );
  const labels = enumRes.rows.map((r) => r.enumlabel);
  assert.ok(!labels.includes("COVERED"));
  assert.ok(!labels.includes("covered"));
  assert.deepEqual(labels, ["open", "partial", "paid", "delivered", "cancelled", "expired", "review"]);

  const m = await createTestMerchant();
  const { purchaseId } = await createStandardPurchaseWithSplits({
    userId: m.userId,
    merchantId: m.merchantId,
    memberId: m.ownerMemberId,
    totalCentavos: 3000n,
    parts: [3000n],
  });

  // Cannot deliver an open purchase
  await assert.rejects(
    runAsTenant(m.userId, m.merchantId, async (tx) => {
      await tx.query("SELECT * FROM app.register_delivery($1::uuid, 'x')", [purchaseId]);
    }),
    (err) => err.code === "23514",
  );

  // Even owner SQL cannot force invalid transition open -> delivered
  await assert.rejects(
    ownerPool.query("UPDATE app.purchase SET status = 'delivered' WHERE id = $1", [purchaseId]),
    (err) => err.code === "23514",
  );
});

test("T7 & T8: split 12000 = 3x4000 progresses open -> partial -> paid, dedupes webhook_id & transactionId, and updates v_purchase_progress", async () => {
  const m = await createTestMerchant();
  const { purchaseId, contributionIds } = await createStandardPurchaseWithSplits({
    userId: m.userId,
    merchantId: m.merchantId,
    memberId: m.ownerMemberId,
    totalCentavos: 12000n,
    parts: [4000n, 4000n, 4000n],
  });

  const req1 = await createAndMarkRequested({
    userId: m.userId,
    merchantId: m.merchantId,
    contributionId: contributionIds[0],
    bankAccountId: m.bankAccountId,
    amountCentavos: 4000n,
    numRef: "100011",
  });
  const req2 = await createAndMarkRequested({
    userId: m.userId,
    merchantId: m.merchantId,
    contributionId: contributionIds[1],
    bankAccountId: m.bankAccountId,
    amountCentavos: 4000n,
    numRef: "100012",
  });
  const req3 = await createAndMarkRequested({
    userId: m.userId,
    merchantId: m.merchantId,
    contributionId: contributionIds[2],
    bankAccountId: m.bankAccountId,
    amountCentavos: 4000n,
    numRef: "100013",
  });

  const wh1 = `wh_${suffix()}`;
  const tx1 = `tx_${suffix()}`;

  // 1st contribution paid => partial (4000 confirmed, 8000 remaining)
  const r1 = await systemPool.query(
    `SELECT * FROM app.apply_payment_event($1, 'payment.paid', $2, $3, 4000, '100011', $4, '{"ok":true}'::jsonb)`,
    [wh1, req1.peyResourceId, tx1, m.peyBankAccountId],
  );
  assert.equal(r1.rows[0].webhook_status, "processed");
  assert.equal(r1.rows[0].classification, "applied");
  assert.equal(r1.rows[0].purchase_status, "partial");

  // Duplicate webhook_id => duplicate, no double count
  const rDupWh = await systemPool.query(
    `SELECT * FROM app.apply_payment_event($1, 'payment.paid', $2, $3, 4000, '100011', $4)`,
    [wh1, req1.peyResourceId, tx1, m.peyBankAccountId],
  );
  assert.equal(rDupWh.rows[0].webhook_status, "duplicate");

  // Different webhook_id with SAME pey_transaction_id => duplicate, no double count
  const rDupTx = await systemPool.query(
    `SELECT * FROM app.apply_payment_event($1, 'payment.paid', $2, $3, 4000, '100011', $4)`,
    [`wh_${suffix()}`, req1.peyResourceId, tx1, m.peyBankAccountId],
  );
  assert.equal(rDupTx.rows[0].webhook_status, "duplicate");

  // 2nd contribution paid => still partial (8000 confirmed, 4000 remaining)
  const r2 = await systemPool.query(
    `SELECT * FROM app.apply_payment_event($1, 'payment.paid', $2, $3, 4000, '100012', $4)`,
    [`wh_${suffix()}`, req2.peyResourceId, `tx_${suffix()}`, m.peyBankAccountId],
  );
  assert.equal(r2.rows[0].purchase_status, "partial");

  await runAsTenant(m.userId, m.merchantId, async (tx) => {
    const vRes = await tx.query("SELECT * FROM app.v_purchase_progress WHERE purchase_id = $1", [purchaseId]);
    assert.equal(vRes.rows[0].status, "partial");
    assert.equal(BigInt(vRes.rows[0].confirmed_centavos), 8000n);
    assert.equal(BigInt(vRes.rows[0].remaining_centavos), 4000n);
  });

  // 3rd contribution paid => paid (12000 confirmed, 0 remaining)
  const r3 = await systemPool.query(
    `SELECT * FROM app.apply_payment_event($1, 'payment.paid', $2, $3, 4000, '100013', $4)`,
    [`wh_${suffix()}`, req3.peyResourceId, `tx_${suffix()}`, m.peyBankAccountId],
  );
  assert.equal(r3.rows[0].purchase_status, "paid");

  await runAsTenant(m.userId, m.merchantId, async (tx) => {
    const vRes = await tx.query("SELECT * FROM app.v_purchase_progress WHERE purchase_id = $1", [purchaseId]);
    assert.equal(vRes.rows[0].status, "paid");
    assert.equal(BigInt(vRes.rows[0].confirmed_centavos), 12000n);
    assert.equal(BigInt(vRes.rows[0].remaining_centavos), 0n);
  });
});

test("T9: second real payment on same QR goes to excess review while purchase remains paid (RN-03/RN-05)", async () => {
  const m = await createTestMerchant();
  const { purchaseId, contributionIds } = await createStandardPurchaseWithSplits({
    userId: m.userId,
    merchantId: m.merchantId,
    memberId: m.ownerMemberId,
    totalCentavos: 4000n,
    parts: [4000n],
  });
  const req = await createAndMarkRequested({
    userId: m.userId,
    merchantId: m.merchantId,
    contributionId: contributionIds[0],
    bankAccountId: m.bankAccountId,
    amountCentavos: 4000n,
    numRef: "200001",
  });

  await systemPool.query(
    `SELECT * FROM app.apply_payment_event($1, 'payment.paid', $2, $3, 4000, '200001', $4)`,
    [`wh_${suffix()}`, req.peyResourceId, `tx_${suffix()}`, m.peyBankAccountId],
  );

  // Second payment with NEW transactionId on same pey_resource_id
  const rExcess = await systemPool.query(
    `SELECT * FROM app.apply_payment_event($1, 'payment.paid', $2, $3, 4000, '200001', $4)`,
    [`wh_${suffix()}`, req.peyResourceId, `tx_${suffix()}`, m.peyBankAccountId],
  );
  assert.equal(rExcess.rows[0].classification, "excess");
  assert.equal(rExcess.rows[0].purchase_status, "paid");

  await runAsTenant(m.userId, m.merchantId, async (tx) => {
    const rq = await tx.query("SELECT * FROM app.v_review_queue WHERE purchase_id = $1 AND reason = 'excess_payment'", [
      purchaseId,
    ]);
    assert.equal(rq.rowCount, 1);
    assert.equal(rq.rows[0].status, "open");
  });
});

test("T10: discrepancy (wrong amount) opens review case without marking purchase paid", async () => {
  const m = await createTestMerchant();
  const { purchaseId, contributionIds } = await createStandardPurchaseWithSplits({
    userId: m.userId,
    merchantId: m.merchantId,
    memberId: m.ownerMemberId,
    totalCentavos: 5000n,
    parts: [5000n],
  });
  const req = await createAndMarkRequested({
    userId: m.userId,
    merchantId: m.merchantId,
    contributionId: contributionIds[0],
    bankAccountId: m.bankAccountId,
    amountCentavos: 5000n,
    numRef: "300001",
  });

  const res = await systemPool.query(
    `SELECT * FROM app.apply_payment_event($1, 'payment.paid', $2, $3, 4500, '300001', $4)`,
    [`wh_${suffix()}`, req.peyResourceId, `tx_${suffix()}`, m.peyBankAccountId],
  );
  assert.equal(res.rows[0].classification, "discrepancy");
  assert.equal(res.rows[0].purchase_status, "open");

  await runAsTenant(m.userId, m.merchantId, async (tx) => {
    const rq = await tx.query("SELECT * FROM app.v_review_queue WHERE purchase_id = $1 AND reason = 'discrepancy'", [
      purchaseId,
    ]);
    assert.equal(rq.rowCount, 1);
  });
});

test("T11: late exact payment on expired request accepted (RN-23); closed purchase stays closed & goes to review; partial cancel moves to review (RN-26)", async () => {
  const m = await createTestMerchant();

  // Case A: request expired via expire_due, purchase still open => late exact payment accepted
  const pA = await createStandardPurchaseWithSplits({
    userId: m.userId,
    merchantId: m.merchantId,
    memberId: m.ownerMemberId,
    totalCentavos: 4000n,
    parts: [4000n],
    expiresAt: futureIso(7200),
  });
  const pastIso = new Date(Date.now() - 60_000).toISOString();
  const reqA = await createAndMarkRequested({
    userId: m.userId,
    merchantId: m.merchantId,
    contributionId: pA.contributionIds[0],
    bankAccountId: m.bankAccountId,
    amountCentavos: 4000n,
    numRef: "400001",
    expiresAt: pastIso,
  });

  await systemPool.query("SELECT * FROM app.expire_due(now())");
  const lateRes = await systemPool.query(
    `SELECT * FROM app.apply_payment_event($1, 'payment.paid', $2, $3, 4000, '400001', $4)`,
    [`wh_${suffix()}`, reqA.peyResourceId, `tx_${suffix()}`, m.peyBankAccountId],
  );
  assert.equal(lateRes.rows[0].classification, "applied");
  assert.equal(lateRes.rows[0].purchase_status, "paid");

  // Case B: cancelled purchase does not reopen when webhook arrives
  const pB = await createStandardPurchaseWithSplits({
    userId: m.userId,
    merchantId: m.merchantId,
    memberId: m.ownerMemberId,
    totalCentavos: 4000n,
    parts: [4000n],
  });
  const reqB = await createAndMarkRequested({
    userId: m.userId,
    merchantId: m.merchantId,
    contributionId: pB.contributionIds[0],
    bankAccountId: m.bankAccountId,
    amountCentavos: 4000n,
    numRef: "400002",
  });
  await runAsTenant(m.userId, m.merchantId, async (tx) => {
    const cancelRes = await tx.query("SELECT * FROM app.cancel_purchase($1::uuid, 'cliente desistio')", [
      pB.purchaseId,
    ]);
    assert.equal(cancelRes.rows[0].status, "cancelled");
  });
  const orphanClosedRes = await systemPool.query(
    `SELECT * FROM app.apply_payment_event($1, 'payment.paid', $2, $3, 4000, '400002', $4)`,
    [`wh_${suffix()}`, reqB.peyResourceId, `tx_${suffix()}`, m.peyBankAccountId],
  );
  assert.equal(orphanClosedRes.rows[0].classification, "orphan");
  assert.equal(orphanClosedRes.rows[0].purchase_status, "cancelled");

  // Case C: cancelling partial purchase moves to review (RN-26)
  const pC = await createStandardPurchaseWithSplits({
    userId: m.userId,
    merchantId: m.merchantId,
    memberId: m.ownerMemberId,
    totalCentavos: 8000n,
    parts: [4000n, 4000n],
  });
  const reqC = await createAndMarkRequested({
    userId: m.userId,
    merchantId: m.merchantId,
    contributionId: pC.contributionIds[0],
    bankAccountId: m.bankAccountId,
    amountCentavos: 4000n,
    numRef: "400003",
  });
  await systemPool.query(
    `SELECT * FROM app.apply_payment_event($1, 'payment.paid', $2, $3, 4000, '400003', $4)`,
    [`wh_${suffix()}`, reqC.peyResourceId, `tx_${suffix()}`, m.peyBankAccountId],
  );
  await runAsTenant(m.userId, m.merchantId, async (tx) => {
    const cancelPartial = await tx.query("SELECT * FROM app.cancel_purchase($1::uuid, 'cierre parcial')", [
      pC.purchaseId,
    ]);
    assert.equal(cancelPartial.rows[0].status, "review");
    assert.ok(cancelPartial.rows[0].review_case_id);
  });
});

test("T12: register_delivery requires paid and is idempotent on repeat", async () => {
  const m = await createTestMerchant();
  const { purchaseId, contributionIds } = await createStandardPurchaseWithSplits({
    userId: m.userId,
    merchantId: m.merchantId,
    memberId: m.ownerMemberId,
    totalCentavos: 3000n,
    parts: [3000n],
  });
  const req = await createAndMarkRequested({
    userId: m.userId,
    merchantId: m.merchantId,
    contributionId: contributionIds[0],
    bankAccountId: m.bankAccountId,
    amountCentavos: 3000n,
    numRef: "500001",
  });

  await systemPool.query(
    `SELECT * FROM app.apply_payment_event($1, 'payment.paid', $2, $3, 3000, '500001', $4)`,
    [`wh_${suffix()}`, req.peyResourceId, `tx_${suffix()}`, m.peyBankAccountId],
  );

  await runAsTenant(m.userId, m.merchantId, async (tx) => {
    const d1 = await tx.query("SELECT * FROM app.register_delivery($1::uuid, 'entregado en mostrador')", [purchaseId]);
    assert.equal(d1.rows[0].status, "delivered");
    assert.equal(d1.rows[0].created, true);

    const d2 = await tx.query("SELECT * FROM app.register_delivery($1::uuid, 'reintento')", [purchaseId]);
    assert.equal(d2.rows[0].status, "delivered");
    assert.equal(d2.rows[0].created, false);
    assert.equal(d2.rows[0].delivery_id, d1.rows[0].delivery_id);
  });
});

test("T13: solidary unit created on paid solidary purchase and redeemed once only", async () => {
  const m = await createTestMerchant();
  const { purchaseId, contributionIds } = await createStandardPurchaseWithSplits({
    userId: m.userId,
    merchantId: m.merchantId,
    memberId: m.ownerMemberId,
    totalCentavos: 3500n,
    parts: [3500n],
    kind: "solidary",
  });
  const req = await createAndMarkRequested({
    userId: m.userId,
    merchantId: m.merchantId,
    contributionId: contributionIds[0],
    bankAccountId: m.bankAccountId,
    amountCentavos: 3500n,
    numRef: "600001",
  });

  await systemPool.query(
    `SELECT * FROM app.apply_payment_event($1, 'payment.paid', $2, $3, 3500, '600001', $4)`,
    [`wh_${suffix()}`, req.peyResourceId, `tx_${suffix()}`, m.peyBankAccountId],
  );

  await runAsTenant(m.userId, m.merchantId, async (tx) => {
    const uRes = await tx.query("SELECT code, status FROM app.solidary_unit WHERE purchase_id = $1", [purchaseId]);
    assert.equal(uRes.rowCount, 1);
    assert.equal(uRes.rows[0].status, "available");
    const code = uRes.rows[0].code;

    const r1 = await tx.query("SELECT * FROM app.redeem_unit($1)", [code]);
    assert.equal(r1.rows[0].status, "redeemed");

    await assert.rejects(tx.query("SELECT * FROM app.redeem_unit($1)", [code]), (err) => err.code === "23514");
  });
});

test("T14: generate_installments creates 1 purchase + 1 contribution (0 payment_requests) and is idempotent", async () => {
  const m = await createTestMerchant();
  const targetDate = "2031-05-15";

  const subscriptionId = await runAsTenant(m.userId, m.merchantId, async (tx) => {
    const p = await tx.query(
      `INSERT INTO app.person (merchant_id, display_name, phone_e164)
       VALUES ($1, 'Alumno Prueba', $2) RETURNING id`,
      [m.merchantId, `+5255${Math.floor(10000000 + Math.random() * 89999999)}`],
    );
    const plan = await tx.query(
      `INSERT INTO app.plan (merchant_id, name, amount_centavos, billing_day)
       VALUES ($1, 'Mensualidad Mayo', 25000, 15) RETURNING id`,
      [m.merchantId],
    );
    const sub = await tx.query(
      `INSERT INTO app.subscription (merchant_id, plan_id, beneficiary_person_id)
       VALUES ($1, $2, $3) RETURNING id`,
      [m.merchantId, plan.rows[0].id, p.rows[0].id],
    );
    return sub.rows[0].id;
  });

  const c1 = await systemPool.query("SELECT app.generate_installments($1::date) AS created_count", [targetDate]);
  assert.ok(c1.rows[0].created_count >= 1);

  const c2 = await systemPool.query("SELECT app.generate_installments($1::date) AS created_count", [targetDate]);
  assert.equal(c2.rows[0].created_count, 0);

  await runAsTenant(m.userId, m.merchantId, async (tx) => {
    const purchases = await tx.query(
      "SELECT id, total_centavos, period_key FROM app.purchase WHERE subscription_id = $1",
      [subscriptionId],
    );
    assert.equal(purchases.rowCount, 1);
    assert.equal(purchases.rows[0].period_key, "2031-05");

    const reqs = await tx.query(
      `SELECT pr.id
       FROM app.payment_request pr
       JOIN app.contribution c ON c.id = pr.contribution_id
       WHERE c.purchase_id = $1`,
      [purchases.rows[0].id],
    );
    assert.equal(reqs.rowCount, 0);
  });
});

test("T15: outbox claim/finish (dead after 8 attempts), unknown request reconciliation list, and webhook payload purge", async () => {
  const m = await createTestMerchant();
  const { contributionIds } = await createStandardPurchaseWithSplits({
    userId: m.userId,
    merchantId: m.merchantId,
    memberId: m.ownerMemberId,
    totalCentavos: 2000n,
    parts: [2000n],
  });

  // mark_request_unknown & list_unknown_requests
  const requestId = await runAsTenant(m.userId, m.merchantId, async (tx) => {
    const pr = await tx.query(
      `INSERT INTO app.payment_request
         (merchant_id, contribution_id, bank_account_id, channel, amount_centavos, num_ref, expiration_seconds, expires_at)
       VALUES ($1, $2, $3, 'qr', 2000, '700001', 600, $4)
       RETURNING id`,
      [m.merchantId, contributionIds[0], m.bankAccountId, futureIso(600)],
    );
    const id = pr.rows[0].id;
    const unk = await tx.query("SELECT * FROM app.mark_request_unknown($1::uuid, 'pey_timeout')", [id]);
    assert.equal(unk.rows[0].status, "creation_unknown");
    return id;
  });

  const listed = await systemPool.query("SELECT id FROM app.list_unknown_requests(0, 100)");
  assert.ok(listed.rows.some((r) => r.id === requestId));

  // Outbox retry -> dead at attempt 8
  const outboxRes = await ownerPool.query(
    `INSERT INTO app.outbox (merchant_id, event_key, topic, payload)
     VALUES ($1, $2, 'unsupported.worker.topic', '{}'::jsonb) RETURNING id`,
    [m.merchantId, `unsupported.worker.topic:${suffix()}`],
  );
  const outboxId = outboxRes.rows[0].id;

  for (let attempt = 1; attempt <= 8; attempt += 1) {
    await ownerPool.query(
      "UPDATE app.outbox SET next_attempt_at = '1970-01-01T00:00:00Z'::timestamptz WHERE id = $1",
      [outboxId],
    );
    const claimed = await systemPool.query("SELECT id FROM app.claim_outbox('worker-test', 10)");
    assert.ok(claimed.rows.some((r) => r.id === outboxId));
    const fin = await systemPool.query("SELECT status, attempts FROM app.finish_outbox($1::uuid, false, 'boom')", [
      outboxId,
    ]);
    assert.equal(fin.rows[0].attempts, attempt);
    assert.equal(fin.rows[0].status, attempt === 8 ? "dead" : "pending");
  }

  // Webhook payload purge
  const oldWhId = `wh_old_${suffix()}`;
  await ownerPool.query(
    `INSERT INTO app.webhook_event (webhook_id, event_type, status, raw_payload, received_at)
     VALUES ($1, 'payment.paid', 'processed', '{"sensitive":false}'::jsonb, now() - interval '35 days')`,
    [oldWhId],
  );
  const purgeRes = await systemPool.query("SELECT app.purge_webhook_payloads(30) AS purged");
  assert.ok(purgeRes.rows[0].purged >= 1);

  const checkPurge = await ownerPool.query(
    "SELECT raw_payload, payload_purged_at FROM app.webhook_event WHERE webhook_id = $1",
    [oldWhId],
  );
  assert.equal(checkPurge.rows[0].raw_payload, null);
  assert.ok(checkPurge.rows[0].payload_purged_at);
});

test("T16: audit hash chain verification, review resolution permissions, and person anonymization preserving finances", async () => {
  const m = await createTestMerchant();
  const admin = await addMember(m.userId, m.merchantId, "admin");
  const staff = await addMember(m.userId, m.merchantId, "staff");

  const personId = await runAsTenant(m.userId, m.merchantId, async (tx) => {
    const p = await tx.query(
      `INSERT INTO app.person (merchant_id, display_name, phone_e164, email)
       VALUES ($1, 'Maria Perez', $2, 'maria@example.test') RETURNING id`,
      [m.merchantId, `+5255${Math.floor(10000000 + Math.random() * 89999999)}`],
    );
    await tx.query(
      `INSERT INTO app.consent (merchant_id, person_id, purpose, channel, policy_version)
       VALUES ($1, $2, 'codi_push', 'payer_link', 'v1')`,
      [m.merchantId, p.rows[0].id],
    );
    return p.rows[0].id;
  });

  // Create purchase & discrepancy to open a review case
  const { purchaseId, contributionIds } = await createStandardPurchaseWithSplits({
    userId: m.userId,
    merchantId: m.merchantId,
    memberId: m.ownerMemberId,
    totalCentavos: 3000n,
    parts: [3000n],
  });
  await runAsTenant(m.userId, m.merchantId, async (tx) => {
    await tx.query("UPDATE app.contribution SET payer_person_id = $1 WHERE id = $2", [personId, contributionIds[0]]);
  });
  const req = await createAndMarkRequested({
    userId: m.userId,
    merchantId: m.merchantId,
    contributionId: contributionIds[0],
    bankAccountId: m.bankAccountId,
    amountCentavos: 3000n,
    numRef: "800001",
  });
  await systemPool.query(
    `SELECT * FROM app.apply_payment_event($1, 'payment.paid', $2, $3, 2900, '800001', $4)`,
    [`wh_${suffix()}`, req.peyResourceId, `tx_${suffix()}`, m.peyBankAccountId],
  );

  // Staff cannot resolve review or anonymize person; admin can
  let reviewCaseId;
  await runAsTenant(staff.userId, m.merchantId, async (tx) => {
    const rq = await tx.query("SELECT review_case_id FROM app.v_review_queue WHERE purchase_id = $1", [purchaseId]);
    reviewCaseId = rq.rows[0].review_case_id;

    await assertRejectsInTx(
      tx,
      () => tx.query("SELECT * FROM app.resolve_review($1::uuid, 'ignored'::app.review_resolution, 'no')", [reviewCaseId]),
      (err) => err.code === "42501",
    );
    await assertRejectsInTx(
      tx,
      () => tx.query("SELECT * FROM app.anonymize_person($1::uuid)", [personId]),
      (err) => err.code === "42501",
    );
  });

  await runAsTenant(admin.userId, m.merchantId, async (tx) => {
    const resolved = await tx.query(
      "SELECT * FROM app.resolve_review($1::uuid, 'refund_offline'::app.review_resolution, 'devuelto por banco')",
      [reviewCaseId],
    );
    assert.equal(resolved.rows[0].status, "resolved");

    const anon = await tx.query("SELECT * FROM app.anonymize_person($1::uuid)", [personId]);
    assert.equal(anon.rows[0].phone_e164, null);
    assert.equal(anon.rows[0].email, null);
    assert.ok(anon.rows[0].anonymized_at);

    // Consent revoked, contribution & purchase preserved
    const activeConsent = await tx.query(
      "SELECT id FROM app.consent WHERE person_id = $1 AND revoked_at IS NULL",
      [personId],
    );
    assert.equal(activeConsent.rowCount, 0);
    const contribPreserved = await tx.query("SELECT amount_centavos FROM app.contribution WHERE id = $1", [
      contributionIds[0],
    ]);
    assert.equal(BigInt(contribPreserved.rows[0].amount_centavos), 3000n);
  });

  // Verify audit hash chain and immutability
  await runAsTenant(m.userId, m.merchantId, async (tx) => {
    const chain = await tx.query("SELECT * FROM app.verify_audit_chain($1::uuid)", [m.merchantId]);
    assert.equal(chain.rows[0].valid, true);
    assert.ok(Number(chain.rows[0].total_events) >= 5);
    assert.equal(chain.rows[0].broken_seq, null);
  });

  await assert.rejects(
    ownerPool.query("UPDATE app.audit_event SET action = 'tampered' WHERE merchant_id = $1", [m.merchantId]),
    (err) => err.code === "42501",
  );
  await assert.rejects(
    ownerPool.query("DELETE FROM app.audit_event WHERE merchant_id = $1", [m.merchantId]),
    (err) => err.code === "42501",
  );
});

test("T17: Prisma withTenant helper enforces RLS isolation across merchants", async () => {
  const mA = await createTestMerchant();
  const mB = await createTestMerchant();

  const created = await withTenant({ userId: mA.userId, merchantId: mA.merchantId }, async (tx) => {
    return tx.product.create({
      data: {
        merchantId: mA.merchantId,
        name: "Producto Prisma A",
        priceCentavos: 4500n,
      },
    });
  });
  assert.equal(created.priceCentavos, 4500n);

  const visibleInB = await withTenant({ userId: mB.userId, merchantId: mB.merchantId }, async (tx) => {
    return tx.product.findMany({
      where: { id: created.id },
    });
  });
  assert.equal(visibleInB.length, 0);
});
