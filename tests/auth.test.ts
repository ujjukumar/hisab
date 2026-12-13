import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, describe, expect, it } from 'vitest';
import {
  hashPassword,
  passwordSchema,
  usernameSchema,
  verifyPassword,
} from '@/lib/auth/password';
import { createLoginRateLimiter } from '@/lib/auth/rateLimit';
import {
  canWriteProfile,
  createSession,
  createUser,
  deleteSession,
  findUserById,
  findUserByUsername,
  getSessionContext,
  hasAnyUsers,
  pickInitialProfile,
  pruneExpiredSessions,
  setSessionActiveProfile,
  updateUserPassword,
} from '@/lib/auth/store';
import {
  generateSessionToken,
  hashSessionToken,
  isValidSessionTokenFormat,
  shouldUseSecureCookie,
} from '@/lib/auth/tokens';
import { DEFAULT_PROFILE_ID, openDatabase } from '@/lib/db/connect';
import { profileMembers, profiles, sessions, users } from '@/lib/db/schema';

const dir = mkdtempSync(join(tmpdir(), 'hisaab-auth-'));
const dbFile = join(dir, 'auth.db');
const prevDbPath = process.env.DATABASE_PATH;
process.env.DATABASE_PATH = dbFile;
const { db, sqlite } = openDatabase();
process.env.DATABASE_PATH = prevDbPath;

afterAll(() => {
  sqlite.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('password hashing and validation', () => {
  it('hashes and verifies with scrypt and unique salts', async () => {
    const h1 = await hashPassword('CorrectHorseBattery99');
    const h2 = await hashPassword('CorrectHorseBattery99');
    expect(h1).toMatch(/^scrypt\$32768\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(h1).not.toBe(h2);
    expect(await verifyPassword('CorrectHorseBattery99', h1)).toBe(true);
    expect(await verifyPassword('wrong-password', h1)).toBe(false);
  });

  it('rejects malformed or tampered hashes without throwing', async () => {
    const valid = await hashPassword('SomeValidPass12');
    const parts = valid.split('$');
    const tampered = [...parts.slice(0, 5), '0'.repeat(128)].join('$');
    expect(await verifyPassword('SomeValidPass12', tampered)).toBe(false);
    expect(await verifyPassword('SomeValidPass12', '')).toBe(false);
    expect(await verifyPassword('SomeValidPass12', 'bcrypt$10$abc$def')).toBe(false);
    expect(await verifyPassword('SomeValidPass12', 'scrypt$12$8$1$aa$bb')).toBe(false);
    expect(await verifyPassword('SomeValidPass12', 'scrypt$32768$8$1$nothex$nothex')).toBe(false);
  });

  it('validates usernames and passwords', () => {
    expect(usernameSchema.parse('  Admin.User_1  ')).toBe('admin.user_1');
    expect(usernameSchema.safeParse('a').success).toBe(false);
    expect(usernameSchema.safeParse('.bad').success).toBe(false);
    expect(passwordSchema.safeParse('short').success).toBe(false);
    expect(passwordSchema.safeParse('        ').success).toBe(false);
    expect(passwordSchema.safeParse('validPass8').success).toBe(true);
  });
});

describe('session tokens and cookie flags', () => {
  it('generates valid base64url tokens and sha256 hex hashes', () => {
    const token = generateSessionToken();
    expect(isValidSessionTokenFormat(token)).toBe(true);
    expect(hashSessionToken(token)).toMatch(/^[0-9a-f]{64}$/);
    expect(isValidSessionTokenFormat('too-short')).toBe(false);
    expect(isValidSessionTokenFormat(`${token}!`)).toBe(false);
    expect(isValidSessionTokenFormat(null)).toBe(false);
  });

  it('enables Secure cookies on HTTPS proxies and disables on local HTTP', () => {
    expect(shouldUseSecureCookie({ forwardedProto: 'https' })).toBe(true);
    expect(shouldUseSecureCookie({ forwardedProto: 'https, http' })).toBe(true);
    expect(shouldUseSecureCookie({ url: 'https://myvm.tail276cc3.ts.net/login' })).toBe(true);
    expect(shouldUseSecureCookie({ forwardedProto: 'http' })).toBe(false);
    expect(shouldUseSecureCookie({ url: 'http://127.0.0.1:3000/login' })).toBe(false);
    expect(shouldUseSecureCookie({})).toBe(false);
  });
});

describe('login rate limiter', () => {
  it('locks out after per-user limit, clears on success, and resets after window expiry', () => {
    let clock = 1_000_000;
    const limiter = createLoginRateLimiter({ now: () => clock });
    for (let i = 0; i < 10; i++) {
      expect(limiter.check('127.0.0.1', 'ujju').allowed).toBe(true);
      limiter.recordFailure('127.0.0.1', 'ujju');
    }
    const blocked = limiter.check('127.0.0.1', 'ujju');
    expect(blocked.allowed).toBe(false);
    if (!blocked.allowed) expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    // Other usernames from same IP remain allowed until IP-wide limit (30)
    expect(limiter.check('127.0.0.1', 'mom').allowed).toBe(true);

    limiter.clear('127.0.0.1', 'ujju');
    expect(limiter.check('127.0.0.1', 'ujju').allowed).toBe(true);

    // Advance past 15-minute window after triggering block
    for (let i = 0; i < 10; i++) limiter.recordFailure('127.0.0.1', 'ujju');
    expect(limiter.check('127.0.0.1', 'ujju').allowed).toBe(false);
    clock += 15 * 60 * 1000 + 1;
    expect(limiter.check('127.0.0.1', 'ujju').allowed).toBe(true);
  });

  it('enforces per-IP limit and bounded bucket eviction', () => {
    let clock = 10_000;
    const limiter = createLoginRateLimiter({ now: () => clock, maxBuckets: 3 });
    for (let i = 0; i < 30; i++) {
      limiter.recordFailure('10.0.0.1', `user${i % 4}`);
      clock += 1;
    }
    expect(limiter.size()).toBeLessThanOrEqual(3);
    expect(limiter.check('10.0.0.1', 'freshuser').allowed).toBe(false);
  });
});

describe('auth store lifecycle', () => {
  it('manages users, sessions, profile permissions, fallbacks, and revocations', async () => {
    expect(hasAnyUsers(db)).toBe(false);

    const adminHash = await hashPassword('AdminPassword123');
    const memberHash = await hashPassword('MemberPassword123');
    const admin = createUser(db, {
      username: '  AdminUser ',
      displayName: 'Admin',
      passwordHash: adminHash,
      role: 'admin',
    });
    const member = createUser(db, {
      username: 'family1',
      displayName: 'Mom',
      passwordHash: memberHash,
      role: 'member',
    });
    const zeroProfileMember = createUser(db, {
      username: 'noprofiles',
      displayName: 'Guest',
      passwordHash: memberHash,
      role: 'member',
    });
    expect(hasAnyUsers(db)).toBe(true);

    expect(findUserByUsername(db, 'adminuser')?.id).toBe(admin.id);
    expect(findUserById(db, member.id)?.username).toBe('family1');

    const p2 = db
      .insert(profiles)
      .values({ name: 'Mom', avatarColor: 'c2' })
      .returning()
      .get();
    const pArchived = db
      .insert(profiles)
      .values({ name: 'Old', avatarColor: 'c3', archived: 1 })
      .returning()
      .get();

    db.insert(profileMembers)
      .values([
        { profileId: DEFAULT_PROFILE_ID, userId: member.id, role: 'viewer' },
        { profileId: p2.id, userId: member.id, role: 'editor' },
        { profileId: pArchived.id, userId: member.id, role: 'owner' },
      ])
      .run();

    // Admin sees all non-archived profiles as owner
    const t0 = new Date('2026-12-01T10:00:00.000Z');
    const adminSess = createSession(db, { userId: admin.id, now: t0 });
    const adminCtx = getSessionContext(db, adminSess.rawToken, new Date('2026-12-01T10:05:00.000Z'));
    expect(adminCtx?.accessibleProfiles.map((p) => p.id)).toEqual([DEFAULT_PROFILE_ID, p2.id]);
    expect(adminCtx?.accessibleProfiles.every((p) => p.role === 'owner')).toBe(true);
    expect(adminCtx?.activeProfile?.id).toBe(DEFAULT_PROFILE_ID);
    // Not > 15 min stale -> lastSeenAt unchanged
    expect(adminCtx?.lastSeenAt).toBe(t0.toISOString());

    // > 15 min stale -> sliding refresh updates lastSeenAt & expiresAt
    const tLater = new Date('2026-12-01T10:20:00.000Z');
    const refreshed = getSessionContext(db, adminSess.rawToken, tLater);
    expect(refreshed?.lastSeenAt).toBe(tLater.toISOString());
    expect(refreshed?.expiresAt).not.toBe(adminSess.expiresAt);

    // Expired session rejected
    expect(getSessionContext(db, adminSess.rawToken, new Date('2027-02-01T00:00:00.000Z'))).toBeNull();

    // Member with 0 accessible profiles gets activeProfile: null
    const zeroSess = createSession(db, { userId: zeroProfileMember.id, now: t0 });
    const zeroCtx = getSessionContext(db, zeroSess.rawToken, t0);
    expect(zeroCtx?.accessibleProfiles).toEqual([]);
    expect(zeroCtx?.activeProfile).toBeNull();

    // Member active profile switch + archived/revoked fallback
    const memSess = createSession(db, { userId: member.id, activeProfileId: p2.id, now: t0 });
    expect(setSessionActiveProfile(db, memSess.tokenHash, pArchived.id)).toBeNull();
    const memCtx1 = getSessionContext(db, memSess.rawToken, t0);
    expect(memCtx1?.activeProfile?.id).toBe(p2.id);
    expect(canWriteProfile(memCtx1!.activeProfile!.role)).toBe(true);

    // Revoke p2 membership -> falls back to profile 1 (viewer)
    db.delete(profileMembers)
      .where(eq(profileMembers.profileId, p2.id))
      .run();
    const memCtx2 = getSessionContext(db, memSess.rawToken, tLater);
    expect(memCtx2?.activeProfile?.id).toBe(DEFAULT_PROFILE_ID);
    expect(canWriteProfile(memCtx2!.activeProfile!.role)).toBe(false);

    // Password update revokes other sessions while keeping current
    const memSess2 = createSession(db, { userId: member.id, now: t0 });
    const nextHash = await hashPassword('NewMemberPass123');
    updateUserPassword(db, member.id, nextHash, { keepTokenHash: memSess.tokenHash });
    expect(getSessionContext(db, memSess.rawToken, tLater)).not.toBeNull();
    expect(getSessionContext(db, memSess2.rawToken, tLater)).toBeNull();

    // Disabled user rejected
    db.update(users).set({ isActive: 0 }).where(eq(users.id, member.id)).run();
    expect(getSessionContext(db, memSess.rawToken, tLater)).toBeNull();

    // Prune expired sessions
    const oldSess = createSession(db, {
      userId: admin.id,
      now: new Date('2026-10-01T00:00:00.000Z'),
    });
    expect(db.select().from(sessions).where(eq(sessions.tokenHash, oldSess.tokenHash)).get()).toBeDefined();
    expect(pruneExpiredSessions(db, new Date('2026-12-01T00:00:00.000Z'))).toBeGreaterThanOrEqual(1);
    deleteSession(db, adminSess.tokenHash);
    expect(getSessionContext(db, adminSess.rawToken, tLater)).toBeNull();
  });

  it('resets password and activates disabled user via CLI script without printing password', () => {
    const cliSecret = 'CliResetPass99';
    const res = spawnSync(
      process.execPath,
      [
        '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON',
        'scripts/auth.ts',
        'reset-password',
        '--username',
        'family1',
        '--activate',
      ],
      {
        cwd: process.cwd(),
        env: { ...process.env, DATABASE_PATH: dbFile },
        input: `${cliSecret}\n`,
        encoding: 'utf8',
      },
    );
    expect(res.status).toBe(0);
    expect(res.stdout).not.toContain(cliSecret);
    expect(res.stderr).not.toContain(cliSecret);

    const updated = findUserByUsername(db, 'family1');
    expect(updated?.isActive).toBe(true);
    const activeSessions = db.select().from(sessions).where(eq(sessions.userId, updated!.id)).all();
    expect(activeSessions).toHaveLength(0);
  });

  it('prioritizes owner > editor > viewer then isDefault DESC then id ASC on initial/fallback selection', async () => {
    expect(pickInitialProfile([])).toBeNull();
    expect(
      pickInitialProfile([
        { id: 1, name: 'Primary Viewer', avatarColor: 'c1', isDefault: true, role: 'viewer' },
        { id: 2, name: 'Secondary Editor', avatarColor: 'c2', isDefault: false, role: 'editor' },
        { id: 3, name: 'Third Owner', avatarColor: 'c3', isDefault: false, role: 'owner' },
      ])?.id,
    ).toBe(3);
    expect(
      pickInitialProfile([
        { id: 1, name: 'Primary', avatarColor: 'c1', isDefault: true, role: 'owner' },
        { id: 2, name: 'Second', avatarColor: 'c2', isDefault: false, role: 'owner' },
      ])?.id,
    ).toBe(1);

    const hash = await hashPassword('PrecedencePass123');
    const meeraUser = createUser(db, {
      username: 'meera_prec',
      displayName: 'Meera',
      passwordHash: hash,
      role: 'member',
    });
    const meeraProfile = db
      .insert(profiles)
      .values({ name: 'Meera', avatarColor: 'c3' })
      .returning()
      .get();
    const editorProfile = db
      .insert(profiles)
      .values({ name: 'Dad', avatarColor: 'c4' })
      .returning()
      .get();

    db.insert(profileMembers)
      .values([
        { profileId: DEFAULT_PROFILE_ID, userId: meeraUser.id, role: 'viewer' },
        { profileId: editorProfile.id, userId: meeraUser.id, role: 'editor' },
        { profileId: meeraProfile.id, userId: meeraUser.id, role: 'owner' },
      ])
      .run();

    // Fresh login picks Meera (owner) over Primary (viewer) and Dad (editor)
    const meeraSess = createSession(db, { userId: meeraUser.id });
    const meeraCtx = getSessionContext(db, meeraSess.rawToken);
    expect(meeraCtx?.activeProfile?.id).toBe(meeraProfile.id);

    // Revoking active Meera falls back to Dad (editor) over Primary (viewer)
    db.delete(profileMembers)
      .where(eq(profileMembers.profileId, meeraProfile.id))
      .run();
    const fallbackCtx = getSessionContext(db, meeraSess.rawToken);
    expect(fallbackCtx?.activeProfile?.id).toBe(editorProfile.id);
  });
});
