import { withTenant } from "@/lib/db";
import type { PaginationParams } from "@/lib/http/pagination";
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  PreconditionFailedError,
} from "@/lib/http/problem";
import type {
  ConsentDto,
  CreateConsentInput,
  CreatePersonInput,
  PersonDto,
  UpdatePersonInput,
} from "@/modules/people/domain/schemas";
import {
  anonymizePerson,
  createConsent,
  createPerson,
  findConsentById,
  findPersonById,
  listPeople,
  listPersonConsents,
  revokeConsent,
  updatePersonWithVersion,
} from "@/modules/people/infrastructure/people.repository";

export async function listMerchantPeople(
  ctx: { userId: string; merchantId: string },
  pagination: PaginationParams,
): Promise<{ items: PersonDto[]; next_cursor: string | null }> {
  return withTenant(ctx, async (tx) => listPeople(tx, ctx.merchantId, pagination));
}

export async function getMerchantPerson(
  ctx: { userId: string; merchantId: string },
  personId: string,
): Promise<PersonDto> {
  return withTenant(ctx, async (tx) => {
    const person = await findPersonById(tx, ctx.merchantId, personId);
    if (!person) {
      throw new NotFoundError("Person not found");
    }
    return person;
  });
}

export async function createMerchantPerson(
  ctx: { userId: string; merchantId: string },
  input: CreatePersonInput,
): Promise<PersonDto> {
  return withTenant(ctx, async (tx) =>
    createPerson(tx, {
      merchantId: ctx.merchantId,
      displayName: input.display_name,
      phoneE164: input.phone_e164 ?? null,
      email: input.email ?? null,
    }),
  );
}

export async function updateMerchantPerson(
  ctx: { userId: string; merchantId: string },
  personId: string,
  expectedVersion: number,
  input: UpdatePersonInput,
): Promise<PersonDto> {
  return withTenant(ctx, async (tx) => {
    const existing = await findPersonById(tx, ctx.merchantId, personId);
    if (!existing) {
      throw new NotFoundError("Person not found");
    }
    if (existing.anonymized_at !== null) {
      throw new ConflictError("Anonymized person cannot be modified", "PERSON_ANONYMIZED");
    }

    const updated = await updatePersonWithVersion(tx, {
      merchantId: ctx.merchantId,
      personId,
      expectedVersion,
      displayName: input.display_name,
      phoneE164: input.phone_e164,
      email: input.email,
    });

    if (!updated) {
      throw new PreconditionFailedError("Person ETag does not match current version");
    }

    return updated;
  });
}

export async function anonymizeMerchantPerson(
  ctx: { userId: string; merchantId: string },
  personId: string,
): Promise<PersonDto> {
  return withTenant(ctx, async (tx, session) => {
    if (session.role !== "owner" && session.role !== "admin") {
      throw new ForbiddenError("Only owner or admin can anonymize a person");
    }
    return anonymizePerson(tx, personId);
  });
}

export async function listConsentsForPerson(
  ctx: { userId: string; merchantId: string },
  personId: string,
): Promise<ConsentDto[]> {
  return withTenant(ctx, async (tx) => {
    const person = await findPersonById(tx, ctx.merchantId, personId);
    if (!person) {
      throw new NotFoundError("Person not found");
    }
    return listPersonConsents(tx, ctx.merchantId, personId);
  });
}

export async function grantConsentForPerson(
  ctx: { userId: string; merchantId: string },
  personId: string,
  input: CreateConsentInput,
): Promise<ConsentDto> {
  return withTenant(ctx, async (tx) => {
    const person = await findPersonById(tx, ctx.merchantId, personId);
    if (!person) {
      throw new NotFoundError("Person not found");
    }
    if (person.anonymized_at !== null) {
      throw new ConflictError("Cannot grant consent for anonymized person", "PERSON_ANONYMIZED");
    }

    return createConsent(tx, {
      merchantId: ctx.merchantId,
      personId,
      purpose: input.purpose,
      channel: input.channel,
      policyVersion: input.policy_version,
    });
  });
}

export async function revokeConsentForPerson(
  ctx: { userId: string; merchantId: string },
  personId: string,
  consentId: string,
): Promise<ConsentDto> {
  return withTenant(ctx, async (tx) => {
    const existing = await findConsentById(tx, ctx.merchantId, personId, consentId);
    if (!existing) {
      throw new NotFoundError("Consent not found");
    }
    if (existing.revoked_at !== null) {
      return existing;
    }
    return revokeConsent(tx, consentId);
  });
}
