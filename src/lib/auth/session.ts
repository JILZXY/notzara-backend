import crypto from "node:crypto";
import { z } from "zod";
import { getAuthEnv } from "@/lib/env";

export const SESSION_COOKIE_NAME = "notzara_session";
const DEFAULT_TTL_SECONDS = 60 * 60 * 12;

export interface ResolvedIdentity {
  authSubject: string;
  email: string | null;
  displayName: string;
  provider: "fake" | "jwt";
}

const tokenPayloadSchema = z.object({
  sub: z.string().trim().min(1),
  email: z.string().email().nullable().optional(),
  name: z.string().trim().min(1).optional(),
  iss: z.string().trim().min(1),
  iat: z.number().int(),
  exp: z.number().int(),
});

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function base64UrlDecode(input: string): Buffer {
  return Buffer.from(input, "base64url");
}

function signHmac(signingInput: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(signingInput, "utf8").digest("base64url");
}

export function issueSessionToken(identity: {
  authSubject: string;
  email?: string | null;
  displayName: string;
  ttlSeconds?: number;
}): { token: string; expiresAt: string } {
  const env = getAuthEnv();
  const nowSeconds = Math.floor(Date.now() / 1000);
  const ttl = identity.ttlSeconds ?? DEFAULT_TTL_SECONDS;
  const exp = nowSeconds + ttl;

  const headerSegment = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payloadSegment = base64UrlEncode(
    JSON.stringify({
      sub: identity.authSubject,
      email: identity.email ?? null,
      name: identity.displayName,
      iss: env.AUTH_ISSUER,
      iat: nowSeconds,
      exp,
    }),
  );

  const signingInput = `${headerSegment}.${payloadSegment}`;
  const signature = signHmac(signingInput, env.AUTH_SECRET);

  return {
    token: `${signingInput}.${signature}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

export function verifySessionToken(token: string): ResolvedIdentity | null {
  const parts = token.split(".");
  if (parts.length !== 3) {
    return null;
  }
  const [headerSeg, payloadSeg, sigSeg] = parts;
  if (!headerSeg || !payloadSeg || !sigSeg) {
    return null;
  }

  const env = getAuthEnv();
  const expectedSig = signHmac(`${headerSeg}.${payloadSeg}`, env.AUTH_SECRET);
  const actualBuf = Buffer.from(sigSeg, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");

  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    return null;
  }

  let parsedPayload: unknown;
  try {
    parsedPayload = JSON.parse(base64UrlDecode(payloadSeg).toString("utf8"));
  } catch {
    return null;
  }

  const validated = tokenPayloadSchema.safeParse(parsedPayload);
  if (!validated.success) {
    return null;
  }

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (validated.data.iss !== env.AUTH_ISSUER || validated.data.exp <= nowSeconds) {
    return null;
  }

  return {
    authSubject: validated.data.sub,
    email: validated.data.email ?? null,
    displayName: validated.data.name ?? "Usuario Notzara",
    provider: env.AUTH_PROVIDER,
  };
}

function parseCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) {
    return null;
  }
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const idx = pair.indexOf("=");
    if (idx === -1) {
      continue;
    }
    const key = pair.slice(0, idx).trim();
    if (key === name) {
      const raw = pair.slice(idx + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return null;
}

export function extractSessionTokenFromRequest(request: Request): string | null {
  const authHeader = request.headers.get("authorization");
  if (authHeader) {
    const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  return parseCookieValue(request.headers.get("cookie"), SESSION_COOKIE_NAME);
}

export function resolveRequestIdentity(request: Request): ResolvedIdentity | null {
  const token = extractSessionTokenFromRequest(request);
  if (!token) {
    return null;
  }
  return verifySessionToken(token);
}

export function buildSessionCookieHeader(token: string, maxAgeSeconds = DEFAULT_TTL_SECONDS): string {
  const env = getAuthEnv();
  const securePart = env.PUBLIC_BASE_URL.startsWith("https://") ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${securePart}`;
}

export function buildClearSessionCookieHeader(): string {
  const env = getAuthEnv();
  const securePart = env.PUBLIC_BASE_URL.startsWith("https://") ? "; Secure" : "";
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${securePart}`;
}
