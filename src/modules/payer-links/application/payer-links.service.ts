import { withTenant } from "@/lib/db";
import { getAppEnv } from "@/lib/env";
import { ConflictError, GoneError, NotFoundError, ValidationError } from "@/lib/http/problem";
import { findContributionById } from "@/modules/contributions/infrastructure/contributions.repository";
import type {
  CreatePayerLinkInput,
  IssuedPayerLinkDto,
  PayerLinkDto,
  PublicConsentInput,
  PublicPayerLinkViewDto,
  PublicReceiptDto,
} from "@/modules/payer-links/domain/schemas";
import { generatePayerLinkToken, hashPayerLinkToken } from "@/modules/payer-links/domain/token";
import {
  createPayerLink,
  findPayerLinkById,
  getPayerLinkReceiptByHash,
  grantConsentViaLinkHash,
  listContributionPayerLinks,
  openPayerLinkByHash,
  revokePayerLink,
} from "@/modules/payer-links/infrastructure/payer-links.repository";
import type { ConsentDto } from "@/modules/people/domain/schemas";

export async function listMerchantContributionPayerLinks(
  ctx: { userId: string; merchantId: string },
  contributionId: string,
): Promise<PayerLinkDto[]> {
  return withTenant(ctx, async (tx) => {
    const found = await findContributionById(tx, ctx.merchantId, contributionId);
    if (!found) {
      throw new NotFoundError("Contribution not found");
    }
    return listContributionPayerLinks(tx, ctx.merchantId, contributionId);
  });
}

export async function issueContributionPayerLink(
  ctx: { userId: string; merchantId: string },
  contributionId: string,
  input: CreatePayerLinkInput,
): Promise<IssuedPayerLinkDto> {
  const { PUBLIC_BASE_URL } = getAppEnv();
  const baseUrl = PUBLIC_BASE_URL.replace(/\/+$/, "");

  return withTenant(ctx, async (tx) => {
    const found = await findContributionById(tx, ctx.merchantId, contributionId);
    if (!found) {
      throw new NotFoundError("Contribution not found");
    }
    if (found.contribution.status !== "pending") {
      throw new ValidationError(
        "Payer link can only be issued for pending contributions",
        "CONTRIBUTION_NOT_PENDING",
      );
    }
    if (found.purchaseStatus !== "open" && found.purchaseStatus !== "partial") {
      throw new ValidationError(
        "Payer link cannot be issued for closed purchase",
        "PURCHASE_CLOSED",
      );
    }

    const { rawToken, tokenHash } = generatePayerLinkToken();
    const expiresAt = new Date(Date.now() + input.expires_in_seconds * 1000);

    const link = await createPayerLink(tx, {
      merchantId: ctx.merchantId,
      contributionId,
      tokenHash,
      expiresAt,
    });

    return {
      ...link,
      token: rawToken,
      pay_url: `${baseUrl}/pay/${rawToken}`,
    };
  });
}

export async function revokeMerchantPayerLink(
  ctx: { userId: string; merchantId: string },
  payerLinkId: string,
): Promise<PayerLinkDto> {
  return withTenant(ctx, async (tx) => {
    const existing = await findPayerLinkById(tx, ctx.merchantId, payerLinkId);
    if (!existing) {
      throw new NotFoundError("Payer link not found");
    }
    if (existing.revoked_at !== null) {
      return existing;
    }
    return revokePayerLink(tx, payerLinkId);
  });
}

export async function openPublicPayerLink(rawToken: string): Promise<PublicPayerLinkViewDto> {
  const tokenHash = hashPayerLinkToken(rawToken);
  const row = await openPayerLinkByHash(tokenHash);
  if (!row) {
    throw new NotFoundError("Payer link not found");
  }
  if (row.link_status === "revoked") {
    throw new GoneError("Payer link has been revoked", "PAYER_LINK_REVOKED");
  }
  if (row.link_status === "expired") {
    throw new GoneError("Payer link has expired", "PAYER_LINK_EXPIRED");
  }

  return {
    payer_link_id: row.payer_link_id,
    merchant_name: row.merchant_name,
    purchase_id: row.purchase_id,
    purchase_kind: row.purchase_kind,
    purchase_status: row.purchase_status,
    purchase_concept: row.purchase_concept,
    purchase_expires_at: row.purchase_expires_at.toISOString(),
    contribution_id: row.contribution_id,
    contribution_sequence_no: Number(row.contribution_sequence_no),
    contribution_amount_centavos: Number(row.contribution_amount_centavos),
    contribution_concept: row.contribution_concept,
    contribution_status: row.contribution_status,
    contribution_paid_at: row.contribution_paid_at ? row.contribution_paid_at.toISOString() : null,
    has_codi_push_consent: row.has_codi_push_consent,
    link_expires_at: row.link_expires_at.toISOString(),
    last_opened_at: row.last_opened_at ? row.last_opened_at.toISOString() : null,
  };
}

export async function grantConsentFromPublicPayerLink(
  rawToken: string,
  input: PublicConsentInput,
): Promise<ConsentDto> {
  // Check link validity first so revoked/expired cleanly return 410 Gone
  await openPublicPayerLink(rawToken);

  const tokenHash = hashPayerLinkToken(rawToken);
  return grantConsentViaLinkHash({
    tokenHash,
    purpose: input.purpose,
    policyVersion: input.policy_version,
    displayName: input.display_name,
    phoneE164: input.phone_e164,
  });
}

export async function getPublicPayerReceipt(rawToken: string): Promise<PublicReceiptDto> {
  const tokenHash = hashPayerLinkToken(rawToken);
  const row = await getPayerLinkReceiptByHash(tokenHash);
  if (!row) {
    throw new NotFoundError("Payer link not found");
  }
  if (row.link_status === "revoked") {
    throw new GoneError("Payer link has been revoked", "PAYER_LINK_REVOKED");
  }
  if (row.contribution_status !== "paid" || !row.paid_at || !row.payment_tx_id || !row.confirmed_at) {
    if (row.link_status === "expired") {
      throw new GoneError("Payer link has expired", "PAYER_LINK_EXPIRED");
    }
    throw new ConflictError(
      "Receipt is available once the contribution payment is confirmed",
      "RECEIPT_NOT_AVAILABLE",
    );
  }

  return {
    receipt_number: `REC-${row.payment_tx_id.slice(0, 8).toUpperCase()}`,
    merchant_name: row.merchant_name,
    purchase_id: row.purchase_id,
    purchase_concept: row.purchase_concept,
    contribution_id: row.contribution_id,
    sequence_no: Number(row.sequence_no),
    amount_centavos: Number(row.amount_centavos),
    paid_at: row.paid_at.toISOString(),
    confirmed_at: row.confirmed_at.toISOString(),
    issued_at: new Date().toISOString(),
  };
}
