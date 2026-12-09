import { Prisma, PrismaClient } from "@prisma/client";
import { Pool } from "pg";
import { getAppEnv, getSystemDatabaseUrl } from "./env";

const globalForDb = globalThis as unknown as {
  notzaraAppPool?: Pool;
  notzaraAppPrisma?: PrismaClient;
  notzaraSystemPrisma?: PrismaClient;
};

export interface TenantContext {
  userId: string;
  merchantId: string;
}

export interface TenantSession {
  memberId: string;
  userId: string;
  merchantId: string;
  role: "owner" | "admin" | "staff";
}

interface RawUseTenantRow {
  member_id: string;
  user_id: string;
  merchant_id: string;
  role: "owner" | "admin" | "staff";
}

export function getAppPool(): Pool {
  if (!globalForDb.notzaraAppPool) {
    const { DATABASE_URL } = getAppEnv();
    globalForDb.notzaraAppPool = new Pool({
      connectionString: DATABASE_URL,
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    });
  }
  return globalForDb.notzaraAppPool;
}

export function getAppPrisma(): PrismaClient {
  if (!globalForDb.notzaraAppPrisma) {
    const { DATABASE_URL } = getAppEnv();
    globalForDb.notzaraAppPrisma = new PrismaClient({
      datasources: {
        db: { url: DATABASE_URL },
      },
    });
  }
  return globalForDb.notzaraAppPrisma;
}

export function getSystemPrisma(): PrismaClient {
  if (!globalForDb.notzaraSystemPrisma) {
    const url = getSystemDatabaseUrl();
    globalForDb.notzaraSystemPrisma = new PrismaClient({
      datasources: {
        db: { url },
      },
    });
  }
  return globalForDb.notzaraSystemPrisma;
}

export async function withTenant<T>(
  ctx: TenantContext,
  fn: (tx: Prisma.TransactionClient, session: TenantSession) => Promise<T>,
): Promise<T> {
  const prisma = getAppPrisma();
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<RawUseTenantRow[]>`
      SELECT member_id, user_id, merchant_id, role::text AS role
      FROM app.use_tenant(${ctx.userId}::uuid, ${ctx.merchantId}::uuid)
    `;
    const row = rows[0];
    if (!row) {
      throw new Error("use_tenant returned no rows");
    }
    return fn(tx, {
      memberId: row.member_id,
      userId: row.user_id,
      merchantId: row.merchant_id,
      role: row.role,
    });
  });
}

export async function checkDatabaseHealth(): Promise<boolean> {
  try {
    const pool = getAppPool();
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}

export async function disconnectAllDb(): Promise<void> {
  await Promise.all([
    globalForDb.notzaraAppPrisma?.$disconnect(),
    globalForDb.notzaraSystemPrisma?.$disconnect(),
    globalForDb.notzaraAppPool?.end(),
  ]);
  globalForDb.notzaraAppPrisma = undefined;
  globalForDb.notzaraSystemPrisma = undefined;
  globalForDb.notzaraAppPool = undefined;
}
