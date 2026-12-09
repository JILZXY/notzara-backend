import { withTenant } from "@/lib/db";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/http/problem";
import type {
  ContributionDto,
  UpdateContributionInput,
} from "@/modules/contributions/domain/schemas";
import {
  findContributionById,
  updateContributionPayer,
} from "@/modules/contributions/infrastructure/contributions.repository";
import { findPersonById } from "@/modules/people/infrastructure/people.repository";

export async function reassignContributionPayer(
  ctx: { userId: string; merchantId: string },
  contributionId: string,
  input: UpdateContributionInput,
): Promise<ContributionDto> {
  return withTenant(ctx, async (tx) => {
    const found = await findContributionById(tx, ctx.merchantId, contributionId);
    if (!found) {
      throw new NotFoundError("Contribution not found");
    }

    if (found.contribution.status !== "pending") {
      throw new ValidationError(
        "Only pending contributions can be reassigned",
        "CONTRIBUTION_NOT_PENDING",
      );
    }

    if (input.payer_person_id) {
      const payer = await findPersonById(tx, ctx.merchantId, input.payer_person_id);
      if (!payer) {
        throw new NotFoundError("Payer person not found");
      }
      if (payer.anonymized_at !== null) {
        throw new ConflictError("Payer person has been anonymized", "PERSON_ANONYMIZED");
      }
    }

    return updateContributionPayer(tx, contributionId, input.payer_person_id);
  });
}
