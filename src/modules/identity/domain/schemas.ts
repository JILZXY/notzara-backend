import { z } from "zod";
import {
  isoDateTimeSchema,
  uuidSchema,
} from "@/lib/http/dto-primitives";

export const memberRoleSchema = z.enum(["owner", "admin", "staff"]);
export const memberStatusSchema = z.enum(["active", "revoked"]);

export const createFakeSessionSchema = z
  .object({
    auth_subject: z.string().trim().min(1).max(128),
    email: z.string().trim().email().nullable().optional(),
    display_name: z.string().trim().min(1).max(120).default("Usuario Notzara"),
  })
  .strict();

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

export type CreateFakeSessionInput = z.infer<typeof createFakeSessionSchema>;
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
    token: z.string().min(1),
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

export type UserDto = z.infer<typeof userDtoSchema>;
export type UserMerchantDto = z.infer<typeof userMerchantDtoSchema>;
export type MemberDto = z.infer<typeof memberDtoSchema>;
export type SessionResponseDto = z.infer<typeof sessionResponseDtoSchema>;
export type AuthMeResponseDto = z.infer<typeof authMeResponseDtoSchema>;
