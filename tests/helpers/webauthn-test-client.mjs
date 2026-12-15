import crypto from "node:crypto";
import { Buffer } from "node:buffer";
import assert from "node:assert/strict";

const authenticators = new Map();

function cborHead(major, value) {
  if (value < 24) return Buffer.from([(major << 5) | value]);
  if (value <= 0xff) return Buffer.from([(major << 5) | 24, value]);
  if (value <= 0xffff) {
    const out = Buffer.alloc(3);
    out[0] = (major << 5) | 25;
    out.writeUInt16BE(value, 1);
    return out;
  }
  const out = Buffer.alloc(5);
  out[0] = (major << 5) | 26;
  out.writeUInt32BE(value, 1);
  return out;
}

function cbor(value) {
  if (Buffer.isBuffer(value)) return Buffer.concat([cborHead(2, value.length), value]);
  if (typeof value === "string") {
    const bytes = Buffer.from(value, "utf8");
    return Buffer.concat([cborHead(3, bytes.length), bytes]);
  }
  if (typeof value === "number") {
    return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  }
  if (Array.isArray(value)) return Buffer.concat([cborHead(4, value.length), ...value.map(cbor)]);
  if (value && typeof value === "object") {
    const entries = Object.entries(value);
    return Buffer.concat([
      cborHead(5, entries.length),
      ...entries.flatMap(([key, item]) => [cbor(Number(key)), cbor(item)]),
    ]);
  }
  if (value === null) return Buffer.from([0xf6]);
  throw new TypeError("Unsupported CBOR value");
}

function clientData(type, challenge) {
  return Buffer.from(JSON.stringify({
    type,
    challenge,
    origin: process.env.WEBAUTHN_ORIGIN ?? "http://localhost:3001",
    crossOrigin: false,
  }));
}

function createAuthenticator(options) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const jwk = publicKey.export({ format: "jwk" });
  const credentialId = crypto.randomBytes(32);
  const coseKey = cbor({
    1: 2,
    3: -7,
    "-1": 1,
    "-2": Buffer.from(jwk.x, "base64url"),
    "-3": Buffer.from(jwk.y, "base64url"),
  });
  const rpId = options.rp?.id ?? process.env.WEBAUTHN_RP_ID ?? "localhost";
  const rpIdHash = crypto.createHash("sha256").update(rpId).digest();
  const attestedCredentialData = Buffer.concat([
    Buffer.alloc(16),
    Buffer.from([credentialId.length >> 8, credentialId.length & 0xff]),
    credentialId,
    coseKey,
  ]);
  const registrationAuthData = Buffer.concat([
    rpIdHash,
    Buffer.from([0x45]),
    Buffer.alloc(4),
    attestedCredentialData,
  ]);
  const attestationObject = cbor({ fmt: "none", authData: registrationAuthData, attStmt: {} });
  const id = credentialId.toString("base64url");
  return {
    credentialId,
    privateKey,
    rpId,
    counter: 0,
    registrationResponse: {
      id,
      rawId: id,
      type: "public-key",
      authenticatorAttachment: "platform",
      clientExtensionResults: {},
      response: {
        clientDataJSON: clientData("webauthn.create", options.challenge).toString("base64url"),
        attestationObject: attestationObject.toString("base64url"),
        transports: ["internal"],
      },
    },
  };
}

function authenticationResponse(authenticator, challenge) {
  authenticator.counter += 1;
  const authenticatorData = Buffer.alloc(37);
  crypto.createHash("sha256").update(authenticator.rpId).digest().copy(authenticatorData, 0);
  authenticatorData[32] = 0x05;
  authenticatorData.writeUInt32BE(authenticator.counter, 33);
  const rawClientData = clientData("webauthn.get", challenge);
  const signedData = Buffer.concat([
    authenticatorData,
    crypto.createHash("sha256").update(rawClientData).digest(),
  ]);
  const id = authenticator.credentialId.toString("base64url");
  return {
    id,
    rawId: id,
    type: "public-key",
    authenticatorAttachment: "platform",
    clientExtensionResults: {},
    response: {
      authenticatorData: authenticatorData.toString("base64url"),
      clientDataJSON: rawClientData.toString("base64url"),
      signature: crypto.sign("sha256", signedData, authenticator.privateKey).toString("base64url"),
      userHandle: null,
    },
  };
}

export async function registerTestPasskey(api, cookie) {
  const optionsResult = await api("/api/v1/auth/passkeys/registration/options", {
    method: "POST",
    token: cookie,
  });
  assert.equal(optionsResult.status, 200, "Passkey registration options should come from the API");
  const authenticator = createAuthenticator(optionsResult.body.options);
  const registered = await api("/api/v1/auth/passkeys/registration/verify", {
    method: "POST",
    token: cookie,
    body: { response: authenticator.registrationResponse },
  });
  assert.equal(registered.status, 201, "Passkey registration should be verified by the API");
  authenticators.set(cookie, authenticator);
}

export async function completeTestStepUp(api, cookie, binding) {
  const authenticator = authenticators.get(cookie);
  assert.ok(authenticator, "Register a passkey through the API before requesting step-up");
  const optionsResult = await api("/api/v1/auth/step-up/options", {
    method: "POST",
    token: cookie,
    body: { binding },
  });
  assert.equal(optionsResult.status, 200, "Step-up options should come from the API");
  const verified = await api("/api/v1/auth/step-up/verify", {
    method: "POST",
    token: cookie,
    body: { response: authenticationResponse(authenticator, optionsResult.body.options.challenge) },
  });
  assert.equal(verified.status, 200, "The API should verify the signed passkey assertion");
}
