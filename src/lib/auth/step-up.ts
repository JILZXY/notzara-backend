import crypto from "node:crypto";
import type { z } from "zod";
import type { stepUpBindingSchema } from "@/modules/identity/domain/schemas";

export type StepUpBinding = z.infer<typeof stepUpBindingSchema>;

export function hashStepUpBinding(binding: StepUpBinding): string {
  const canonical = JSON.stringify({
    purpose: binding.purpose,
    amount_centavos: binding.amount_centavos ?? null,
    destination_account_id: binding.destination_account_id ?? null,
    destination_account: binding.destination_account ?? null,
  });
  return crypto.createHash("sha256").update(canonical, "utf8").digest("hex");
}
