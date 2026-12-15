import crypto from "node:crypto";
import { getAuthRedis } from "@/lib/auth/redis";
import { TooManyRequestsError } from "@/lib/http/problem";

const WINDOW_SECONDS = 15 * 60;

function digest(value: string): string {
  return crypto.createHash("sha256").update(value.trim().toLowerCase()).digest("hex");
}

function normalizedIp(ip: string | null | undefined): string {
  return ip && ip.length <= 45 ? ip : "unknown";
}

async function assertNotBlocked(key: string): Promise<void> {
  const redis = await getAuthRedis();
  const ttl = await redis.ttl(`auth:lock:${key}`);
  if (ttl > 0) throw new TooManyRequestsError("Demasiados intentos. Intenta más tarde.", "AUTH_RATE_LIMITED");
}

export async function assertLoginAllowed(email: string, ip: string | null): Promise<void> {
  const emailKey = `email:${digest(email)}`;
  const ipKey = `ip:${digest(normalizedIp(ip))}`;
  await Promise.all([assertNotBlocked(emailKey), assertNotBlocked(ipKey)]);
}

async function incrementFailure(key: string, threshold: number): Promise<void> {
  const redis = await getAuthRedis();
  const countKey = `auth:fail:${key}`;
  const count = await redis.incr(countKey);
  if (count === 1) await redis.expire(countKey, WINDOW_SECONDS);
  if (count >= threshold) {
    const excess = count - threshold;
    const blockSeconds = Math.min(30 * 2 ** Math.min(excess, 7), 3600);
    await redis.set(`auth:lock:${key}`, "1", { EX: blockSeconds });
  }
}

export async function recordFailedLogin(email: string, ip: string | null): Promise<void> {
  await Promise.all([
    incrementFailure(`email:${digest(email)}`, 5),
    incrementFailure(`ip:${digest(normalizedIp(ip))}`, 20),
  ]);
}

export async function clearLoginFailures(email: string, ip: string | null): Promise<void> {
  const redis = await getAuthRedis();
  const emailKey = `email:${digest(email)}`;
  const ipKey = `ip:${digest(normalizedIp(ip))}`;
  await redis.del([`auth:fail:${emailKey}`, `auth:lock:${emailKey}`, `auth:fail:${ipKey}`, `auth:lock:${ipKey}`]);
}

export async function assertRegistrationAllowed(email: string, ip: string | null): Promise<void> {
  const redis = await getAuthRedis();
  const emailKey = `auth:register:email:${digest(email)}`;
  const ipKey = `auth:register:ip:${digest(normalizedIp(ip))}`;
  const [emailCount, ipCount] = await Promise.all([redis.incr(emailKey), redis.incr(ipKey)]);
  if (emailCount === 1) await redis.expire(emailKey, WINDOW_SECONDS);
  if (ipCount === 1) await redis.expire(ipKey, WINDOW_SECONDS);
  if (emailCount > 3 || ipCount > 15) {
    throw new TooManyRequestsError("Demasiadas solicitudes. Intenta más tarde.", "AUTH_RATE_LIMITED");
  }
}
