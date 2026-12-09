import { z } from "zod";
import { resolveRequestIdentity } from "@/lib/auth/session";
import { BadRequestError, createTraceId, UnauthorizedError } from "@/lib/http/problem";
import {
  ensureUserFromIdentity,
  type UserRecord,
} from "@/modules/identity/infrastructure/identity.repository";

const uuidSchema = z.string().uuid();

export interface AuthenticatedRequestContext {
  user: UserRecord;
  traceId: string;
}

export interface TenantRequestContext extends AuthenticatedRequestContext {
  merchantId: string;
}

export async function requireAuthenticatedUser(
  request: Request,
  traceId = createTraceId(),
): Promise<AuthenticatedRequestContext> {
  const identity = resolveRequestIdentity(request);
  if (!identity) {
    throw new UnauthorizedError("Missing or invalid session token");
  }

  const user = await ensureUserFromIdentity(identity);
  return { user, traceId };
}

export async function requireTenantRequest(
  request: Request,
  traceId = createTraceId(),
): Promise<TenantRequestContext> {
  const auth = await requireAuthenticatedUser(request, traceId);
  const rawMerchantId = request.headers.get("x-merchant-id");
  if (!rawMerchantId) {
    throw new BadRequestError("Header X-Merchant-Id is required", "MISSING_MERCHANT_HEADER");
  }

  const parsed = uuidSchema.safeParse(rawMerchantId.trim());
  if (!parsed.success) {
    throw new BadRequestError("Header X-Merchant-Id must be a valid UUID", "INVALID_MERCHANT_HEADER");
  }

  return {
    ...auth,
    merchantId: parsed.data,
  };
}

export function parseUuidParam(value: string, label: string): string {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) {
    throw new BadRequestError(`${label} must be a valid UUID`, "INVALID_ID");
  }
  return parsed.data;
}
