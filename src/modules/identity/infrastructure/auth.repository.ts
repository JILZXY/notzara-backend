import crypto from "node:crypto";
import { getAppPrisma } from "@/lib/db";
import type { UserRecord } from "@/modules/identity/infrastructure/identity.repository";

export interface PasswordUserRecord extends UserRecord {
  passwordHash: string | null;
  emailVerifiedAt: Date | null;
}

interface RawPasswordUserRow {
  id: string;
  auth_subject: string;
  email: string | null;
  password_hash: string | null;
  email_verified_at: Date | null;
  display_name: string;
  created_at: Date;
}

interface RawUserRow {
  id: string;
  auth_subject: string;
  email: string | null;
  display_name: string;
  created_at: Date;
}

export interface PasskeyRecord {
  credentialId: string;
  publicKey: Buffer;
  signCount: number;
  transports: string[];
  deviceType: "singleDevice" | "multiDevice";
  backedUp: boolean;
}

function mapPasswordUser(row: RawPasswordUserRow): PasswordUserRecord {
  return {
    id: row.id,
    authSubject: row.auth_subject,
    email: row.email,
    passwordHash: row.password_hash,
    emailVerifiedAt: row.email_verified_at,
    displayName: row.display_name,
    createdAt: row.created_at,
  };
}

export async function registerPasswordUser(input: {
  email: string;
  passwordHash: string;
  displayName: string;
}): Promise<string | null> {
  const authSubject = `password:${crypto.randomUUID()}`;
  const rows = await getAppPrisma().$queryRaw<Array<{ user_id: string | null }>>`
    SELECT app.auth_register_user(
      ${authSubject}, ${input.email}, ${input.passwordHash}, ${input.displayName}
    ) AS user_id
  `;
  return rows[0]?.user_id ?? null;
}

export async function findPasswordUserByEmail(email: string): Promise<PasswordUserRecord | null> {
  const rows = await getAppPrisma().$queryRaw<RawPasswordUserRow[]>`
    SELECT id, auth_subject, email, password_hash, email_verified_at, display_name, created_at
    FROM app.auth_find_user_by_email(${email})
  `;
  return rows[0] ? mapPasswordUser(rows[0]) : null;
}

export async function findAuthUserById(userId: string): Promise<UserRecord | null> {
  const rows = await getAppPrisma().$queryRaw<RawUserRow[]>`
    SELECT id, auth_subject, email, display_name, created_at
    FROM app.auth_find_user_by_id(${userId}::uuid)
  `;
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    authSubject: row.auth_subject,
    email: row.email,
    displayName: row.display_name,
    createdAt: row.created_at,
  };
}

export async function markEmailVerified(userId: string): Promise<boolean> {
  const rows = await getAppPrisma().$queryRaw<Array<{ auth_mark_email_verified: boolean }>>`
    SELECT app.auth_mark_email_verified(${userId}::uuid)
  `;
  return Boolean(rows[0]?.auth_mark_email_verified);
}

export async function listPasskeys(userId: string): Promise<PasskeyRecord[]> {
  const rows = await getAppPrisma().$queryRaw<Array<{
    credential_id: string;
    public_key: Buffer;
    sign_count: bigint;
    transports: string[];
    device_type: "singleDevice" | "multiDevice";
    backed_up: boolean;
  }>>`
    SELECT credential_id, public_key, sign_count, transports, device_type, backed_up
    FROM app.auth_list_passkeys(${userId}::uuid)
  `;
  return rows.map((row) => ({
    credentialId: row.credential_id,
    publicKey: row.public_key,
    signCount: Number(row.sign_count),
    transports: row.transports,
    deviceType: row.device_type,
    backedUp: row.backed_up,
  }));
}

export async function findPasskeyByCredential(credentialId: string): Promise<(PasskeyRecord & { userId: string }) | null> {
  const rows = await getAppPrisma().$queryRaw<Array<{
    user_id: string;
    credential_id: string;
    public_key: Buffer;
    sign_count: bigint;
    transports: string[];
    device_type: "singleDevice" | "multiDevice";
    backed_up: boolean;
  }>>`
    SELECT user_id, credential_id, public_key, sign_count, transports, device_type, backed_up
    FROM app.auth_find_passkey_by_credential(${credentialId})
  `;
  const row = rows[0];
  if (!row) return null;
  return {
    userId: row.user_id,
    credentialId: row.credential_id,
    publicKey: row.public_key,
    signCount: Number(row.sign_count),
    transports: row.transports,
    deviceType: row.device_type,
    backedUp: row.backed_up,
  };
}

export async function savePasskey(input: {
  userId: string;
  credentialId: string;
  publicKey: Buffer;
  signCount: number;
  transports: string[];
  deviceType: "singleDevice" | "multiDevice";
  backedUp: boolean;
}): Promise<void> {
  await getAppPrisma().$executeRaw`
    SELECT app.auth_save_passkey(
      ${input.userId}::uuid, ${input.credentialId}, ${input.publicKey}, ${BigInt(input.signCount)},
      ${input.transports}, ${input.deviceType}, ${input.backedUp}
    )
  `;
}

export async function updatePasskeyCounter(credentialId: string, signCount: number): Promise<void> {
  await getAppPrisma().$executeRaw`
    SELECT app.auth_update_passkey_counter(${credentialId}, ${BigInt(signCount)})
  `;
}

export async function logAuthEvent(input: {
  userId?: string | null;
  event: string;
  ip?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, string | number | boolean | null>;
}): Promise<void> {
  const metadata = JSON.stringify(input.metadata ?? {});
  await getAppPrisma().$executeRaw`
    SELECT app.auth_log_event(
      ${input.userId ?? null}::uuid, ${input.event}, ${input.ip ?? null}::inet,
      ${input.userAgent?.slice(0, 512) ?? null}, ${metadata}::jsonb
    )
  `;
}
