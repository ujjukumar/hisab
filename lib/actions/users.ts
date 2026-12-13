'use server';

import { and, eq, inArray, ne } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import {
  displayNameSchema,
  hashPassword,
  passwordSchema,
  usernameSchema,
} from '@/lib/auth/password';
import { AuthError, requireAdmin } from '@/lib/auth/session';
import {
  createUser,
  deleteUserSessions,
  findUserById,
  findUserByUsername,
  updateUserPassword,
} from '@/lib/auth/store';
import { db, sqlite } from '@/lib/db/client';
import { profileMembers, profiles, sessions, users, type ProfileRole, type UserRole } from '@/lib/db/schema';
import { withTransaction } from '@/lib/db/transaction';
import { profileRoleSchema, userRoleSchema } from '@/lib/validation/family';
import { failed, idSchema, invalid, type ActionResult } from '@/lib/validation/money';

const membershipSchema = z.object({
  profileId: idSchema,
  role: profileRoleSchema,
});

const createUserSchema = z.object({
  username: usernameSchema,
  displayName: displayNameSchema,
  password: passwordSchema,
  role: userRoleSchema,
  memberships: z.array(membershipSchema).default([]),
});

const updateUserSchema = z.object({
  userId: idSchema,
  displayName: displayNameSchema,
  role: userRoleSchema,
  isActive: z.boolean(),
});

const setMembershipsSchema = z.object({
  userId: idSchema,
  memberships: z.array(membershipSchema),
});

const adminResetSchema = z.object({
  userId: idSchema,
  newPassword: passwordSchema,
});

export type MembershipInput = { profileId: number; role: ProfileRole };

function parseMembershipsFromForm(formData: FormData): MembershipInput[] {
  const out: MembershipInput[] = [];
  for (const [key, value] of formData) {
    if (!key.startsWith('role-') || typeof value !== 'string' || !value) continue;
    const profileId = Number(key.slice(5));
    if (Number.isInteger(profileId) && profileId > 0) {
      out.push({ profileId, role: value as ProfileRole });
    }
  }
  return out;
}

function dedupeMemberships(list: MembershipInput[]): MembershipInput[] {
  const map = new Map<number, ProfileRole>();
  for (const item of list) map.set(item.profileId, item.role);
  return [...map.entries()].map(([profileId, role]) => ({ profileId, role }));
}

function validateProfileIdsExist(profileIds: number[]): boolean {
  if (profileIds.length === 0) return true;
  const rows = db
    .select({ id: profiles.id })
    .from(profiles)
    .where(inArray(profiles.id, profileIds))
    .all();
  return rows.length === profileIds.length;
}

/** Admin: create a family login with optional initial per-profile permissions. */
export async function createUserAction(
  input:
    | FormData
    | {
        username: string;
        displayName: string;
        password: string;
        role: UserRole;
        memberships?: MembershipInput[];
      },
): Promise<ActionResult> {
  try {
    await requireAdmin();
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const raw =
    input instanceof FormData
      ? {
          username: input.get('username'),
          displayName: input.get('displayName'),
          password: input.get('password'),
          role: input.get('role') ?? 'member',
          memberships: parseMembershipsFromForm(input),
        }
      : { ...input, memberships: input.memberships ?? [] };

  const parsed = createUserSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { username, displayName, password, role } = parsed.data;
  const memberships = role === 'admin' ? [] : dedupeMemberships(parsed.data.memberships);

  const passwordHash = await hashPassword(password);

  const result = withTransaction(sqlite, (): ActionResult => {
    if (findUserByUsername(db, username)) {
      return failed(`Username “${username}” is already taken.`, 'username');
    }
    if (!validateProfileIdsExist(memberships.map((m) => m.profileId))) {
      return failed('One or more selected profiles no longer exist.');
    }
    const created = createUser(db, {
      username,
      displayName,
      passwordHash,
      role,
      isActive: true,
    });
    if (memberships.length > 0) {
      db.insert(profileMembers)
        .values(memberships.map((m) => ({ profileId: m.profileId, userId: created.id, role: m.role })))
        .run();
    }
    return { ok: true, id: created.id };
  });

  if (result.ok) revalidatePath('/settings');
  return result;
}

/** Admin: update display name, role, or active flag with self-lockout and last-admin checks. */
export async function updateUserAction(
  input:
    | FormData
    | { userId: number; displayName: string; role: UserRole; isActive: boolean },
): Promise<ActionResult> {
  let session;
  try {
    session = await requireAdmin();
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const raw =
    input instanceof FormData
      ? {
          userId: input.get('userId'),
          displayName: input.get('displayName'),
          role: input.get('role'),
          isActive: input.get('isActive') === 'true' || input.get('isActive') === 'on',
        }
      : input;
  const parsed = updateUserSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { userId, displayName, role, isActive } = parsed.data;

  if (userId === session.user.id) {
    if (role !== 'admin') return failed('You cannot remove your own admin role.', 'role');
    if (!isActive) return failed('You cannot disable your own account.', 'isActive');
  }

  const result = withTransaction(sqlite, (): ActionResult => {
    const target = findUserById(db, userId);
    if (!target) return failed('That user no longer exists.');

    if (target.role === 'admin' && target.isActive && (role !== 'admin' || !isActive)) {
      const otherAdmins = db
        .select({ id: users.id })
        .from(users)
        .where(and(eq(users.role, 'admin'), eq(users.isActive, 1), ne(users.id, userId)))
        .all().length;
      if (otherAdmins === 0) {
        return failed('Keep at least one active admin account.');
      }
    }

    db.update(users)
      .set({
        displayName,
        role,
        isActive: isActive ? 1 : 0,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(users.id, userId))
      .run();

    if (!isActive) {
      deleteUserSessions(db, userId);
    } else if (target.role === 'admin' && role === 'member') {
      db.update(sessions).set({ activeProfileId: null }).where(eq(sessions.userId, userId)).run();
    }

    return { ok: true, id: userId };
  });

  if (result.ok) revalidatePath('/', 'layout');
  return result;
}

/** Admin: replace a member's profile permissions and clear stale active_profile_id if revoked. */
export async function setUserMembershipsAction(
  input: FormData | { userId: number; memberships: MembershipInput[] },
): Promise<ActionResult> {
  try {
    await requireAdmin();
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const raw =
    input instanceof FormData
      ? {
          userId: input.get('userId'),
          memberships: parseMembershipsFromForm(input),
        }
      : input;
  const parsed = setMembershipsSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const userId = parsed.data.userId;
  const memberships = dedupeMemberships(parsed.data.memberships);

  const result = withTransaction(sqlite, (): ActionResult => {
    const target = findUserById(db, userId);
    if (!target) return failed('That user no longer exists.');
    if (!validateProfileIdsExist(memberships.map((m) => m.profileId))) {
      return failed('One or more selected profiles no longer exist.');
    }

    db.delete(profileMembers).where(eq(profileMembers.userId, userId)).run();
    if (memberships.length > 0) {
      db.insert(profileMembers)
        .values(memberships.map((m) => ({ profileId: m.profileId, userId, role: m.role })))
        .run();
    }

    if (target.role === 'member') {
      const permitted = new Set(memberships.map((m) => m.profileId));
      const userSessions = db
        .select({ tokenHash: sessions.tokenHash, activeProfileId: sessions.activeProfileId })
        .from(sessions)
        .where(eq(sessions.userId, userId))
        .all();
      for (const s of userSessions) {
        if (s.activeProfileId !== null && !permitted.has(s.activeProfileId)) {
          db.update(sessions)
            .set({ activeProfileId: null })
            .where(eq(sessions.tokenHash, s.tokenHash))
            .run();
        }
      }
    }

    return { ok: true, id: userId };
  });

  if (result.ok) revalidatePath('/', 'layout');
  return result;
}

/** Admin: reset another user's password and immediately revoke all their sessions. */
export async function adminResetUserPasswordAction(
  input: FormData | { userId: number; newPassword: string },
): Promise<ActionResult> {
  let session;
  try {
    session = await requireAdmin();
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const raw =
    input instanceof FormData
      ? { userId: input.get('userId'), newPassword: input.get('newPassword') }
      : input;
  const parsed = adminResetSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { userId, newPassword } = parsed.data;

  if (userId === session.user.id) {
    return failed('Use Change password in Account & security to update your own password.');
  }

  const passwordHash = await hashPassword(newPassword);
  const updated = updateUserPassword(db, userId, passwordHash);
  if (!updated) return failed('That user no longer exists.');

  revalidatePath('/settings');
  return { ok: true, id: userId };
}

/** Admin: sign out all active sessions for another user. */
export async function adminRevokeUserSessionsAction(userId: number): Promise<ActionResult> {
  let session;
  try {
    session = await requireAdmin();
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const parsed = idSchema.safeParse(userId);
  if (!parsed.success) return failed('That user no longer exists.');
  if (parsed.data === session.user.id) {
    return failed('Use Sign out other devices to end your own other sessions.');
  }
  const target = findUserById(db, parsed.data);
  if (!target) return failed('That user no longer exists.');

  deleteUserSessions(db, parsed.data);
  revalidatePath('/settings');
  return { ok: true, id: parsed.data };
}
