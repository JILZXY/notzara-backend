import { isIP } from "node:net";

export function getTrustedClientIp(request: Request): string | null {
  const candidate = request.headers.get("x-real-ip")?.trim();
  return candidate && isIP(candidate) ? candidate : null;
}

export function getRequestUserAgent(request: Request): string | null {
  return request.headers.get("user-agent")?.slice(0, 512) ?? null;
}
