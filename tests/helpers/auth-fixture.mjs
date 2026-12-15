import crypto from "node:crypto";
import argon2 from "argon2";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { registerTestPasskey } from "./webauthn-test-client.mjs";

const TEST_PASSWORD = "Notzara-E2E-Password-2026!";
const ARGON2_OPTIONS = { type: argon2.argon2id, memoryCost: 19_456, timeCost: 2, parallelism: 1 };
let testPasswordHash;

async function hashForFixture() {
  testPasswordHash ??= argon2.hash(TEST_PASSWORD, ARGON2_OPTIONS);
  return testPasswordHash;
}

/** Creates a verified DB fixture, then authenticates it through the real password login route. */
export async function signInWithFixture(api, { authSubject, displayName, email } = {}) {
  const databaseUrl = process.env.DATABASE_URL_OWNER ?? process.env.DATABASE_URL;
  assert.ok(databaseUrl, "DATABASE_URL_OWNER or DATABASE_URL is required for auth fixtures");
  const normalizedEmail = (email ?? `${authSubject.replace(/[^a-z0-9]+/gi, "-")}@example.test`).toLowerCase();
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  let userId;
  try {
    const passwordHash = await hashForFixture();
    const ensured = await pool.query(
      "SELECT id FROM app.ensure_user($1, $2, $3)",
      [authSubject ?? `test:${crypto.randomUUID()}`, normalizedEmail, displayName ?? "Prueba Notzara"],
    );
    userId = ensured.rows[0]?.id;
    assert.ok(userId, "Expected auth fixture account to exist");
    await pool.query(
      "UPDATE app.app_user SET password_hash = $1, email_verified_at = COALESCE(email_verified_at, now()) WHERE id = $2::uuid",
      [passwordHash, userId],
    );
  } finally {
    await pool.end();
  }

  const response = await api("/api/v1/auth/session", {
    method: "POST",
    body: { email: normalizedEmail, password: TEST_PASSWORD },
  });
  assert.equal(response.status, 200, `Real login failed for test fixture ${normalizedEmail}`);
  const setCookie = response.headers.get("set-cookie");
  assert.ok(setCookie?.startsWith("__Host-session="), "Expected opaque __Host-session cookie");
  const cookie = setCookie.split(";")[0];
  await registerTestPasskey(api, cookie);
  return {
    ...response.body,
    body: response.body,
    status: response.status,
    headers: response.headers,
    token: cookie,
    cookie,
  };
}

