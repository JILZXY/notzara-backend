import crypto from "node:crypto";

export interface GeneratedPayerLinkToken {
  rawToken: string;
  tokenHash: string;
}

export function hashPayerLinkToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken, "utf8").digest("hex");
}

export function generatePayerLinkToken(): GeneratedPayerLinkToken {
  // 32 random bytes = 256 bits of entropy (>= 128 bits required by RN-22)
  const rawToken = crypto.randomBytes(32).toString("base64url");
  const tokenHash = hashPayerLinkToken(rawToken);
  return { rawToken, tokenHash };
}
