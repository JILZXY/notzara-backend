import { z } from "zod";
import {
  isoDateTimeSchema,
  nullableIsoDateTimeSchema,
  uuidSchema,
} from "@/lib/http/dto-primitives";

export const bankAccountStatusSchema = z.enum(["pending", "active", "inactive"]);

export const createBankAccountSchema = z
  .object({
    alias: z.string().trim().min(1).max(80),
    provider_account_id: z.string().trim().min(1).max(128),
    clabe_last4: z.string().regex(/^[0-9]{4}$/, "Must be exactly 4 numeric digits"),
    is_test_account: z.boolean().default(false),
  })
  .strict();

export const updateBankAccountSchema = z
  .object({
    alias: z.string().trim().min(1).max(80),
  })
  .strict();

export type CreateBankAccountInput = z.infer<typeof createBankAccountSchema>;
export type UpdateBankAccountInput = z.infer<typeof updateBankAccountSchema>;

export const bankAccountDtoSchema = z
  .object({
    id: uuidSchema,
    merchant_id: uuidSchema,
    provider_account_id: z.string().min(1),
    alias: z.string().min(1),
    clabe_last4: z.string().regex(/^[0-9]{4}$/),
    is_test_account: z.boolean(),
    status: bankAccountStatusSchema,
    activated_at: nullableIsoDateTimeSchema,
    deactivated_at: nullableIsoDateTimeSchema,
    created_at: isoDateTimeSchema,
    updated_at: isoDateTimeSchema,
  })
  .strict();

export type BankAccountDto = z.infer<typeof bankAccountDtoSchema>;
