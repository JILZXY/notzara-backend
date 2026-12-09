import { issueSessionToken } from "@/lib/auth/session";
import { withTenant } from "@/lib/db";
import { getAuthEnv } from "@/lib/env";
import { ConflictError, ForbiddenError, NotFoundError } from "@/lib/http/problem";
import type {
  AddMemberInput,
  CreateFakeSessionInput,
  MemberDto,
  UpdateMemberInput,
  UserDto,
  UserMerchantDto,
} from "@/modules/identity/domain/schemas";
import {
  countActiveOwners,
  createMerchantMember,
  ensureUserFromIdentity,
  findMerchantMemberById,
  listMerchantMembers,
  listUserMerchants,
  updateMerchantMember,
  type UserRecord,
} from "@/modules/identity/infrastructure/identity.repository";

export function toUserDto(user: UserRecord): UserDto {
  return {
    id: user.id,
    auth_subject: user.authSubject,
    email: user.email,
    display_name: user.displayName,
    created_at: user.createdAt.toISOString(),
  };
}

export async function signInFakeUser(input: CreateFakeSessionInput): Promise<{
  token: string;
  expires_at: string;
  user: UserDto;
  merchants: UserMerchantDto[];
}> {
  const authEnv = getAuthEnv();
  if (authEnv.AUTH_PROVIDER !== "fake") {
    throw new ForbiddenError("Fake sign-in is disabled when AUTH_PROVIDER is not fake", "AUTH_PROVIDER_DISABLED");
  }

  const user = await ensureUserFromIdentity({
    authSubject: input.auth_subject,
    email: input.email ?? null,
    displayName: input.display_name,
  });

  const { token, expiresAt } = issueSessionToken({
    authSubject: user.authSubject,
    email: user.email,
    displayName: user.displayName,
  });

  const merchants = await listUserMerchants(user.id);

  return {
    token,
    expires_at: expiresAt,
    user: toUserDto(user),
    merchants,
  };
}

export async function getMe(user: UserRecord): Promise<{
  user: UserDto;
  merchants: UserMerchantDto[];
}> {
  const merchants = await listUserMerchants(user.id);
  return {
    user: toUserDto(user),
    merchants,
  };
}

export async function listTeamMembers(ctx: { userId: string; merchantId: string }): Promise<MemberDto[]> {
  return withTenant(ctx, async (tx) => listMerchantMembers(tx, ctx.merchantId));
}

export async function addTeamMember(
  ctx: { userId: string; merchantId: string },
  input: AddMemberInput,
): Promise<MemberDto> {
  return withTenant(ctx, async (tx) => {
    const targetUser = await ensureUserFromIdentity(
      {
        authSubject: input.auth_subject,
        email: input.email ?? null,
        displayName: input.display_name,
      },
      tx,
    );

    return createMerchantMember(tx, {
      merchantId: ctx.merchantId,
      userId: targetUser.id,
      role: input.role,
    });
  });
}

export async function updateTeamMember(
  ctx: { userId: string; merchantId: string },
  memberId: string,
  input: UpdateMemberInput,
): Promise<MemberDto> {
  return withTenant(ctx, async (tx) => {
    const existing = await findMerchantMemberById(tx, ctx.merchantId, memberId);
    if (!existing) {
      throw new NotFoundError("Member not found");
    }

    const removesOwnerAuthority =
      existing.role === "owner" &&
      existing.status === "active" &&
      ((input.role !== undefined && input.role !== "owner") || input.status === "revoked");

    if (removesOwnerAuthority) {
      const ownerCount = await countActiveOwners(tx, ctx.merchantId);
      if (ownerCount <= 1) {
        throw new ConflictError("Cannot remove or demote the last active owner", "LAST_OWNER_REQUIRED");
      }
    }

    return updateMerchantMember(tx, {
      memberId,
      role: input.role,
      status: input.status,
    });
  });
}
