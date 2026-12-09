import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { Pool } from "pg";

const BASE_URL = process.env.APP_BASE_URL ?? "http://127.0.0.1:3000";
const appUrl = process.env.DATABASE_URL;
assert.ok(appUrl, "DATABASE_URL is required for E2E role-RLS tests");

const appPool = new Pool({ connectionString: appUrl, max: 4 });

function tag() {
  return crypto.randomUUID().slice(0, 8);
}

async function api(path, { method = "GET", token, cookie, merchantId, body } = {}) {
  const headers = {};
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  if (cookie) {
    headers.Cookie = cookie;
  }
  if (merchantId) {
    headers["X-Merchant-Id"] = merchantId;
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
  let json = null;
  if (text) {
    json = JSON.parse(text);
  }
  return { status: res.status, headers: res.headers, body: json };
}

async function signIn(authSubject, displayName, email) {
  const res = await api("/api/v1/auth/session", {
    method: "POST",
    body: {
      auth_subject: authSubject,
      display_name: displayName,
      email: email ?? null,
    },
  });
  assert.equal(res.status, 200);
  const setCookie = res.headers.get("set-cookie");
  assert.ok(setCookie, "Expected Set-Cookie header");
  const cookiePair = setCookie.split(";")[0];
  return { ...res.body, cookie: cookiePair };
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

test("Auth boundary: unauthenticated and tampered tokens fail with RFC 9457; Bearer and HttpOnly cookie work", async () => {
  const unauth = await api("/api/v1/auth/me");
  assert.equal(unauth.status, 401);
  assert.equal(unauth.headers.get("content-type"), "application/problem+json");
  assert.equal(unauth.body.code, "UNAUTHORIZED");
  assert.ok(unauth.body.trace_id);

  const tampered = await api("/api/v1/auth/me", { token: "invalid.jwt.token" });
  assert.equal(tampered.status, 401);
  assert.equal(tampered.body.code, "UNAUTHORIZED");

  const t = tag();
  const session = await signIn(`e2e_auth_${t}`, `User ${t}`, `user_${t}@example.test`);
  assert.ok(session.cookie.includes("notzara_session="));

  const meBearer = await api("/api/v1/auth/me", { token: session.token });
  assert.equal(meBearer.status, 200);
  assert.equal(meBearer.body.user.auth_subject, `e2e_auth_${t}`);

  const meCookie = await api("/api/v1/auth/me", { cookie: session.cookie });
  assert.equal(meCookie.status, 200);
  assert.equal(meCookie.body.user.id, session.user.id);
});

test("CU-01, CU-14, CU-20 E2E: merchant lifecycle, team roles, bank account activation, and RN-16 enforcement", async () => {
  const t = tag();
  const ownerSession = await signIn(`e2e_owner_${t}`, `Owner ${t}`, `owner_${t}@example.test`);

  // CU-01: create merchant (starts incomplete, owner membership)
  const createdMerch = await api("/api/v1/merchants", {
    method: "POST",
    token: ownerSession.token,
    body: { name: `Tienda ${t}`, timezone: "America/Mexico_City" },
  });
  assert.equal(createdMerch.status, 201);
  assert.equal(createdMerch.body.merchant.status, "incomplete");
  const merchantId = createdMerch.body.merchant.id;

  const myMerchants = await api("/api/v1/merchants", { token: ownerSession.token });
  assert.equal(myMerchants.status, 200);
  assert.ok(myMerchants.body.items.some((m) => m.merchant_id === merchantId && m.role === "owner"));

  const updatedMerch = await api("/api/v1/merchants/current", {
    method: "PATCH",
    token: ownerSession.token,
    merchantId,
    body: { name: `Tienda Renovada ${t}` },
  });
  assert.equal(updatedMerch.status, 200);
  assert.equal(updatedMerch.body.name, `Tienda Renovada ${t}`);

  // CU-14: owner adds admin and staff
  const addAdmin = await api("/api/v1/members", {
    method: "POST",
    token: ownerSession.token,
    merchantId,
    body: {
      auth_subject: `e2e_admin_${t}`,
      display_name: `Admin ${t}`,
      email: `admin_${t}@example.test`,
      role: "admin",
    },
  });
  assert.equal(addAdmin.status, 201);
  assert.equal(addAdmin.body.role, "admin");

  const addStaff = await api("/api/v1/members", {
    method: "POST",
    token: ownerSession.token,
    merchantId,
    body: {
      auth_subject: `e2e_staff_${t}`,
      display_name: `Staff ${t}`,
      email: `staff_${t}@example.test`,
      role: "staff",
    },
  });
  assert.equal(addStaff.status, 201);
  assert.equal(addStaff.body.role, "staff");

  const teamList = await api("/api/v1/members", { token: ownerSession.token, merchantId });
  assert.equal(teamList.status, 200);
  assert.equal(teamList.body.items.length, 3);

  // Cannot demote or revoke the last active owner
  const ownerMember = teamList.body.items.find((m) => m.role === "owner");
  const demoteLastOwner = await api(`/api/v1/members/${ownerMember.id}`, {
    method: "PATCH",
    token: ownerSession.token,
    merchantId,
    body: { role: "admin" },
  });
  assert.equal(demoteLastOwner.status, 409);
  assert.equal(demoteLastOwner.body.code, "LAST_OWNER_REQUIRED");

  // CU-20: owner registers pending test bank account -> RN-16 blocks payment_request while pending
  const ba1Res = await api("/api/v1/bank-accounts", {
    method: "POST",
    token: ownerSession.token,
    merchantId,
    body: {
      alias: "Cuenta prueba 1",
      provider_account_id: `pey_acc1_${t}`,
      clabe_last4: "4321",
      is_test_account: true,
    },
  });
  assert.equal(ba1Res.status, 201);
  assert.equal(ba1Res.body.status, "pending");
  assert.equal(ba1Res.body.is_test_account, true);
  assert.equal("pey_bank_account_id" in ba1Res.body, false);
  const ba1Id = ba1Res.body.id;

  // Verify RN-16 at DB guard level while account is pending
  await runAsTenant(ownerSession.user.id, merchantId, async (tx) => {
    const pur = await tx.query(
      `INSERT INTO app.purchase (merchant_id, total_centavos, concept, expires_at)
       VALUES ($1, 100, 'Prueba RN-16', now() + interval '1 hour') RETURNING id`,
      [merchantId],
    );
    const con = await tx.query(
      `INSERT INTO app.contribution (merchant_id, purchase_id, sequence_no, amount_centavos, concept)
       VALUES ($1, $2, 1, 100, 'Parte 1') RETURNING id`,
      [merchantId, pur.rows[0].id],
    );
    await assert.rejects(
      tx.query(
        `INSERT INTO app.payment_request (merchant_id, contribution_id, bank_account_id, channel, amount_centavos, num_ref, expiration_seconds, expires_at)
         VALUES ($1, $2, $3, 'qr', 100, '900001', 600, now() + interval '10 minutes')`,
        [merchantId, con.rows[0].id, ba1Id],
      ),
      (err) => err.code === "23514",
    );
  });

  // Activate bank account -> status active & merchant becomes active
  const act1 = await api(`/api/v1/bank-accounts/${ba1Id}/activate`, {
    method: "POST",
    token: ownerSession.token,
    merchantId,
  });
  assert.equal(act1.status, 200);
  assert.equal(act1.body.status, "active");

  const merchActive = await api("/api/v1/merchants/current", {
    token: ownerSession.token,
    merchantId,
  });
  assert.equal(merchActive.status, 200);
  assert.equal(merchActive.body.status, "active");

  // Register second account, rename, activate (deactivates first), then deactivate
  const ba2Res = await api("/api/v1/bank-accounts", {
    method: "POST",
    token: ownerSession.token,
    merchantId,
    body: {
      alias: "Cuenta prueba 2",
      provider_account_id: `pey_acc2_${t}`,
      clabe_last4: "8765",
      is_test_account: true,
    },
  });
  assert.equal(ba2Res.status, 201);
  const ba2Id = ba2Res.body.id;

  const renamed = await api(`/api/v1/bank-accounts/${ba2Id}`, {
    method: "PATCH",
    token: ownerSession.token,
    merchantId,
    body: { alias: "Cuenta prueba 2 renovada" },
  });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.body.alias, "Cuenta prueba 2 renovada");

  const act2 = await api(`/api/v1/bank-accounts/${ba2Id}/activate`, {
    method: "POST",
    token: ownerSession.token,
    merchantId,
  });
  assert.equal(act2.status, 200);
  assert.equal(act2.body.status, "active");

  const listBa = await api("/api/v1/bank-accounts", { token: ownerSession.token, merchantId });
  assert.equal(listBa.status, 200);
  assert.equal(listBa.body.items.find((a) => a.id === ba1Id).status, "inactive");
  assert.equal(listBa.body.items.find((a) => a.id === ba2Id).status, "active");

  const deact2 = await api(`/api/v1/bank-accounts/${ba2Id}/deactivate`, {
    method: "POST",
    token: ownerSession.token,
    merchantId,
  });
  assert.equal(deact2.status, 200);
  assert.equal(deact2.body.status, "inactive");

  // Audit chain remains valid after all operations
  await runAsTenant(ownerSession.user.id, merchantId, async (tx) => {
    const chain = await tx.query("SELECT * FROM app.verify_audit_chain($1::uuid)", [merchantId]);
    assert.equal(chain.rows[0].valid, true);
  });
});

test("Roles & cross-tenant isolation: admin/staff restricted by RLS and cross-tenant requests rejected", async () => {
  const t = tag();
  const ownerA = await signIn(`e2e_ownerA_${t}`, `OwnerA ${t}`);
  const ownerB = await signIn(`e2e_ownerB_${t}`, `OwnerB ${t}`);

  const merchA = (
    await api("/api/v1/merchants", {
      method: "POST",
      token: ownerA.token,
      body: { name: `Comercio A ${t}` },
    })
  ).body.merchant.id;

  const merchB = (
    await api("/api/v1/merchants", {
      method: "POST",
      token: ownerB.token,
      body: { name: `Comercio B ${t}` },
    })
  ).body.merchant.id;

  // Add admin & staff to Merchant A
  const adminA = await api("/api/v1/members", {
    method: "POST",
    token: ownerA.token,
    merchantId: merchA,
    body: { auth_subject: `e2e_adminA_${t}`, display_name: "Admin A", role: "admin" },
  });
  assert.equal(adminA.status, 201);

  const staffA = await api("/api/v1/members", {
    method: "POST",
    token: ownerA.token,
    merchantId: merchA,
    body: { auth_subject: `e2e_staffA_${t}`, display_name: "Staff A", role: "staff" },
  });
  assert.equal(staffA.status, 201);

  const baA = await api("/api/v1/bank-accounts", {
    method: "POST",
    token: ownerA.token,
    merchantId: merchA,
    body: {
      alias: "Cuenta A",
      provider_account_id: `pey_A_${t}`,
      clabe_last4: "1010",
      is_test_account: true,
    },
  });
  assert.equal(baA.status, 201);

  const adminASession = await signIn(`e2e_adminA_${t}`, "Admin A");
  const staffASession = await signIn(`e2e_staffA_${t}`, "Staff A");

  // Admin & staff cannot add members or register/activate bank accounts (403 via RLS)
  const adminAddMember = await api("/api/v1/members", {
    method: "POST",
    token: adminASession.token,
    merchantId: merchA,
    body: { auth_subject: `e2e_extra_${t}`, display_name: "Extra", role: "staff" },
  });
  assert.equal(adminAddMember.status, 403);

  const adminAddBank = await api("/api/v1/bank-accounts", {
    method: "POST",
    token: adminASession.token,
    merchantId: merchA,
    body: {
      alias: "Prohibida",
      provider_account_id: `pey_no_${t}`,
      clabe_last4: "9999",
    },
  });
  assert.equal(adminAddBank.status, 403);

  const staffUpdateMerch = await api("/api/v1/merchants/current", {
    method: "PATCH",
    token: staffASession.token,
    merchantId: merchA,
    body: { name: "Staff Rename" },
  });
  assert.equal(staffUpdateMerch.status, 403);

  // Staff blocked by PostgreSQL RLS from updating merchant directly, creating plans, or resolving reviews
  await runAsTenant(staffASession.user.id, merchA, async (tx) => {
    const directMerchUpdate = await tx.query(
      "UPDATE app.merchant SET name = 'Staff SQL Bypass' WHERE id = $1",
      [merchA],
    );
    assert.equal(directMerchUpdate.rowCount, 0);

    await tx.query("SAVEPOINT sp_staff_plan");
    await assert.rejects(
      tx.query("INSERT INTO app.plan (merchant_id, name, amount_centavos, billing_day) VALUES ($1, 'Plan X', 1000, 5)", [
        merchA,
      ]),
      (err) => err.code === "42501",
    );
    await tx.query("ROLLBACK TO SAVEPOINT sp_staff_plan");
  });

  // Cross-tenant rejection: Owner B using X-Merchant-Id of Merchant A -> 403
  const crossTenantMerch = await api("/api/v1/merchants/current", {
    token: ownerB.token,
    merchantId: merchA,
  });
  assert.equal(crossTenantMerch.status, 403);

  // Owner B referencing Merchant A's memberId or bankAccountId under Merchant B -> 404 (no leak)
  const crossMemberPatch = await api(`/api/v1/members/${staffA.body.id}`, {
    method: "PATCH",
    token: ownerB.token,
    merchantId: merchB,
    body: { role: "admin" },
  });
  assert.equal(crossMemberPatch.status, 404);

  const crossBankActivate = await api(`/api/v1/bank-accounts/${baA.body.id}/activate`, {
    method: "POST",
    token: ownerB.token,
    merchantId: merchB,
  });
  assert.equal(crossBankActivate.status, 404);
});

test("Pilot seed verification: pilot merchant is active with active test bank account", async () => {
  const pilotOwner = await signIn("pilot:owner", "Propietario Piloto", "owner@piloto.notzara.local");
  const pilotMerchant = pilotOwner.merchants.find((m) => m.name === "Fonda Notzara Piloto");
  assert.ok(pilotMerchant, "Pilot merchant must exist after running seed");
  assert.equal(pilotMerchant.status, "active");
  assert.equal(pilotMerchant.role, "owner");

  const bankAccounts = await api("/api/v1/bank-accounts", {
    token: pilotOwner.token,
    merchantId: pilotMerchant.merchant_id,
  });
  assert.equal(bankAccounts.status, 200);
  const activeTestAccount = bankAccounts.body.items.find(
    (a) => a.status === "active" && a.is_test_account === true,
  );
  assert.ok(activeTestAccount, "Pilot merchant must have an active bank account marked as test");
});
