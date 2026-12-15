import crypto from "node:crypto";
import { getAuthEnv } from "@/lib/env";
import { getAuthRedis } from "@/lib/auth/redis";

export const SESSION_COOKIE_NAME = "__Host-session";
const SESSION_KEY_PREFIX = "auth:session:";
const USER_SESSION_KEY_PREFIX = "auth:user-sessions:";
const STEP_UP_WINDOW_MS = 5 * 60 * 1000;

export interface StoredAuthSession {
  userId: string;
  createdAt: string;
  lastActivityAt: string;
  lastStepUpAt: string | null;
  lastStepUpBindingHash: string | null;
  ip: string | null;
  userAgent: string | null;
  deviceId: string | null;
  lastObservedIp: string | null;
  lastObservedUserAgent: string | null;
  absoluteExpiresAt: string;
}

export interface ResolvedIdentity {
  userId: string;
  lastStepUpAt: string | null;
  lastStepUpBindingHash: string | null;
  contextChanged: boolean;
}

function hashSessionId(sessionId: string): string {
  return crypto.createHash("sha256").update(sessionId, "utf8").digest("hex");
}

function sessionKey(sessionId: string): string {
  return `${SESSION_KEY_PREFIX}${hashSessionId(sessionId)}`;
}

function parseCookieValue(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  for (const pair of cookieHeader.split(";")) {
    const idx = pair.indexOf("=");
    if (idx < 0 || pair.slice(0, idx).trim() !== SESSION_COOKIE_NAME) continue;
    const value = pair.slice(idx + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return null;
    }
  }
  return null;
}

function getRequestIp(request: Request): string | null {
  // This header must be set by the trusted edge proxy. Never trust arbitrary X-Forwarded-For here.
  const ip = request.headers.get("x-real-ip")?.trim();
  if (!ip || ip.length > 45 || /[^0-9a-fA-F:.]/.test(ip)) return null;
  return ip;
}

function getUserAgent(request: Request): string | null {
  return request.headers.get("user-agent")?.slice(0, 512) ?? null;
}

function getDeviceId(request: Request): string | null {
  const value = request.headers.get("x-device-id")?.trim();
  return value && value.length <= 128 ? value : null;
}

export async function createStatefulSession(
  userId: string,
  request: Request,
  options: { strongAuthentication?: boolean } = {},
): Promise<{ sessionId: string; expiresAt: string }> {
  const env = getAuthEnv();
  const redis = await getAuthRedis();
  const now = Date.now();
  const absoluteExpiresAt = now + env.AUTH_SESSION_ABSOLUTE_TTL_SECONDS * 1000;
  const sessionId = crypto.randomBytes(32).toString("base64url");
  const ip = getRequestIp(request);
  const userAgent = getUserAgent(request);
  const record: StoredAuthSession = {
    userId,
    createdAt: new Date(now).toISOString(),
    lastActivityAt: new Date(now).toISOString(),
    lastStepUpAt: options.strongAuthentication ? new Date(now).toISOString() : null,
    lastStepUpBindingHash: null,
    ip,
    userAgent,
    deviceId: getDeviceId(request),
    lastObservedIp: ip,
    lastObservedUserAgent: userAgent,
    absoluteExpiresAt: new Date(absoluteExpiresAt).toISOString(),
  };
  const ttl = Math.min(env.AUTH_SESSION_IDLE_TTL_SECONDS, env.AUTH_SESSION_ABSOLUTE_TTL_SECONDS);
  await redis.set(sessionKey(sessionId), JSON.stringify(record), { EX: ttl });
  const userSessionsKey = `${USER_SESSION_KEY_PREFIX}${userId}`;
  await redis.sAdd(userSessionsKey, hashSessionId(sessionId));
  await redis.expire(userSessionsKey, env.AUTH_SESSION_ABSOLUTE_TTL_SECONDS);
  return { sessionId, expiresAt: new Date(absoluteExpiresAt).toISOString() };
}

export async function resolveRequestIdentity(request: Request): Promise<ResolvedIdentity | null> {
  const sessionId = parseCookieValue(request.headers.get("cookie"));
  if (!sessionId || !/^[A-Za-z0-9_-]{43}$/.test(sessionId)) return null;

  const env = getAuthEnv();
  const redis = await getAuthRedis();
  const key = sessionKey(sessionId);
  const serialized = await redis.get(key);
  if (!serialized) return null;

  let session: StoredAuthSession;
  try {
    session = JSON.parse(serialized) as StoredAuthSession;
  } catch {
    await redis.del(key);
    return null;
  }

  const now = Date.now();
  const absoluteExpiresAt = Date.parse(session.absoluteExpiresAt);
  if (!session.userId || !Number.isFinite(absoluteExpiresAt) || absoluteExpiresAt <= now) {
    await redis.del(key);
    if (session.userId) await redis.sRem(`${USER_SESSION_KEY_PREFIX}${session.userId}`, hashSessionId(sessionId));
    return null;
  }

  const ip = getRequestIp(request);
  const userAgent = getUserAgent(request);
  const contextChanged =
    (session.lastObservedIp !== null && ip !== null && session.lastObservedIp !== ip) ||
    (session.lastObservedUserAgent !== null && userAgent !== null && session.lastObservedUserAgent !== userAgent);
  if (contextChanged) {
    session.lastObservedIp = ip;
    session.lastObservedUserAgent = userAgent;
  }
  session.lastActivityAt = new Date(now).toISOString();
  const remainingAbsoluteSeconds = Math.max(1, Math.ceil((absoluteExpiresAt - now) / 1000));
  await redis.set(key, JSON.stringify(session), {
    EX: Math.min(env.AUTH_SESSION_IDLE_TTL_SECONDS, remainingAbsoluteSeconds),
  });

  return {
    userId: session.userId,
    lastStepUpAt: session.lastStepUpAt,
    lastStepUpBindingHash: session.lastStepUpBindingHash,
    contextChanged,
  };
}

export function extractSessionIdFromRequest(request: Request): string | null {
  const sessionId = parseCookieValue(request.headers.get("cookie"));
  return sessionId && /^[A-Za-z0-9_-]{43}$/.test(sessionId) ? sessionId : null;
}

export async function revokeCurrentSession(request: Request): Promise<string | null> {
  const sessionId = extractSessionIdFromRequest(request);
  if (!sessionId) return null;
  const redis = await getAuthRedis();
  const key = sessionKey(sessionId);
  const serialized = await redis.get(key);
  let userId: string | null = null;
  if (serialized) {
    try {
      userId = (JSON.parse(serialized) as StoredAuthSession).userId ?? null;
    } catch {
      userId = null;
    }
  }
  await redis.del(key);
  if (userId) await redis.sRem(`${USER_SESSION_KEY_PREFIX}${userId}`, hashSessionId(sessionId));
  return userId;
}

export async function revokeAllUserSessions(userId: string): Promise<number> {
  const redis = await getAuthRedis();
  const userSessionsKey = `${USER_SESSION_KEY_PREFIX}${userId}`;
  const hashes = await redis.sMembers(userSessionsKey);
  if (hashes.length) await redis.del(hashes.map((hash) => `${SESSION_KEY_PREFIX}${hash}`));
  await redis.del(userSessionsKey);
  return hashes.length;
}

export async function recordStepUp(request: Request, bindingHash: string | null): Promise<boolean> {
  const sessionId = extractSessionIdFromRequest(request);
  if (!sessionId) return false;
  const redis = await getAuthRedis();
  const key = sessionKey(sessionId);
  const serialized = await redis.get(key);
  if (!serialized) return false;
  const session = JSON.parse(serialized) as StoredAuthSession;
  const remainingAbsoluteSeconds = Math.ceil((Date.parse(session.absoluteExpiresAt) - Date.now()) / 1000);
  if (remainingAbsoluteSeconds <= 0) return false;
  session.lastStepUpAt = new Date().toISOString();
  session.lastStepUpBindingHash = bindingHash;
  const env = getAuthEnv();
  await redis.set(key, JSON.stringify(session), {
    EX: Math.min(env.AUTH_SESSION_IDLE_TTL_SECONDS, remainingAbsoluteSeconds),
  });
  return true;
}

export function hasRecentStepUp(identity: ResolvedIdentity, bindingHash?: string): boolean {
  if (!identity.lastStepUpAt || Date.now() - Date.parse(identity.lastStepUpAt) > STEP_UP_WINDOW_MS) return false;
  return bindingHash === undefined || identity.lastStepUpBindingHash === bindingHash;
}

export function buildSessionCookieHeader(sessionId: string, maxAgeSeconds = 900): string {
  return `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionId)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
}

export function buildClearSessionCookieHeader(): string {
  return `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}
