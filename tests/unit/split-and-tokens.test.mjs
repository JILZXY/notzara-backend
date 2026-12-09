import test from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { splitAmountEqually } = require("../../dist/modules/purchases/domain/split.js");
const {
  generatePayerLinkToken,
  hashPayerLinkToken,
} = require("../../dist/modules/payer-links/domain/token.js");

test("splitAmountEqually splits exact and uneven centavos with remainder on last part", () => {
  assert.deepEqual(splitAmountEqually(12000n, 3), [4000n, 4000n, 4000n]);
  assert.deepEqual(splitAmountEqually(10000n, 3), [3333n, 3333n, 3334n]);
  assert.deepEqual(splitAmountEqually(3n, 3), [1n, 1n, 1n]);
  assert.deepEqual(splitAmountEqually(10n, 4), [2n, 2n, 2n, 4n]);

  assert.throws(() => splitAmountEqually(2n, 3));
  assert.throws(() => splitAmountEqually(100n, 0));
});

test("generatePayerLinkToken produces >=128-bit token and 64-hex SHA-256 hash", () => {
  const { rawToken, tokenHash } = generatePayerLinkToken();
  const decodedBytes = Buffer.from(rawToken, "base64url");
  assert.ok(decodedBytes.length >= 16);
  assert.equal(decodedBytes.length, 32);
  assert.match(tokenHash, /^[0-9a-f]{64}$/);
  assert.equal(hashPayerLinkToken(rawToken), tokenHash);
});
