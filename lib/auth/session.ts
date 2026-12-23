import 'server-only';
import { eq } from 'drizzle-orm';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { NextResponse } from 'next/server';
import { cache } from 'react';
import { db, sqlite } from '@/lib/db/client';
import { DEFAULT_PROFILE_ID, DEFAULT_PROFILE_NAME } from '@/lib/db/defaults';
import { profiles } from '@/lib/db/schema';
import type { ActionFailure } from '@/lib/validation/money';
import {
  canWriteProfile,
  getSessionContext,
  hasAnyUsers,
  type AccessibleProfile,
  type SessionContext,
} from './store';
import { SESSION_COOKIE_NAME, shouldUseSecureCookie } from './tokens';

export type AuthErrorCode = 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NO_PROFILE';

export class AuthError extends Error {
  readonly code: AuthErrorCode;

  constructor(code: AuthErrorCode, message: string) {
    super(message);
    this.name = 'AuthError';
    this.code = code;
  }
}

export const getSession = cache(async (): Promise<SessionContext | null> => {
  const cookieStore = await cookies();
  const rawToken = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!rawToken) return null;
  return getSessionContext(db, rawToken);
});

async function cookieSecureFlag(): Promise<boolean> {
  const hdrs = await headers();
  return shouldUseSecureCookie({
    forwardedProto: hdrs.get('x-forwarded-proto'),
    url: hdrs.get('origin') ?? hdrs.get('referer'),
  });
}

export async function setSessionCookie(rawToken: string, expiresAt: string): Promise<void> {
  const cookieStore = await cookies();
  const secure = await cookieSecureFlag();
  cookieStore.set(SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure,
    expires: new Date(expiresAt),
  });
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  const secure = await cookieSecureFlag();
  cookieStore.set(SESSION_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    secure,
    maxAge: 0,
  });
}

export async function requireAuth(): Promise<SessionContext> {
  const session = await getSession();
  if (!session) throw new AuthError('UNAUTHENTICATED', 'Sign in to continue.');
  return session;
}

export async function requireAdmin(): Promise<SessionContext> {
  const session = await requireAuth();
  if (session.user.role !== 'admin') {
    throw new AuthError('FORBIDDEN', 'Only an admin can do that.');
  }
  return session;
}

export async function requireProfileAccess(
  options: { write?: boolean; profileId?: number } = {},
): Promise<SessionContext & { activeProfile: AccessibleProfile }> {
  const session = await requireAuth();
  let profile: AccessibleProfile | null = null;
  if (options.profileId !== undefined) {
    profile = session.accessibleProfiles.find((p) => p.id === options.profileId) ?? null;
    if (!profile) {
      throw new AuthError('FORBIDDEN', 'You do not have access to that profile.');
    }
  } else {
    profile = session.activeProfile;
    if (!profile) {
      throw new AuthError('NO_PROFILE', 'No accessible profile is assigned to your account.');
    }
  }

  if (options.write && !canWriteProfile(profile.role)) {
    throw new AuthError('FORBIDDEN', 'You have view-only access to this profile.');
  }
  return { ...session, activeProfile: profile };
}

export async function requirePageSession(): Promise<SessionContext> {
  const session = await getSession();
  if (!session) {
    redirect(hasAnyUsers(db) ? '/login' : '/setup');
  }
  return session;
}

export async function requireProfilePage(): Promise<
  SessionContext & { activeProfile: AccessibleProfile }
> {
  const session = await requirePageSession();
  if (!session.activeProfile) {
    redirect('/no-profile');
  }
  return { ...session, activeProfile: session.activeProfile };
}

export function getSetupSummary(): {
  hasUsers: boolean;
  profileName: string;
  hasExistingData: boolean;
} {
  const hasUsers = hasAnyUsers(db);
  const profile = db
    .select({ name: profiles.name })
    .from(profiles)
    .where(eq(profiles.id, DEFAULT_PROFILE_ID))
    .get();
  const hasExistingData = ['accounts', 'transactions', 'assets'].some(
    (table) => (sqlite.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get() ?? null) !== null,
  );
  return {
    hasUsers,
    profileName: profile?.name ?? DEFAULT_PROFILE_NAME,
    hasExistingData,
  };
}

export function apiAuthErrorResponse(error: unknown): Response {
  if (error instanceof AuthError) {
    return NextResponse.json(
      { error: error.message },
      {
        status: error.code === 'UNAUTHENTICATED' ? 401 : 403,
        headers: { 'Cache-Control': 'no-store' },
      },
    );
  }
  throw error;
}

const authFail = (error: AuthError): ActionFailure => ({
  ok: false,
  message: error.message,
  fieldErrors: {},
});

export async function guardAuth<T>(
  fn: (session: SessionContext) => Promise<T> | T,
): Promise<T | ActionFailure> {
  let session: SessionContext;
  try {
    session = await requireAuth();
  } catch (error) {
    if (error instanceof AuthError) return authFail(error);
    throw error;
  }
  return fn(session);
}

export async function guardAdmin<T>(
  fn: (session: SessionContext) => Promise<T> | T,
): Promise<T | ActionFailure> {
  let session: SessionContext;
  try {
    session = await requireAdmin();
  } catch (error) {
    if (error instanceof AuthError) return authFail(error);
    throw error;
  }
  return fn(session);
}

export async function guardProfile<T>(
  write: boolean,
  fn: (profileId: number, session: SessionContext & { activeProfile: AccessibleProfile }) => Promise<T> | T,
): Promise<T | ActionFailure> {
  let session: SessionContext & { activeProfile: AccessibleProfile };
  try {
    session = await requireProfileAccess({ write });
  } catch (error) {
    if (error instanceof AuthError) return authFail(error);
    throw error;
  }
  return fn(session.activeProfile.id, session);
}
