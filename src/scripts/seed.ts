import { disconnectAllDb, getAppPrisma, withTenant } from "../lib/db";
import { getAppEnv } from "../lib/env";

interface RawUserRow {
  id: string;
}

interface RawUserMerchantRow {
  merchant_id: string;
  name: string;
}

interface RawCreateMerchantRow {
  merchant_id: string;
}

const PILOT_MERCHANT_NAME = "Fonda Notzara Piloto";
const PILOT_PRODUCT_NAME = "Comida corrida piloto";
const PILOT_SCALED_PRODUCT_NAME = "Aportación demo escalada ($0.01 MXN)";
const PILOT_PLAN_NAME = "Mensualidad taller piloto";
const PILOT_BENEFICIARY_NAME = "Beneficiario Piloto";

function resolveTestBankAccountProviderId(): string {
  const raw = process.env.PEY_BANK_ACCOUNT_ID?.trim();
  if (!raw || raw.startsWith("replace-with-")) {
    return "pey_pilot_test_account";
  }
  return raw;
}

async function ensureUser(authSubject: string, email: string, displayName: string): Promise<string> {
  const prisma = getAppPrisma();
  const rows = await prisma.$queryRaw<RawUserRow[]>`
    SELECT id
    FROM app.ensure_user(${authSubject}, ${email}, ${displayName})
  `;
  const row = rows[0];
  if (!row) {
    throw new Error(`Failed to ensure user for ${authSubject}`);
  }
  return row.id;
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production" && process.env.ALLOW_DEMO_SEED !== "true") {
    throw new Error("Refusing to run demo seed in production without ALLOW_DEMO_SEED=true");
  }

  // Validate required app DB config without logging secrets
  getAppEnv();

  const prisma = getAppPrisma();
  const ownerUserId = await ensureUser(
    "pilot:owner",
    "owner@piloto.notzara.local",
    "Propietario Piloto",
  );
  const adminUserId = await ensureUser(
    "pilot:admin",
    "admin@piloto.notzara.local",
    "Admin Piloto",
  );
  const staffUserId = await ensureUser(
    "pilot:staff",
    "staff@piloto.notzara.local",
    "Staff Piloto",
  );

  const existingMerchants = await prisma.$queryRaw<RawUserMerchantRow[]>`
    SELECT merchant_id, name
    FROM app.list_user_merchants(${ownerUserId}::uuid)
  `;

  let merchantId = existingMerchants.find((m) => m.name === PILOT_MERCHANT_NAME)?.merchant_id;
  if (!merchantId) {
    const created = await prisma.$queryRaw<RawCreateMerchantRow[]>`
      SELECT merchant_id
      FROM app.create_merchant(${ownerUserId}::uuid, ${PILOT_MERCHANT_NAME}, 'America/Mexico_City')
    `;
    merchantId = created[0]?.merchant_id;
  }

  if (!merchantId) {
    throw new Error("Failed to resolve pilot merchant");
  }

  const testProviderAccountId = resolveTestBankAccountProviderId();

  const summary = await withTenant({ userId: ownerUserId, merchantId }, async (tx) => {
    for (const member of [
      { userId: adminUserId, role: "admin" as const },
      { userId: staffUserId, role: "staff" as const },
    ]) {
      const existingMember = await tx.merchantMember.findUnique({
        where: {
          merchantId_userId: {
            merchantId,
            userId: member.userId,
          },
        },
      });
      if (!existingMember) {
        await tx.merchantMember.create({
          data: {
            merchantId,
            userId: member.userId,
            role: member.role,
            status: "active",
          },
        });
      }
    }

    let bankAccount = await tx.merchantBankAccount.findFirst({
      where: { merchantId, isTestAccount: true },
      orderBy: { createdAt: "asc" },
    });

    if (!bankAccount) {
      bankAccount = await tx.merchantBankAccount.create({
        data: {
          merchantId,
          peyBankAccountId: testProviderAccountId,
          alias: "Cuenta de prueba Pey ($0.01 MXN)",
          clabeLast4: "0001",
          isTestAccount: true,
        },
      });
    }

    const activeAccount = await tx.merchantBankAccount.findFirst({
      where: { merchantId, status: "active" },
    });

    if (!activeAccount && bankAccount.status !== "active") {
      await tx.$queryRaw`
        SELECT id FROM app.activate_bank_account(${bankAccount.id}::uuid)
      `;
    }

    let product = await tx.product.findFirst({
      where: { merchantId, name: PILOT_PRODUCT_NAME },
    });
    if (!product) {
      product = await tx.product.create({
        data: {
          merchantId,
          name: PILOT_PRODUCT_NAME,
          description: "Platillo del día (piloto)",
          priceCentavos: 4000n,
          isSolidaryEligible: true,
          active: true,
        },
      });
    }

    let scaledProduct = await tx.product.findFirst({
      where: { merchantId, name: PILOT_SCALED_PRODUCT_NAME },
    });
    if (!scaledProduct) {
      scaledProduct = await tx.product.create({
        data: {
          merchantId,
          name: PILOT_SCALED_PRODUCT_NAME,
          description: "Unidad escalada de $0.01 MXN para guion de demo sin reembolso",
          priceCentavos: 1n,
          isSolidaryEligible: true,
          active: true,
        },
      });
    }

    let plan = await tx.plan.findFirst({
      where: { merchantId, name: PILOT_PLAN_NAME },
    });
    if (!plan) {
      plan = await tx.plan.create({
        data: {
          merchantId,
          name: PILOT_PLAN_NAME,
          amountCentavos: 25000n,
          billingDay: 5,
          active: true,
        },
      });
    }

    let beneficiary = await tx.person.findFirst({
      where: { merchantId, displayName: PILOT_BENEFICIARY_NAME },
    });
    if (!beneficiary) {
      beneficiary = await tx.person.create({
        data: {
          merchantId,
          displayName: PILOT_BENEFICIARY_NAME,
          phoneE164: "+525500000001",
          email: "beneficiario@piloto.notzara.local",
        },
      });
    }

    let subscription = await tx.subscription.findFirst({
      where: {
        merchantId,
        planId: plan.id,
        beneficiaryPersonId: beneficiary.id,
        status: { in: ["active", "paused"] },
      },
    });
    if (!subscription) {
      subscription = await tx.subscription.create({
        data: {
          merchantId,
          planId: plan.id,
          beneficiaryPersonId: beneficiary.id,
          status: "active",
        },
      });
    }

    return {
      merchantId,
      ownerUserId,
      adminUserId,
      staffUserId,
      bankAccountId: bankAccount.id,
      productId: product.id,
      scaledProductId: scaledProduct.id,
      planId: plan.id,
      beneficiaryPersonId: beneficiary.id,
      subscriptionId: subscription.id,
    };
  });

  console.log("Pilot merchant seed completed:", JSON.stringify(summary));
}

main()
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Unknown seed error";
    console.error(`Seed failed: ${message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectAllDb();
  });
