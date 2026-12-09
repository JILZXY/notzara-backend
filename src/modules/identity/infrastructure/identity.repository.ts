import type { MemberRole, MemberStatus, Prisma } from "@prisma/client";
import { getAppPrisma } from "@/lib/db";
import type { MemberDto, UserMerchantDto } from "@/modules/identity/domain/schemas";

export interface UserRecord {
  id: string;
  authSubject: string;
  email: string | null;
  displayName: string;
  createdAt: Date;
}

interface RawUserRow {
  id: string;
  auth_subject: string;
  email: string | null;
  display_name: string;
  created_at: Date;
}

interface RawUserMerchantRow {
  merchant_id: string;
  member_id: string;
  name: string;
  status: UserMerchantDto["status"];
  timezone: string;
  role: "owner" | "admin" | "staff";
  created_at: Date;
}

function mapUserRow(row: RawUserRow): UserRecord {
  return {
    id: row.id,
    authSubject: row.auth_subject,
    email: row.email,
    displayName: row.display_name,
    createdAt: row.created_at,
  };
}

export async function ensureUserFromIdentity(
  input: { authSubject: string; email?: string | null; displayName: string },
  tx?: Prisma.TransactionClient,
): Promise<UserRecord> {
  const client = tx ?? getAppPrisma();
  const rows = await client.$queryRaw<RawUserRow[]>`
    SELECT id, auth_subject, email, display_name, created_at
    FROM app.ensure_user(${input.authSubject}, ${input.email ?? null}, ${input.displayName})
  `;
  const row = rows[0];
  if (!row) {
    throw new Error("ensure_user returned no rows");
  }
  return mapUserRow(row);
}

export async function listUserMerchants(userId: string): Promise<UserMerchantDto[]> {
  const prisma = getAppPrisma();
  const rows = await prisma.$queryRaw<RawUserMerchantRow[]>`
    SELECT
      merchant_id,
      member_id,
      name,
      status::text AS status,
      timezone,
      role::text AS role,
      created_at
    FROM app.list_user_merchants(${userId}::uuid)
  `;

  return rows.map((row) => ({
    merchant_id: row.merchant_id,
    member_id: row.member_id,
    name: row.name,
    status: row.status,
    timezone: row.timezone,
    role: row.role,
    created_at: row.created_at.toISOString(),
  }));
}

export async function listMerchantMembers(
  tx: Prisma.TransactionClient,
  merchantId: string,
): Promise<MemberDto[]> {
  const rows = await tx.merchantMember.findMany({
    where: { merchantId },
    include: { user: true },
    orderBy: { createdAt: "asc" },
  });

  return rows.map((row) => ({
    id: row.id,
    merchant_id: row.merchantId,
    user_id: row.userId,
    auth_subject: row.user.authSubject,
    email: row.user.email,
    display_name: row.user.displayName,
    role: row.role,
    status: row.status,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  }));
}

export async function findMerchantMemberById(
  tx: Prisma.TransactionClient,
  merchantId: string,
  memberId: string,
): Promise<MemberDto | null> {
  const row = await tx.merchantMember.findFirst({
    where: { id: memberId, merchantId },
    include: { user: true },
  });
  if (!row) {
    return null;
  }

  return {
    id: row.id,
    merchant_id: row.merchantId,
    user_id: row.userId,
    auth_subject: row.user.authSubject,
    email: row.user.email,
    display_name: row.user.displayName,
    role: row.role,
    status: row.status,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export async function countActiveOwners(
  tx: Prisma.TransactionClient,
  merchantId: string,
): Promise<number> {
  return tx.merchantMember.count({
    where: {
      merchantId,
      role: "owner",
      status: "active",
    },
  });
}

export async function createMerchantMember(
  tx: Prisma.TransactionClient,
  input: {
    merchantId: string;
    userId: string;
    role: MemberRole;
  },
): Promise<MemberDto> {
  const created = await tx.merchantMember.create({
    data: {
      merchantId: input.merchantId,
      userId: input.userId,
      role: input.role,
      status: "active",
    },
    include: { user: true },
  });

  return {
    id: created.id,
    merchant_id: created.merchantId,
    user_id: created.userId,
    auth_subject: created.user.authSubject,
    email: created.user.email,
    display_name: created.user.displayName,
    role: created.role,
    status: created.status,
    created_at: created.createdAt.toISOString(),
    updated_at: created.updatedAt.toISOString(),
  };
}

export async function updateMerchantMember(
  tx: Prisma.TransactionClient,
  input: {
    memberId: string;
    role?: MemberRole;
    status?: MemberStatus;
  },
): Promise<MemberDto> {
  const updated = await tx.merchantMember.update({
    where: { id: input.memberId },
    data: {
      ...(input.role !== undefined ? { role: input.role } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      updatedAt: new Date(),
    },
    include: { user: true },
  });

  return {
    id: updated.id,
    merchant_id: updated.merchantId,
    user_id: updated.userId,
    auth_subject: updated.user.authSubject,
    email: updated.user.email,
    display_name: updated.user.displayName,
    role: updated.role,
    status: updated.status,
    created_at: updated.createdAt.toISOString(),
    updated_at: updated.updatedAt.toISOString(),
  };
}
