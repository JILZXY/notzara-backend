import crypto from "node:crypto";

export class StandardWebhookVerificationError extends Error {
  readonly reason: string;

  constructor(message: string, reason = "INVALID_SIGNATURE") {
    super(message);
    this.name = "StandardWebhookVerificationError";
    this.reason = reason;
  }
}

export interface VerifyStandardWebhookInput {
  secret: string;
  headers: Headers | Record<string, string | string[] | undefined>;
  rawBody: string | Buffer;
  toleranceSeconds?: number;
  nowSeconds?: number;
}

export interface VerifiedStandardWebhookHeaders {
  webhookId: string;
  timestamp: number;
}

const STRICT_BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Decodes a Standard Webhooks signing secret (`whsec_<base64>` or UTF-8 fallback).
 */
export function decodeWebhookSecret(secret: string): Buffer {
  const trimmed = secret.trim();
  if (!trimmed) {
    throw new StandardWebhookVerificationError("Missing webhook signing secret", "MISSING_SECRET");
  }

  if (trimmed.startsWith("whsec_")) {
    const encoded = trimmed.slice("whsec_".length);
    if (!encoded) {
      throw new StandardWebhookVerificationError("Empty whsec_ signing secret", "INVALID_SECRET");
    }
    if (STRICT_BASE64_PATTERN.test(encoded) && encoded.length % 4 === 0) {
      return Buffer.from(encoded, "base64");
    }
    return Buffer.from(encoded, "utf8");
  }

  return Buffer.from(trimmed, "utf8");
}

function computeV1SignatureBase64(
  key: Buffer,
  webhookId: string,
  timestamp: string,
  rawBody: string | Buffer,
): string {
  const payloadBuffer = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, "utf8");
  const prefix = Buffer.from(`${webhookId}.${timestamp}.`, "utf8");
  return crypto
    .createHmac("sha256", key)
    .update(Buffer.concat([prefix, payloadBuffer]))
    .digest("base64");
}

/**
 * Generates a Standard Webhooks `v1,<base64>` signature over exact raw payload bytes.
 */
export function signStandardWebhook(input: {
  secret: string;
  webhookId: string;
  timestamp: number | string;
  rawBody: string | Buffer;
}): string {
  const key = decodeWebhookSecret(input.secret);
  const sig = computeV1SignatureBase64(key, input.webhookId, String(input.timestamp), input.rawBody);
  return `v1,${sig}`;
}

function readHeader(
  headers: Headers | Record<string, string | string[] | undefined>,
  targetName: string,
): string | null {
  if (typeof (headers as Headers).get === "function") {
    return (headers as Headers).get(targetName);
  }
  const lowered = targetName.toLowerCase();
  const record = headers as Record<string, string | string[] | undefined>;
  for (const [k, v] of Object.entries(record)) {
    if (k.toLowerCase() === lowered) {
      if (Array.isArray(v)) {
        return v[0] ?? null;
      }
      return v ?? null;
    }
  }
  return null;
}

/**
 * Verifies Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature`)
 * against exact unparsed body bytes within a bounded timestamp tolerance window.
 */
export function verifyStandardWebhook(
  input: VerifyStandardWebhookInput,
): VerifiedStandardWebhookHeaders {
  const webhookId = readHeader(input.headers, "webhook-id")?.trim() ?? "";
  const timestampRaw = readHeader(input.headers, "webhook-timestamp")?.trim() ?? "";
  const signatureHeader = readHeader(input.headers, "webhook-signature")?.trim() ?? "";

  if (!webhookId || !timestampRaw || !signatureHeader) {
    throw new StandardWebhookVerificationError(
      "Missing required Standard Webhooks headers",
      "MISSING_HEADERS",
    );
  }

  if (!/^-?\d+$/.test(timestampRaw)) {
    throw new StandardWebhookVerificationError("Invalid webhook timestamp", "INVALID_TIMESTAMP");
  }

  const timestamp = Number(timestampRaw);
  const nowSeconds = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = input.toleranceSeconds ?? 300;

  if (!Number.isFinite(timestamp) || Math.abs(nowSeconds - timestamp) > tolerance) {
    throw new StandardWebhookVerificationError(
      "Webhook timestamp outside allowed tolerance",
      "TIMESTAMP_OUT_OF_RANGE",
    );
  }

  const key = decodeWebhookSecret(input.secret);
  const expectedBase64 = computeV1SignatureBase64(key, webhookId, timestampRaw, input.rawBody);
  const expectedBytes = Buffer.from(expectedBase64, "base64");

  const tokens = signatureHeader.split(/\s+/).filter(Boolean);
  let matched = false;

  for (const token of tokens) {
    const commaIdx = token.indexOf(",");
    if (commaIdx <= 0) {
      continue;
    }
    const version = token.slice(0, commaIdx);
    const sigValue = token.slice(commaIdx + 1);
    if (version !== "v1" || !STRICT_BASE64_PATTERN.test(sigValue)) {
      continue;
    }
    const candidateBytes = Buffer.from(sigValue, "base64");
    if (
      candidateBytes.length === expectedBytes.length &&
      crypto.timingSafeEqual(candidateBytes, expectedBytes)
    ) {
      matched = true;
      break;
    }
  }

  if (!matched) {
    throw new StandardWebhookVerificationError(
      "Webhook signature verification failed",
      "SIGNATURE_MISMATCH",
    );
  }

  return { webhookId, timestamp };
}
