import { z } from "zod";
import {
  isoDateTimeSchema,
  uuidSchema,
} from "@/lib/http/dto-primitives";

export const memberRoleSchema = z.enum(["owner", "admin", "staff"]);
export const memberStatusSchema = z.enum(["active", "revoked"]);

export const registerAccountSchema = z
  .object({
    email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
    password: z.string().min(12).max(128),
    display_name: z.string().trim().min(1).max(120),
  })
  .strict();

export const passwordLoginSchema = z
  .object({
    email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
    password: z.string().min(1).max(128),
  })
  .strict();

export const verifyEmailSchema = z.object({ token: z.string().min(32).max(128) }).strict();
export const resendVerificationSchema = z
  .object({ email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()) })
  .strict();

const webauthnCredentialSchema = z
  .object({
    id: z.string().min(1).max(2048),
    rawId: z.string().min(1).max(2048),
    type: z.literal("public-key"),
    authenticatorAttachment: z.enum(["platform", "cross-platform"]).optional(),
    clientExtensionResults: z.record(z.unknown()),
    response: z.record(z.unknown()),
  })
  .strict();

export const verifyPasskeyRegistrationSchema = z.object({ response: webauthnCredentialSchema }).strict();
export const passkeyLoginOptionsSchema = z.object({ email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()) }).strict();
export const verifyPasskeyLoginSchema = z.object({
  flow_id: z.string().min(32).max(64),
  response: webauthnCredentialSchema,
}).strict();
export const verifyStepUpSchema = z.object({ response: webauthnCredentialSchema }).strict();

export const stepUpBindingSchema = z
  .object({
    purpose: z.enum(["payment", "beneficiary", "bank_account_register", "bank_account_activate", "sensitive_data"]),
    amount_centavos: z.number().int().positive().max(100_000_000_000).optional(),
    destination_account_id: uuidSchema.optional(),
    destination_account: z.string().trim().min(1).max(128).optional(),
  })
  .strict()
  .superRefine((binding, ctx) => {
    if ((binding.purpose === "payment" || binding.purpose === "beneficiary") &&
        (binding.amount_centavos === undefined || binding.destination_account_id === undefined)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["destination_account_id"],
        message: "Payments and beneficiaries require a bound amount and destination account",
      });
    }
    if (binding.purpose === "bank_account_register" && !binding.destination_account) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["destination_account"], message: "Destination account is required" });
    }
    if (binding.purpose === "bank_account_activate" && !binding.destination_account_id) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["destination_account_id"], message: "Destination account is required" });
    }
  });
export const stepUpOptionsRequestSchema = z.object({ binding: stepUpBindingSchema }).strict();

export const passkeyOptionsResponseDtoSchema = z.object({ options: z.record(z.unknown()) }).strict();
export const passkeyLoginOptionsResponseDtoSchema = z.object({
  flow_id: z.string().min(32),
  options: z.record(z.unknown()),
}).strict();
export const passkeyRegisteredResponseDtoSchema = z.object({ status: z.literal("passkey_registered") }).strict();
export const stepUpVerifiedResponseDtoSchema = z.object({ status: z.literal("step_up_verified") }).strict();

export const addMemberSchema = z
  .object({
    auth_subject: z.string().trim().min(1).max(128),
    email: z.string().trim().email().nullable().optional(),
    display_name: z.string().trim().min(1).max(120).default("Miembro Notzara"),
    role: memberRoleSchema,
  })
  .strict();

export const updateMemberSchema = z
  .object({
    role: memberRoleSchema.optional(),
    status: memberStatusSchema.optional(),
  })
  .strict()
  .refine((data) => data.role !== undefined || data.status !== undefined, {
    message: "At least one of role or status must be provided",
  });

export type RegisterAccountInput = z.infer<typeof registerAccountSchema>;
export type PasswordLoginInput = z.infer<typeof passwordLoginSchema>;
export type AddMemberInput = z.infer<typeof addMemberSchema>;
export type UpdateMemberInput = z.infer<typeof updateMemberSchema>;

export const userDtoSchema = z
  .object({
    id: uuidSchema,
    auth_subject: z.string().min(1),
    email: z.string().nullable(),
    display_name: z.string().min(1),
    created_at: isoDateTimeSchema,
  })
  .strict();

export const userMerchantDtoSchema = z
  .object({
    merchant_id: uuidSchema,
    member_id: uuidSchema,
    name: z.string().min(1),
    status: z.enum(["incomplete", "active", "suspended"]),
    timezone: z.string().min(1),
    role: memberRoleSchema,
    created_at: isoDateTimeSchema,
  })
  .strict();

export const memberDtoSchema = z
  .object({
    id: uuidSchema,
    merchant_id: uuidSchema,
    user_id: uuidSchema,
    auth_subject: z.string().min(1),
    email: z.string().nullable(),
    display_name: z.string().min(1),
    role: memberRoleSchema,
    status: memberStatusSchema,
    created_at: isoDateTimeSchema,
    updated_at: isoDateTimeSchema,
  })
  .strict();

export const sessionResponseDtoSchema = z
  .object({
    expires_at: isoDateTimeSchema,
    user: userDtoSchema,
    merchants: z.array(userMerchantDtoSchema),
  })
  .strict();

export const authMeResponseDtoSchema = z
  .object({
    user: userDtoSchema,
    merchants: z.array(userMerchantDtoSchema),
  })
  .strict();

export const clearSessionResponseDtoSchema = z
  .object({
    status: z.literal("signed_out"),
  })
  .strict();

export const registrationResponseDtoSchema = z
  .object({ status: z.literal("verification_required") })
  .strict();

export const emailVerificationResponseDtoSchema = z
  .object({ status: z.literal("email_verified") })
  .strict();

export type UserDto = z.infer<typeof userDtoSchema>;
export type UserMerchantDto = z.infer<typeof userMerchantDtoSchema>;
export type MemberDto = z.infer<typeof memberDtoSchema>;
export type SessionResponseDto = z.infer<typeof sessionResponseDtoSchema>;
export type AuthMeResponseDto = z.infer<typeof authMeResponseDtoSchema>;
