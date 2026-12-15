import argon2 from "argon2";
import crypto from "node:crypto";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { getAuthRedis } from "@/lib/auth/redis";
import {
  createStatefulSession,
  extractSessionIdFromRequest,
  recordStepUp,
  revokeAllUserSessions,
  revokeCurrentSession,
} from "@/lib/auth/session";
import { hashStepUpBinding, type StepUpBinding } from "@/lib/auth/step-up";
import { getTrustedClientIp, getRequestUserAgent } from "@/lib/auth/request-metadata";
import { assertLoginAllowed, assertRegistrationAllowed, clearLoginFailures, recordFailedLogin } from "@/lib/auth/throttle";
import { getAuthEnv, getResendEnv } from "@/lib/env";
import { ForbiddenError, UnauthorizedError } from "@/lib/http/problem";
import { sendTransactionalEmail } from "@/lib/email/resend";
import { getMe } from "@/modules/identity/application/identity.service";
import type { PasswordLoginInput, RegisterAccountInput } from "@/modules/identity/domain/schemas";
import {
  findPasskeyByCredential,
  findAuthUserById,
  findPasswordUserByEmail,
  listPasskeys,
  logAuthEvent,
  markEmailVerified,
  registerPasswordUser,
  savePasskey,
  updatePasskeyCounter,
} from "@/modules/identity/infrastructure/auth.repository";
import type { UserRecord } from "@/modules/identity/infrastructure/identity.repository";

const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;
const DUMMY_PASSWORD_HASH = argon2.hash("not-a-real-user-password", ARGON2_OPTIONS);
const EMAIL_TOKEN_TTL_SECONDS = 30 * 60;
const WEBAUTHN_CHALLENGE_TTL_SECONDS = 5 * 60;

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function passkeyCredential(record: Awaited<ReturnType<typeof listPasskeys>>[number]) {
  const publicKey = new Uint8Array(new ArrayBuffer(record.publicKey.byteLength));
  publicKey.set(record.publicKey);
  return {
    id: record.credentialId,
    publicKey,
    counter: record.signCount,
    transports: record.transports as never,
  };
}

function sessionScopedChallengeKey(request: Request, kind: "registration" | "step-up"): string {
  const sessionId = extractSessionIdFromRequest(request);
  if (!sessionId) throw new UnauthorizedError("Autenticación requerida");
  return `auth:webauthn:${kind}:${sha256(sessionId)}`;
}

function getWebAuthnEnv() {
  const { WEBAUTHN_RP_ID, WEBAUTHN_RP_NAME, WEBAUTHN_ORIGIN } = getAuthEnv();
  return { WEBAUTHN_RP_ID, WEBAUTHN_RP_NAME, WEBAUTHN_ORIGIN };
}

function emailTokenKey(token: string): string {
  const digest = crypto.createHash("sha256").update(token, "utf8").digest("hex");
  return `auth:email-verification:${digest}`;
}

async function issueVerificationEmail(userId: string, email: string): Promise<void> {
  const token = crypto.randomBytes(32).toString("base64url");
  const redis = await getAuthRedis();
  await redis.set(emailTokenKey(token), userId, { EX: EMAIL_TOKEN_TTL_SECONDS });
  const { PUBLIC_APP_URL } = getResendEnv();
  const verifyUrl = new URL("/verify-email", PUBLIC_APP_URL);
  verifyUrl.searchParams.set("token", token);
  await sendTransactionalEmail({
    to: email,
    subject: "Verifica tu correo de Notzara",
    html: `<p>Confirma tu correo para activar tu cuenta.</p><p><a href="${verifyUrl.toString()}">Verificar correo</a></p><p>El enlace vence en 30 minutos.</p>`,
    text: `Confirma tu correo para activar tu cuenta: ${verifyUrl.toString()} (vence en 30 minutos).`,
    idempotencyKey: `notzara-email-verify-${crypto.createHash("sha256").update(token).digest("hex")}`,
  });
}

export async function registerAccount(input: RegisterAccountInput, request: Request): Promise<void> {
  const ip = getTrustedClientIp(request);
  await assertRegistrationAllowed(input.email, ip);
  const passwordHash = await argon2.hash(input.password, ARGON2_OPTIONS);
  const userId = await registerPasswordUser({
    email: input.email,
    passwordHash,
    displayName: input.display_name,
  });

  if (!userId) {
    await logAuthEvent({ event: "registration.duplicate", ip, userAgent: getRequestUserAgent(request) });
    return;
  }

  await issueVerificationEmail(userId, input.email);
  await logAuthEvent({ userId, event: "registration.succeeded", ip, userAgent: getRequestUserAgent(request) });
}

export async function resendVerificationEmail(email: string, request: Request): Promise<void> {
  const ip = getTrustedClientIp(request);
  await assertRegistrationAllowed(email, ip);
  const user = await findPasswordUserByEmail(email);
  if (user && !user.emailVerifiedAt && user.email) {
    await issueVerificationEmail(user.id, user.email);
  }
}

export async function verifyEmail(token: string, request: Request): Promise<void> {
  const redis = await getAuthRedis();
  const key = emailTokenKey(token);
  const userId = await redis.get(key);
  if (!userId) throw new ForbiddenError("El enlace de verificación es inválido o venció.", "EMAIL_VERIFICATION_INVALID");
  const verified = await markEmailVerified(userId);
  await redis.del(key);
  if (!verified) throw new ForbiddenError("El enlace de verificación es inválido o venció.", "EMAIL_VERIFICATION_INVALID");
  await logAuthEvent({
    userId,
    event: "email.verified",
    ip: getTrustedClientIp(request),
    userAgent: getRequestUserAgent(request),
  });
}

export async function loginWithPassword(input: PasswordLoginInput, request: Request): Promise<{
  sessionId: string;
  expiresAt: string;
  user: UserRecord;
  merchants: Awaited<ReturnType<typeof getMe>>["merchants"];
}> {
  const ip = getTrustedClientIp(request);
  await assertLoginAllowed(input.email, ip);
  const user = await findPasswordUserByEmail(input.email);
  const hash = user?.passwordHash ?? await DUMMY_PASSWORD_HASH;
  let passwordMatches = false;
  try {
    passwordMatches = await argon2.verify(hash, input.password);
  } catch {
    passwordMatches = false;
  }

  if (!user || !user.passwordHash || !passwordMatches || !user.emailVerifiedAt) {
    await recordFailedLogin(input.email, ip);
    await logAuthEvent({
      userId: user?.id ?? null,
      event: "login.failed",
      ip,
      userAgent: getRequestUserAgent(request),
    });
    throw new UnauthorizedError("Credenciales inválidas", "INVALID_CREDENTIALS");
  }

  await clearLoginFailures(input.email, ip);
  const session = await createStatefulSession(user.id, request);
  const userRecord: UserRecord = {
    id: user.id,
    authSubject: user.authSubject,
    email: user.email,
    displayName: user.displayName,
    createdAt: user.createdAt,
  };
  const identity = await findAuthUserById(user.id);
  if (!identity) throw new UnauthorizedError("Credenciales inválidas", "INVALID_CREDENTIALS");
  const profile = await getMe(userRecord);
  await logAuthEvent({ userId: user.id, event: "login.succeeded", ip, userAgent: getRequestUserAgent(request) });
  return {
    sessionId: session.sessionId,
    expiresAt: session.expiresAt,
    user: identity,
    merchants: profile.merchants,
  };
}

export async function startPasskeyRegistration(user: UserRecord, request: Request) {
  if (!user.email) throw new ForbiddenError("Cuenta sin correo verificado", "EMAIL_VERIFICATION_REQUIRED");
  const env = getWebAuthnEnv();
  const redis = await getAuthRedis();
  const credentials = await listPasskeys(user.id);
  const options = await generateRegistrationOptions({
    rpName: env.WEBAUTHN_RP_NAME,
    rpID: env.WEBAUTHN_RP_ID,
    userName: user.email,
    userDisplayName: user.displayName,
    userID: Buffer.from(user.id, "utf8"),
    attestationType: "none",
    timeout: 60_000,
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
    excludeCredentials: credentials.map((credential) => ({
      id: credential.credentialId,
      transports: credential.transports,
    })),
  });
  await redis.set(
    sessionScopedChallengeKey(request, "registration"),
    JSON.stringify({ userId: user.id, challenge: options.challenge }),
    { EX: WEBAUTHN_CHALLENGE_TTL_SECONDS },
  );
  return options;
}

export async function verifyPasskeyRegistration(
  userId: string,
  response: RegistrationResponseJSON,
  request: Request,
): Promise<void> {
  const redis = await getAuthRedis();
  const rawChallenge = await redis.getDel(sessionScopedChallengeKey(request, "registration"));
  if (!rawChallenge) throw new ForbiddenError("El challenge WebAuthn venció o ya se usó.", "WEBAUTHN_CHALLENGE_INVALID");
  let challenge: { userId: string; challenge: string };
  try {
    challenge = JSON.parse(rawChallenge) as { userId: string; challenge: string };
  } catch {
    throw new ForbiddenError("El challenge WebAuthn es inválido.", "WEBAUTHN_CHALLENGE_INVALID");
  }
  if (challenge.userId !== userId) throw new ForbiddenError("El challenge WebAuthn es inválido.", "WEBAUTHN_CHALLENGE_INVALID");
  const env = getWebAuthnEnv();
  const verification = await verifyRegistrationResponse({
    response,
    expectedChallenge: challenge.challenge,
    expectedOrigin: env.WEBAUTHN_ORIGIN,
    expectedRPID: env.WEBAUTHN_RP_ID,
    requireUserVerification: true,
  });
  if (!verification.verified || !verification.registrationInfo) {
    await logAuthEvent({ userId, event: "step_up.failed", ip: getTrustedClientIp(request), userAgent: getRequestUserAgent(request) });
    throw new ForbiddenError("No se pudo verificar la Passkey.", "WEBAUTHN_VERIFICATION_FAILED");
  }
  const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
  await savePasskey({
    userId,
    credentialId: credential.id,
    publicKey: Buffer.from(credential.publicKey),
    signCount: credential.counter,
    transports: credential.transports ?? [],
    deviceType: credentialDeviceType,
    backedUp: credentialBackedUp,
  });
  await logAuthEvent({ userId, event: "passkey.registered", ip: getTrustedClientIp(request), userAgent: getRequestUserAgent(request) });
}

export async function startPasskeyLogin(email: string, request: Request) {
  const ip = getTrustedClientIp(request);
  await assertLoginAllowed(email, ip);
  const env = getWebAuthnEnv();
  const options = await generateAuthenticationOptions({
    rpID: env.WEBAUTHN_RP_ID,
    allowCredentials: [],
    userVerification: "required",
    timeout: 60_000,
  });
  const flowId = crypto.randomBytes(32).toString("base64url");
  const redis = await getAuthRedis();
  await redis.set(
    `auth:webauthn:login:${sha256(flowId)}`,
    JSON.stringify({ challenge: options.challenge, email, emailHash: sha256(email) }),
    { EX: WEBAUTHN_CHALLENGE_TTL_SECONDS },
  );
  return { flow_id: flowId, options };
}

export async function verifyPasskeyLogin(
  flowId: string,
  response: AuthenticationResponseJSON,
  request: Request,
): Promise<{
  sessionId: string;
  expiresAt: string;
  user: UserRecord;
  merchants: Awaited<ReturnType<typeof getMe>>["merchants"];
}> {
  const redis = await getAuthRedis();
  const rawFlow = await redis.getDel(`auth:webauthn:login:${sha256(flowId)}`);
  let flow: { challenge: string; email: string; emailHash: string } | null = null;
  try {
    if (rawFlow) flow = JSON.parse(rawFlow) as { challenge: string; email: string; emailHash: string };
  } catch {
    flow = null;
  }
  const credential = await findPasskeyByCredential(response.id);
  const user = credential ? await findPasswordUserByEmail(flow?.email ?? "") : null;
  const validEmailBinding = Boolean(
    flow && user && credential &&
    user.id === credential.userId &&
    user.emailVerifiedAt &&
    sha256(user.email ?? "") === flow.emailHash,
  );
  if (!flow || !credential || !validEmailBinding || !user) {
    await recordFailedLogin(flow?.email ?? response.id, getTrustedClientIp(request));
    await logAuthEvent({ userId: credential?.userId ?? null, event: "login.failed", ip: getTrustedClientIp(request), userAgent: getRequestUserAgent(request) });
    throw new UnauthorizedError("Credenciales inválidas", "INVALID_CREDENTIALS");
  }

  let verified = false;
  try {
    const env = getWebAuthnEnv();
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: flow.challenge,
      expectedOrigin: env.WEBAUTHN_ORIGIN,
      expectedRPID: env.WEBAUTHN_RP_ID,
      credential: passkeyCredential(credential),
      requireUserVerification: true,
    });
    verified = result.verified;
    if (verified) await updatePasskeyCounter(credential.credentialId, result.authenticationInfo.newCounter);
  } catch {
    verified = false;
  }
  if (!verified) {
    await recordFailedLogin(flow.email, getTrustedClientIp(request));
    await logAuthEvent({ userId: user.id, event: "login.failed", ip: getTrustedClientIp(request), userAgent: getRequestUserAgent(request) });
    throw new UnauthorizedError("Credenciales inválidas", "INVALID_CREDENTIALS");
  }

  await clearLoginFailures(flow.email, getTrustedClientIp(request));
  const session = await createStatefulSession(user.id, request, { strongAuthentication: true });
  const userRecord: UserRecord = {
    id: user.id,
    authSubject: user.authSubject,
    email: user.email,
    displayName: user.displayName,
    createdAt: user.createdAt,
  };
  const profile = await getMe(userRecord);
  await logAuthEvent({ userId: user.id, event: "passkey.login.succeeded", ip: getTrustedClientIp(request), userAgent: getRequestUserAgent(request) });
  return { sessionId: session.sessionId, expiresAt: session.expiresAt, user: userRecord, merchants: profile.merchants };
}

export async function startStepUp(userId: string, binding: StepUpBinding, request: Request) {
  const credentials = await listPasskeys(userId);
  if (!credentials.length) throw new ForbiddenError("Registra una Passkey para completar la verificación.", "STEP_UP_REQUIRED");
  const env = getWebAuthnEnv();
  const options = await generateAuthenticationOptions({
    rpID: env.WEBAUTHN_RP_ID,
    allowCredentials: credentials.map((credential) => ({ id: credential.credentialId, transports: credential.transports })),
    userVerification: "required",
    timeout: 60_000,
  });
  const redis = await getAuthRedis();
  const bindingHash = hashStepUpBinding(binding);
  await redis.set(
    sessionScopedChallengeKey(request, "step-up"),
    JSON.stringify({ userId, challenge: options.challenge, bindingHash }),
    { EX: WEBAUTHN_CHALLENGE_TTL_SECONDS },
  );
  return options;
}

export async function verifyStepUp(userId: string, response: AuthenticationResponseJSON, request: Request): Promise<void> {
  const redis = await getAuthRedis();
  const rawChallenge = await redis.getDel(sessionScopedChallengeKey(request, "step-up"));
  let challenge: { userId: string; challenge: string; bindingHash: string } | null = null;
  try {
    if (rawChallenge) challenge = JSON.parse(rawChallenge) as { userId: string; challenge: string; bindingHash: string };
  } catch {
    challenge = null;
  }
  const credential = await findPasskeyByCredential(response.id);
  if (!challenge || challenge.userId !== userId || !credential || credential.userId !== userId) {
    await logAuthEvent({ userId, event: "step_up.failed", ip: getTrustedClientIp(request), userAgent: getRequestUserAgent(request) });
    throw new ForbiddenError("Se requiere una verificación fuerte válida.", "STEP_UP_REQUIRED");
  }
  try {
    const env = getWebAuthnEnv();
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: env.WEBAUTHN_ORIGIN,
      expectedRPID: env.WEBAUTHN_RP_ID,
      credential: passkeyCredential(credential),
      requireUserVerification: true,
    });
    if (!result.verified) throw new Error("Not verified");
    await updatePasskeyCounter(credential.credentialId, result.authenticationInfo.newCounter);
  } catch {
    await logAuthEvent({ userId, event: "step_up.failed", ip: getTrustedClientIp(request), userAgent: getRequestUserAgent(request) });
    throw new ForbiddenError("Se requiere una verificación fuerte válida.", "STEP_UP_REQUIRED");
  }
  const recorded = await recordStepUp(request, challenge.bindingHash);
  if (!recorded) throw new UnauthorizedError("Autenticación requerida");
  await logAuthEvent({ userId, event: "step_up.succeeded", ip: getTrustedClientIp(request), userAgent: getRequestUserAgent(request) });
}

export async function logoutCurrentSession(request: Request): Promise<void> {
  const userId = await revokeCurrentSession(request);
  await logAuthEvent({
    userId,
    event: "session.revoked",
    ip: getTrustedClientIp(request),
    userAgent: getRequestUserAgent(request),
  });
}

export async function logoutAllSessions(userId: string, request: Request): Promise<number> {
  const count = await revokeAllUserSessions(userId);
  await logAuthEvent({
    userId,
    event: "sessions.revoked_all",
    ip: getTrustedClientIp(request),
    userAgent: getRequestUserAgent(request),
    metadata: { count },
  });
  return count;
}
