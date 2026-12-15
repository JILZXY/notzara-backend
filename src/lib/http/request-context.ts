import { z } from "zod";
import { hasRecentStepUp, resolveRequestIdentity, type ResolvedIdentity } from "@/lib/auth/session";
import { BadRequestError, createTraceId, ForbiddenError, UnauthorizedError } from "@/lib/http/problem";
import { findAuthUserById, logAuthEvent } from "@/modules/identity/infrastructure/auth.repository";
import type { UserRecord } from "@/modules/identity/infrastructure/identity.repository";

const uuidSchema = z.string().uuid();

export interface AuthenticatedRequestContext {
  user: UserRecord;
  traceId: string;
  identity: ResolvedIdentity;
}

export interface TenantRequestContext extends AuthenticatedRequestContext {
  merchantId: string;
}

export async function requireAuthenticatedUser(
  request: Request,
  traceId = createTraceId(),
): Promise<AuthenticatedRequestContext> {
  const identity = await resolveRequestIdentity(request);
  if (!identity) {
    throw new UnauthorizedError("Autenticación requerida");
  }

  const user = await findAuthUserById(identity.userId);
  if (!user) throw new UnauthorizedError("Autenticación requerida");
  if (identity.contextChanged) {
    await logAuthEvent({ userId: user.id, event: "suspicious.context_change" });
  }
  return { user, traceId, identity };
}

export async function requireRecentStepUp(
  request: Request,
  options: { bindingHash?: string; traceId?: string } = {},
): Promise<AuthenticatedRequestContext> {
  const auth = await requireAuthenticatedUser(request, options.traceId);
  if (!hasRecentStepUp(auth.identity, options.bindingHash)) {
    throw new ForbiddenError("Se requiere una verificación fuerte reciente.", "STEP_UP_REQUIRED");
  }
  return auth;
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
