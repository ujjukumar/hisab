'use server';

import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  displayNameSchema,
  hashPassword,
  passwordSchema,
  usernameSchema,
  verifyPassword,
  verifyPasswordTimingSafe,
} from '@/lib/auth/password';
import { loginRateLimiter } from '@/lib/auth/rateLimit';
import { sanitizeNextPath } from '@/lib/auth/redirect';
import {
  AuthError,
  clearSessionCookie,
  requireAuth,
  setSessionCookie,
} from '@/lib/auth/session';
import {
  createSession,
  createUser,
  deleteSession,
  deleteUserSessions,
  findUserById,
  findUserByUsername,
  hasAnyUsers,
  updateUserPassword,
} from '@/lib/auth/store';
import {
  SESSION_COOKIE_NAME,
  hashSessionToken,
  isValidSessionTokenFormat,
} from '@/lib/auth/tokens';
import { db, sqlite } from '@/lib/db/client';
import { DEFAULT_PROFILE_ID } from '@/lib/db/defaults';
import { profileMembers, profiles } from '@/lib/db/schema';
import { withTransaction } from '@/lib/db/transaction';
import { failed, invalid, type ActionResult } from '@/lib/validation/money';

const setupSchema = z
  .object({
    profileName: z
      .string({ error: 'Enter a profile name.' })
      .trim()
      .min(1, 'Enter a profile name.')
      .max(60, 'Use a profile name of 60 characters or fewer.'),
    displayName: displayNameSchema,
    username: usernameSchema,
    password: passwordSchema,
    confirmPassword: z.string({ error: 'Confirm your password.' }),
  })
  .refine((data) => data.password === data.confirmPassword, {
    message: 'Passwords do not match.',
    path: ['confirmPassword'],
  });

const loginSchema = z.object({
  username: z.string({ error: 'Enter your username.' }).trim().min(1, 'Enter your username.'),
  password: z.string({ error: 'Enter your password.' }).min(1, 'Enter your password.'),
});

const changePasswordSchema = z
  .object({
    currentPassword: z
      .string({ error: 'Enter your current password.' })
      .min(1, 'Enter your current password.'),
    newPassword: passwordSchema,
    confirmPassword: z.string({ error: 'Confirm your new password.' }),
  })
  .refine((data) => data.newPassword === data.confirmPassword, {
    message: 'New passwords do not match.',
    path: ['confirmPassword'],
  });

async function requestMeta() {
  const hdrs = await headers();
  const forwardedFor = hdrs.get('x-forwarded-for')?.split(',')[0]?.trim();
  const realIp = hdrs.get('x-real-ip')?.trim();
  return {
    ip: forwardedFor || realIp || 'local',
    userAgent: hdrs.get('user-agent'),
  };
}

/** One-time initial admin + primary profile setup. */
export async function completeSetupAction(formData: FormData): Promise<ActionResult> {
  if (hasAnyUsers(db)) {
    return failed('Setup has already been completed.');
  }
  const parsed = setupSchema.safeParse({
    profileName: formData.get('profileName'),
    displayName: formData.get('displayName'),
    username: formData.get('username'),
    password: formData.get('password'),
    confirmPassword: formData.get('confirmPassword'),
  });
  if (!parsed.success) return invalid(parsed.error);

  const { profileName, displayName, username, password } = parsed.data;
  const passwordHash = await hashPassword(password);
  const { userAgent } = await requestMeta();

  let createdSession: { rawToken: string; expiresAt: string } | null = null;
  const aborted = withTransaction(sqlite, () => {
    if (hasAnyUsers(db)) return true;
    const admin = createUser(db, {
      username,
      displayName,
      passwordHash,
      role: 'admin',
      isActive: true,
    });
    const stamp = new Date().toISOString();
    const existingProfile = db
      .select({ id: profiles.id })
      .from(profiles)
      .where(eq(profiles.id, DEFAULT_PROFILE_ID))
      .get();
    if (existingProfile) {
      db.update(profiles)
        .set({ name: profileName, isDefault: 1, archived: 0, updatedAt: stamp })
        .where(eq(profiles.id, DEFAULT_PROFILE_ID))
        .run();
    } else {
      db.insert(profiles)
        .values({
          id: DEFAULT_PROFILE_ID,
          name: profileName,
          avatarColor: 'c1',
          isDefault: 1,
        })
        .run();
    }
    db.insert(profileMembers)
      .values({
        profileId: DEFAULT_PROFILE_ID,
        userId: admin.id,
        role: 'owner',
      })
      .onConflictDoNothing()
      .run();
    createdSession = createSession(db, {
      userId: admin.id,
      activeProfileId: DEFAULT_PROFILE_ID,
      userAgent,
    });
    return false;
  });

  if (aborted || !createdSession) {
    return failed('Setup has already been completed.');
  }

  const sess = createdSession as { rawToken: string; expiresAt: string };
  await setSessionCookie(sess.rawToken, sess.expiresAt);
  revalidatePath('/', 'layout');
  redirect('/');
}

/** Username + password sign-in with rate limiting and safe redirect. */
export async function loginAction(formData: FormData): Promise<ActionResult> {
  const parsed = loginSchema.safeParse({
    username: formData.get('username'),
    password: formData.get('password'),
  });
  if (!parsed.success) return invalid(parsed.error);

  const { username, password } = parsed.data;
  const nextPath = sanitizeNextPath(formData.get('next')?.toString());
  const { ip, userAgent } = await requestMeta();

  const limit = loginRateLimiter.check(ip, username);
  if (!limit.allowed) {
    return failed('Too many failed sign-in attempts. Wait a few minutes and try again.');
  }

  const user = findUserByUsername(db, username);
  const passwordOk = await verifyPasswordTimingSafe(password, user?.passwordHash);
  if (!user || !user.isActive || !passwordOk) {
    loginRateLimiter.recordFailure(ip, username);
    return failed('Invalid username or password.');
  }

  loginRateLimiter.clear(ip, username);
  const sess = createSession(db, { userId: user.id, userAgent });
  await setSessionCookie(sess.rawToken, sess.expiresAt);
  revalidatePath('/', 'layout');
  redirect(nextPath);
}

/** Delete the current DB session, clear the cookie, and redirect to `/login`. */
export async function logoutAction(): Promise<void> {
  const cookieStore = await cookies();
  const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (isValidSessionTokenFormat(rawToken)) {
    deleteSession(db, hashSessionToken(rawToken));
  }
  await clearSessionCookie();
  revalidatePath('/', 'layout');
  redirect('/login');
}

/** Signed-in user verifies their current password, sets a new one, and signs out other devices. */
export async function changeOwnPasswordAction(formData: FormData): Promise<ActionResult> {
  let session;
  try {
    session = await requireAuth();
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const parsed = changePasswordSchema.safeParse({
    currentPassword: formData.get('currentPassword'),
    newPassword: formData.get('newPassword'),
    confirmPassword: formData.get('confirmPassword'),
  });
  if (!parsed.success) return invalid(parsed.error);

  const stored = findUserById(db, session.user.id);
  if (!stored) return failed('Account no longer exists.');
  const ok = await verifyPassword(parsed.data.currentPassword, stored.passwordHash);
  if (!ok) return failed('Current password is incorrect.', 'currentPassword');

  const nextHash = await hashPassword(parsed.data.newPassword);
  updateUserPassword(db, session.user.id, nextHash, { keepTokenHash: session.tokenHash });
  revalidatePath('/settings');
  return { ok: true };
}

/** Sign out all sessions for the current user except this one. */
export async function revokeOtherSessionsAction(): Promise<ActionResult> {
  let session;
  try {
    session = await requireAuth();
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  deleteUserSessions(db, session.user.id, { keepTokenHash: session.tokenHash });
  revalidatePath('/settings');
  return { ok: true };
}
