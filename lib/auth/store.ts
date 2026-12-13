import { and, asc, desc, eq, lt, ne } from 'drizzle-orm';
import type { Db } from '../db/connect.ts';
import {
  profileMembers,
  profiles,
  sessions,
  users,
  type ProfileRole,
  type UserRole,
} from '../db/schema.ts';
import { normalizeUsername } from './password.ts';
import {
  SESSION_TTL_MS,
  generateSessionToken,
  hashSessionToken,
  isValidSessionTokenFormat,
} from './tokens.ts';

const LAST_SEEN_REFRESH_MS = 15 * 60 * 1000;

export type AuthUser = {
  id: number;
  username: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
};

export type StoredUser = AuthUser & {
  passwordHash: string;
};

export type AccessibleProfile = {
  id: number;
  name: string;
  avatarColor: string;
  isDefault: boolean;
  role: ProfileRole;
};

export type SessionContext = {
  tokenHash: string;
  user: AuthUser;
  accessibleProfiles: AccessibleProfile[];
  activeProfile: AccessibleProfile | null;
  expiresAt: string;
  lastSeenAt: string;
};

function toStoredUser(row: typeof users.$inferSelect): StoredUser {
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    passwordHash: row.passwordHash,
    role: row.role,
    isActive: row.isActive === 1,
  };
}

export function canWriteProfile(role: ProfileRole): boolean {
  return role === 'owner' || role === 'editor';
}

const ROLE_PRIORITY: Record<ProfileRole, number> = {
  owner: 0,
  editor: 1,
  viewer: 2,
};

/** Pick the default profile for a new session or revoked/missing fallback:
 * highest access role first (owner > editor > viewer), then isDefault DESC, then id ASC. */
export function pickInitialProfile(
  accessible: readonly AccessibleProfile[],
): AccessibleProfile | null {
  if (accessible.length === 0) return null;
  return [...accessible].sort(
    (a, b) =>
      ROLE_PRIORITY[a.role] - ROLE_PRIORITY[b.role] ||
      Number(b.isDefault) - Number(a.isDefault) ||
      a.id - b.id,
  )[0]!;
}

export function hasAnyUsers(db: Db): boolean {
  return Boolean(db.select({ id: users.id }).from(users).limit(1).get());
}

export function createUser(
  db: Db,
  input: {
    username: string;
    displayName: string;
    passwordHash: string;
    role?: UserRole;
    isActive?: boolean;
  },
): AuthUser {
  const row = db
    .insert(users)
    .values({
      username: normalizeUsername(input.username),
      displayName: input.displayName.trim(),
      passwordHash: input.passwordHash,
      role: input.role ?? 'member',
      isActive: input.isActive === false ? 0 : 1,
    })
    .returning()
    .get();
  return {
    id: row.id,
    username: row.username,
    displayName: row.displayName,
    role: row.role,
    isActive: row.isActive === 1,
  };
}

export function findUserByUsername(db: Db, username: string): StoredUser | null {
  const row = db
    .select()
    .from(users)
    .where(eq(users.username, normalizeUsername(username)))
    .get();
  return row ? toStoredUser(row) : null;
}

export function findUserById(db: Db, userId: number): StoredUser | null {
  const row = db.select().from(users).where(eq(users.id, userId)).get();
  return row ? toStoredUser(row) : null;
}

export function updateUserPassword(
  db: Db,
  userId: number,
  passwordHash: string,
  options: { keepTokenHash?: string; activate?: boolean } = {},
): boolean {
  return db.transaction((tx) => {
    const existing = tx.select({ id: users.id }).from(users).where(eq(users.id, userId)).get();
    if (!existing) return false;
    const stamp = new Date().toISOString();
    tx.update(users)
      .set({
        passwordHash,
        ...(options.activate ? { isActive: 1 } : {}),
        updatedAt: stamp,
      })
      .where(eq(users.id, userId))
      .run();
    if (options.keepTokenHash) {
      tx.delete(sessions)
        .where(and(eq(sessions.userId, userId), ne(sessions.tokenHash, options.keepTokenHash)))
        .run();
    } else {
      tx.delete(sessions).where(eq(sessions.userId, userId)).run();
    }
    return true;
  });
}

function listAccessibleProfiles(db: Db, userId: number, userRole: UserRole): AccessibleProfile[] {
  if (userRole === 'admin') {
    return db
      .select({
        id: profiles.id,
        name: profiles.name,
        avatarColor: profiles.avatarColor,
        isDefault: profiles.isDefault,
      })
      .from(profiles)
      .where(eq(profiles.archived, 0))
      .orderBy(desc(profiles.isDefault), asc(profiles.id))
      .all()
      .map((p) => ({
        id: p.id,
        name: p.name,
        avatarColor: p.avatarColor,
        isDefault: p.isDefault === 1,
        role: 'owner' as const,
      }));
  }

  return db
    .select({
      id: profiles.id,
      name: profiles.name,
      avatarColor: profiles.avatarColor,
      isDefault: profiles.isDefault,
      role: profileMembers.role,
    })
    .from(profileMembers)
    .innerJoin(profiles, eq(profileMembers.profileId, profiles.id))
    .where(and(eq(profileMembers.userId, userId), eq(profiles.archived, 0)))
    .orderBy(desc(profiles.isDefault), asc(profiles.id))
    .all()
    .map((p) => ({
      id: p.id,
      name: p.name,
      avatarColor: p.avatarColor,
      isDefault: p.isDefault === 1,
      role: p.role,
    }));
}

export function createSession(
  db: Db,
  input: {
    userId: number;
    activeProfileId?: number | null;
    userAgent?: string | null;
    now?: Date;
  },
): { rawToken: string; tokenHash: string; expiresAt: string } {
  const now = input.now ?? new Date();
  const rawToken = generateSessionToken();
  const tokenHash = hashSessionToken(rawToken);
  const nowIso = now.toISOString();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS).toISOString();

  let activeProfileId = input.activeProfileId ?? null;
  if (activeProfileId === null) {
    const user = findUserById(db, input.userId);
    if (user) {
      const accessible = listAccessibleProfiles(db, user.id, user.role);
      activeProfileId = pickInitialProfile(accessible)?.id ?? null;
    }
  }

  db.insert(sessions)
    .values({
      tokenHash,
      userId: input.userId,
      activeProfileId,
      expiresAt,
      lastSeenAt: nowIso,
      userAgent: input.userAgent?.slice(0, 256) ?? null,
      createdAt: nowIso,
    })
    .run();

  return { rawToken, tokenHash, expiresAt };
}

export function getSessionContext(
  db: Db,
  rawToken: string,
  now: Date = new Date(),
): SessionContext | null {
  if (!isValidSessionTokenFormat(rawToken)) return null;
  const tokenHash = hashSessionToken(rawToken);
  const row = db
    .select({
      tokenHash: sessions.tokenHash,
      activeProfileId: sessions.activeProfileId,
      expiresAt: sessions.expiresAt,
      lastSeenAt: sessions.lastSeenAt,
      userId: users.id,
      username: users.username,
      displayName: users.displayName,
      role: users.role,
      isActive: users.isActive,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(eq(sessions.tokenHash, tokenHash))
    .get();

  if (!row) return null;
  const nowMs = now.getTime();
  if (row.isActive !== 1) return null;
  if (Date.parse(row.expiresAt) <= nowMs) return null;

  const user: AuthUser = {
    id: row.userId,
    username: row.username,
    displayName: row.displayName,
    role: row.role,
    isActive: true,
  };

  const accessibleProfiles = listAccessibleProfiles(db, user.id, user.role);
  const activeProfile =
    (row.activeProfileId !== null
      ? accessibleProfiles.find((p) => p.id === row.activeProfileId)
      : undefined) ??
    pickInitialProfile(accessibleProfiles) ??
    null;

  let expiresAt = row.expiresAt;
  let lastSeenAt = row.lastSeenAt;
  const lastSeenMs = Date.parse(row.lastSeenAt);
  const stale = !Number.isFinite(lastSeenMs) || nowMs - lastSeenMs > LAST_SEEN_REFRESH_MS;
  const resolvedProfileId = activeProfile?.id ?? null;

  if (stale) {
    lastSeenAt = now.toISOString();
    expiresAt = new Date(nowMs + SESSION_TTL_MS).toISOString();
    db.update(sessions)
      .set({
        lastSeenAt,
        expiresAt,
        ...(resolvedProfileId !== row.activeProfileId ? { activeProfileId: resolvedProfileId } : {}),
      })
      .where(eq(sessions.tokenHash, tokenHash))
      .run();
  }

  return {
    tokenHash,
    user,
    accessibleProfiles,
    activeProfile,
    expiresAt,
    lastSeenAt,
  };
}

export function setSessionActiveProfile(
  db: Db,
  tokenHash: string,
  profileId: number,
): AccessibleProfile | null {
  const row = db
    .select({
      userId: users.id,
      role: users.role,
      isActive: users.isActive,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(eq(sessions.tokenHash, tokenHash))
    .get();
  if (!row || row.isActive !== 1) return null;

  const accessible = listAccessibleProfiles(db, row.userId, row.role);
  const target = accessible.find((p) => p.id === profileId) ?? null;
  if (!target) return null;

  db.update(sessions)
    .set({ activeProfileId: target.id })
    .where(eq(sessions.tokenHash, tokenHash))
    .run();
  return target;
}

export function deleteSession(db: Db, tokenHash: string): void {
  db.delete(sessions).where(eq(sessions.tokenHash, tokenHash)).run();
}

export function deleteUserSessions(
  db: Db,
  userId: number,
  options: { keepTokenHash?: string } = {},
): number {
  const result = options.keepTokenHash
    ? db
        .delete(sessions)
        .where(and(eq(sessions.userId, userId), ne(sessions.tokenHash, options.keepTokenHash)))
        .run()
    : db.delete(sessions).where(eq(sessions.userId, userId)).run();
  return Number(result.changes);
}

export function pruneExpiredSessions(db: Db, now: Date = new Date()): number {
  const result = db.delete(sessions).where(lt(sessions.expiresAt, now.toISOString())).run();
  return Number(result.changes);
}
