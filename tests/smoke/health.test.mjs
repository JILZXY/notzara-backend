import test from "node:test";
import assert from "node:assert/strict";

const BASE_URL = process.env.APP_BASE_URL ?? "http://127.0.0.1:3000";

test("GET /healthz returns 200 ok", async () => {
  const response = await fetch(`${BASE_URL}/healthz`);
  assert.equal(response.status, 200);

  const body = await response.json();
  assert.equal(body.status, "ok");
  assert.equal(body.service, "notzara-app");
  assert.equal(typeof body.timestamp, "string");
  assert.ok(!Number.isNaN(Date.parse(body.timestamp)));
});

test("GET /readyz returns 200 with healthy database check", async () => {
  const response = await fetch(`${BASE_URL}/readyz`);
  assert.equal(response.status, 200);

  const body = await response.json();
  assert.equal(body.status, "ok");
  assert.equal(body.checks?.database, "ok");
  assert.equal(typeof body.timestamp, "string");
  assert.ok(!Number.isNaN(Date.parse(body.timestamp)));
});

test("process runs as non-root user on Linux containers", () => {
  if (process.platform === "linux" && typeof process.getuid === "function") {
    assert.notEqual(process.getuid(), 0);
  }
});
