import type { Consent, ConsentChannel, ConsentPurpose, Person, Prisma } from "@prisma/client";
import { buildCursorWhere, toCursorPage, type PaginationParams } from "@/lib/http/pagination";
import type { ConsentDto, PersonDto } from "@/modules/people/domain/schemas";

interface RawPersonRow {
  id: string;
  merchant_id: string;
  display_name: string;
  phone_e164: string | null;
  email: string | null;
  anonymized_at: Date | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

export function mapPersonDto(row: Person): PersonDto {
  return {
    id: row.id,
    merchant_id: row.merchantId,
    display_name: row.displayName,
    phone_e164: row.phoneE164,
    email: row.email,
    anonymized_at: row.anonymizedAt ? row.anonymizedAt.toISOString() : null,
    version: row.version,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

export function mapConsentDto(row: Consent): ConsentDto {
  return {
    id: row.id,
    merchant_id: row.merchantId,
    person_id: row.personId,
    purpose: row.purpose,
    channel: row.channel,
    policy_version: row.policyVersion,
    granted_at: row.grantedAt.toISOString(),
    revoked_at: row.revokedAt ? row.revokedAt.toISOString() : null,
    created_at: row.createdAt.toISOString(),
  };
}

export async function listPeople(
  tx: Prisma.TransactionClient,
  merchantId: string,
  pagination: PaginationParams,
): Promise<{ items: PersonDto[]; next_cursor: string | null }> {
  const rows = await tx.person.findMany({
    where: {
      merchantId,
      ...buildCursorWhere(pagination.cursor),
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: pagination.limit + 1,
  });

  return toCursorPage(rows, pagination.limit, mapPersonDto);
}

export async function findPersonById(
  tx: Prisma.TransactionClient,
  merchantId: string,
  personId: string,
): Promise<PersonDto | null> {
  const row = await tx.person.findFirst({
    where: { id: personId, merchantId },
  });
  return row ? mapPersonDto(row) : null;
}

export async function createPerson(
  tx: Prisma.TransactionClient,
  input: {
    merchantId: string;
    displayName: string;
    phoneE164: string | null;
    email: string | null;
  },
): Promise<PersonDto> {
  const row = await tx.person.create({
    data: {
      merchantId: input.merchantId,
      displayName: input.displayName,
      phoneE164: input.phoneE164,
      email: input.email,
    },
  });
  return mapPersonDto(row);
}

export async function updatePersonWithVersion(
  tx: Prisma.TransactionClient,
  input: {
    merchantId: string;
    personId: string;
    expectedVersion: number;
    displayName?: string;
    phoneE164?: string | null;
    email?: string | null;
  },
): Promise<PersonDto | null> {
  const updated = await tx.person.updateMany({
    where: {
      id: input.personId,
      merchantId: input.merchantId,
      version: input.expectedVersion,
      anonymizedAt: null,
    },
    data: {
      ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
      ...(input.phoneE164 !== undefined ? { phoneE164: input.phoneE164 } : {}),
      ...(input.email !== undefined ? { email: input.email } : {}),
      version: { increment: 1 },
      updatedAt: new Date(),
    },
  });

  if (updated.count === 0) {
    return null;
  }

  return findPersonById(tx, input.merchantId, input.personId);
}

export async function anonymizePerson(
  tx: Prisma.TransactionClient,
  personId: string,
): Promise<PersonDto> {
  const rows = await tx.$queryRaw<RawPersonRow[]>`
    SELECT
      id,
      merchant_id,
      display_name,
      phone_e164,
      email,
      anonymized_at,
      version,
      created_at,
      updated_at
    FROM app.anonymize_person(${personId}::uuid)
  `;
  const row = rows[0];
  if (!row) {
    throw new Error("anonymize_person returned no rows");
  }

  return {
    id: row.id,
    merchant_id: row.merchant_id,
    display_name: row.display_name,
    phone_e164: row.phone_e164,
    email: row.email,
    anonymized_at: row.anonymized_at ? row.anonymized_at.toISOString() : null,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

export async function listPersonConsents(
  tx: Prisma.TransactionClient,
  merchantId: string,
  personId: string,
): Promise<ConsentDto[]> {
  const rows = await tx.consent.findMany({
    where: { merchantId, personId },
    orderBy: [{ grantedAt: "asc" }, { id: "asc" }],
  });
  return rows.map(mapConsentDto);
}

export async function createConsent(
  tx: Prisma.TransactionClient,
  input: {
    merchantId: string;
    personId: string;
    purpose: ConsentPurpose;
    channel: ConsentChannel;
    policyVersion: string;
  },
): Promise<ConsentDto> {
  const row = await tx.consent.create({
    data: {
      merchantId: input.merchantId,
      personId: input.personId,
      purpose: input.purpose,
      channel: input.channel,
      policyVersion: input.policyVersion,
    },
  });
  return mapConsentDto(row);
}

export async function findConsentById(
  tx: Prisma.TransactionClient,
  merchantId: string,
  personId: string,
  consentId: string,
): Promise<ConsentDto | null> {
  const row = await tx.consent.findFirst({
    where: { id: consentId, personId, merchantId },
  });
  return row ? mapConsentDto(row) : null;
}

export async function revokeConsent(
  tx: Prisma.TransactionClient,
  consentId: string,
): Promise<ConsentDto> {
  const row = await tx.consent.update({
    where: { id: consentId },
    data: { revokedAt: new Date() },
  });
  return mapConsentDto(row);
}
