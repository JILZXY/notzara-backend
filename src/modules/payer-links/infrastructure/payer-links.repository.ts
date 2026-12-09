import type { PayerLink, Prisma } from "@prisma/client";
import { getAppPrisma } from "@/lib/db";
import type { PayerLinkDto, PublicPayerLinkViewDto } from "@/modules/payer-links/domain/schemas";
import type { ConsentDto } from "@/modules/people/domain/schemas";

export interface RawOpenPayerLinkRow {
  link_status: "active" | "revoked" | "expired";
  payer_link_id: string;
  merchant_name: string;
  purchase_id: string;
  purchase_kind: PublicPayerLinkViewDto["purchase_kind"];
  purchase_status: PublicPayerLinkViewDto["purchase_status"];
  purchase_concept: string;
  purchase_expires_at: Date;
  contribution_id: string;
  contribution_sequence_no: number;
  contribution_amount_centavos: bigint;
  contribution_concept: string;
  contribution_status: PublicPayerLinkViewDto["contribution_status"];
  contribution_paid_at: Date | null;
  has_codi_push_consent: boolean;
  link_expires_at: Date;
  revoked_at: Date | null;
  last_opened_at: Date | null;
}

export interface RawConsentRow {
  id: string;
  merchant_id: string;
  person_id: string;
  purpose: "codi_push" | "payment_reminder" | "recurring_notice";
  channel: "payer_link" | "web" | "in_person";
  policy_version: string;
  granted_at: Date;
  revoked_at: Date | null;
  created_at: Date;
}

export interface RawPayerLinkReceiptRow {
  link_status: "active" | "revoked" | "expired";
  merchant_name: string;
  purchase_id: string;
  purchase_concept: string;
  contribution_id: string;
  sequence_no: number;
  amount_centavos: bigint;
  contribution_status: string;
  paid_at: Date | null;
  payment_tx_id: string | null;
  confirmed_at: Date | null;
}

export function mapPayerLinkDto(row: PayerLink): PayerLinkDto {
  return {
    id: row.id,
    merchant_id: row.merchantId,
    contribution_id: row.contributionId,
    expires_at: row.expiresAt.toISOString(),
    revoked_at: row.revokedAt ? row.revokedAt.toISOString() : null,
    last_opened_at: row.lastOpenedAt ? row.lastOpenedAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
  };
}

export async function listContributionPayerLinks(
  tx: Prisma.TransactionClient,
  merchantId: string,
  contributionId: string,
): Promise<PayerLinkDto[]> {
  const rows = await tx.payerLink.findMany({
    where: { merchantId, contributionId },
    orderBy: { createdAt: "desc" },
  });
  return rows.map(mapPayerLinkDto);
}

export async function findPayerLinkById(
  tx: Prisma.TransactionClient,
  merchantId: string,
  payerLinkId: string,
): Promise<PayerLinkDto | null> {
  const row = await tx.payerLink.findFirst({
    where: { id: payerLinkId, merchantId },
  });
  return row ? mapPayerLinkDto(row) : null;
}

export async function createPayerLink(
  tx: Prisma.TransactionClient,
  input: {
    merchantId: string;
    contributionId: string;
    tokenHash: string;
    expiresAt: Date;
  },
): Promise<PayerLinkDto> {
  const row = await tx.payerLink.create({
    data: {
      merchantId: input.merchantId,
      contributionId: input.contributionId,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
    },
  });
  return mapPayerLinkDto(row);
}

export async function revokePayerLink(
  tx: Prisma.TransactionClient,
  payerLinkId: string,
): Promise<PayerLinkDto> {
  const row = await tx.payerLink.update({
    where: { id: payerLinkId },
    data: { revokedAt: new Date() },
  });
  return mapPayerLinkDto(row);
}

export async function openPayerLinkByHash(tokenHash: string): Promise<RawOpenPayerLinkRow | null> {
  const prisma = getAppPrisma();
  const rows = await prisma.$queryRaw<RawOpenPayerLinkRow[]>`
    SELECT
      link_status,
      payer_link_id,
      merchant_name,
      purchase_id,
      purchase_kind,
      purchase_status,
      purchase_concept,
      purchase_expires_at,
      contribution_id,
      contribution_sequence_no,
      contribution_amount_centavos,
      contribution_concept,
      contribution_status,
      contribution_paid_at,
      has_codi_push_consent,
      link_expires_at,
      revoked_at,
      last_opened_at
    FROM app.open_payer_link(${tokenHash})
  `;
  return rows[0] ?? null;
}

export async function grantConsentViaLinkHash(input: {
  tokenHash: string;
  purpose: "codi_push" | "payment_reminder" | "recurring_notice";
  policyVersion: string;
  displayName?: string;
  phoneE164?: string | null;
}): Promise<ConsentDto> {
  const prisma = getAppPrisma();
  const rows = await prisma.$queryRaw<RawConsentRow[]>`
    SELECT
      id,
      merchant_id,
      person_id,
      purpose::text AS purpose,
      channel::text AS channel,
      policy_version,
      granted_at,
      revoked_at,
      created_at
    FROM app.grant_consent_via_payer_link(
      ${input.tokenHash},
      ${input.purpose}::app.consent_purpose,
      ${input.policyVersion},
      ${input.displayName ?? null},
      ${input.phoneE164 ?? null}
    )
  `;
  const row = rows[0];
  if (!row) {
    throw new Error("grant_consent_via_payer_link returned no rows");
  }

  return {
    id: row.id,
    merchant_id: row.merchant_id,
    person_id: row.person_id,
    purpose: row.purpose,
    channel: row.channel,
    policy_version: row.policy_version,
    granted_at: row.granted_at.toISOString(),
    revoked_at: row.revoked_at ? row.revoked_at.toISOString() : null,
    created_at: row.created_at.toISOString(),
  };
}

export async function getPayerLinkReceiptByHash(
  tokenHash: string,
): Promise<RawPayerLinkReceiptRow | null> {
  const prisma = getAppPrisma();
  const rows = await prisma.$queryRaw<RawPayerLinkReceiptRow[]>`
    SELECT
      link_status,
      merchant_name,
      purchase_id,
      purchase_concept,
      contribution_id,
      sequence_no,
      amount_centavos,
      contribution_status,
      paid_at,
      payment_tx_id,
      confirmed_at
    FROM app.get_payer_link_receipt(${tokenHash})
  `;
  return rows[0] ?? null;
}
