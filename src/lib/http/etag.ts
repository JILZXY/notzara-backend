import { PreconditionFailedError } from "@/lib/http/problem";

export function formatVersionEtag(version: number): string {
  return `"v${version}"`;
}

export function requireIfMatchVersion(request: Request): number {
  const raw = request.headers.get("if-match");
  if (!raw) {
    throw new PreconditionFailedError("If-Match header is required", "PRECONDITION_FAILED");
  }

  const trimmed = raw.trim();
  const match = /^(?:W\/)?"v([1-9][0-9]*)"$/.exec(trimmed);
  if (!match?.[1]) {
    throw new PreconditionFailedError("Invalid If-Match ETag format", "PRECONDITION_FAILED");
  }

  const version = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new PreconditionFailedError("Invalid If-Match ETag version", "PRECONDITION_FAILED");
  }

  return version;
}
