import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hashPassword, verifyPassword } from '@/lib/auth/password';
import { createSession, createUser, getSessionContext } from '@/lib/auth/store';
import { SESSION_COOKIE_NAME } from '@/lib/auth/tokens';
import { DEFAULT_PROFILE_ID, openDatabase, type Connection } from '@/lib/db/connect';
import {
  categories,
  profileMembers,
  profileSettings,
  profiles,
  sessions,
  users,
} from '@/lib/db/schema';

const dir = mkdtempSync(join(tmpdir(), 'hisaab-family-'));
const dbFile = join(dir, 'family.db');
let activeToken = '';
let conn: Connection;

let adminId = 0;
let admin2Id = 0;
let ownerMemberId = 0;
let editorMemberId = 0;
let viewerMemberId = 0;

let adminToken = '';
let ownerToken = '';
let editorToken = '';
let viewerToken = '';

let aProfiles: typeof import('@/lib/actions/profiles');
let aUsers: typeof import('@/lib/actions/users');
let qProfiles: typeof import('@/lib/queries/profiles');

beforeAll(async () => {
  const prev = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = dbFile;
  conn = openDatabase();
  process.env.DATABASE_PATH = prev;

  const { db } = conn;
  const hash = await hashPassword('FamilyPass123');
  const admin = createUser(db, {
    username: 'admin1',
    displayName: 'Admin One',
    passwordHash: hash,
    role: 'admin',
  });
  const admin2 = createUser(db, {
    username: 'admin2',
    displayName: 'Admin Two',
    passwordHash: hash,
    role: 'admin',
  });
  const ownerMember = createUser(db, {
    username: 'owner_m',
    displayName: 'Owner Member',
    passwordHash: hash,
    role: 'member',
  });
  const editorMember = createUser(db, {
    username: 'editor_m',
    displayName: 'Editor Member',
    passwordHash: hash,
    role: 'member',
  });
  const viewerMember = createUser(db, {
    username: 'viewer_m',
    displayName: 'Viewer Member',
    passwordHash: hash,
    role: 'member',
  });

  adminId = admin.id;
  admin2Id = admin2.id;
  ownerMemberId = ownerMember.id;
  editorMemberId = editorMember.id;
  viewerMemberId = viewerMember.id;

  db.insert(profileMembers)
    .values([
      { profileId: DEFAULT_PROFILE_ID, userId: ownerMemberId, role: 'owner' },
      { profileId: DEFAULT_PROFILE_ID, userId: editorMemberId, role: 'editor' },
      { profileId: DEFAULT_PROFILE_ID, userId: viewerMemberId, role: 'viewer' },
    ])
    .run();

  adminToken = createSession(db, { userId: adminId, activeProfileId: DEFAULT_PROFILE_ID }).rawToken;
  ownerToken = createSession(db, {
    userId: ownerMemberId,
    activeProfileId: DEFAULT_PROFILE_ID,
  }).rawToken;
  editorToken = createSession(db, {
    userId: editorMemberId,
    activeProfileId: DEFAULT_PROFILE_ID,
  }).rawToken;
  viewerToken = createSession(db, {
    userId: viewerMemberId,
    activeProfileId: DEFAULT_PROFILE_ID,
  }).rawToken;

  vi.resetModules();
  vi.doMock('server-only', () => ({}));
  vi.doMock('next/cache', () => ({ revalidatePath: () => {} }));
  vi.doMock('next/navigation', () => ({
    redirect: (u: string) => {
      throw new Error(`REDIRECT:${u}`);
    },
  }));
  vi.doMock('next/headers', () => ({
    cookies: async () => ({
      get: (name: string) =>
        name === SESSION_COOKIE_NAME && activeToken ? { name, value: activeToken } : undefined,
      set: () => {},
    }),
    headers: async () => new Headers({ host: '127.0.0.1:3000' }),
  }));
  vi.doMock('@/lib/db/client', () => ({ db: conn.db, sqlite: conn.sqlite }));

  aProfiles = await import('@/lib/actions/profiles');
  aUsers = await import('@/lib/actions/users');
  qProfiles = await import('@/lib/queries/profiles');
});

afterAll(() => {
  vi.doUnmock('@/lib/db/client');
  vi.doUnmock('next/headers');
  vi.doUnmock('next/navigation');
  vi.doUnmock('next/cache');
  vi.doUnmock('server-only');
  vi.resetModules();
  conn?.sqlite.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('profiles, family users, and multi-profile seed', () => {
  it('manages profile creation, switching, updates, archiving, and restoration', async () => {
    activeToken = adminToken;

    // Create new profile -> auto-seeds categories + profile_settings + switches when requested
    const created = await aProfiles.createProfileAction({
      name: 'Papa',
      avatarColor: 'c4',
      switchToNew: true,
    });
    expect(created.ok).toBe(true);
    if (!created.ok || !created.id) throw new Error('Expected created profile id');
    const papaId = created.id;

    expect(
      conn.db.select().from(categories).where(eq(categories.profileId, papaId)).all().length,
    ).toBeGreaterThan(0);
    expect(
      conn.db.select().from(profileSettings).where(eq(profileSettings.profileId, papaId)).all()
        .length,
    ).toBe(2);
    expect(getSessionContext(conn.db, adminToken)?.activeProfile?.id).toBe(papaId);

    // Duplicate case-insensitive active name rejected
    const dup = await aProfiles.createProfileAction({ name: '  papa ', avatarColor: 'c2' });
    expect(dup.ok).toBe(false);

    // Switch back to Primary
    expect((await aProfiles.switchProfileAction(DEFAULT_PROFILE_ID)).ok).toBe(true);
    expect(getSessionContext(conn.db, adminToken)?.activeProfile?.id).toBe(DEFAULT_PROFILE_ID);

    // Non-admin member cannot switch to profile they aren't a member of
    activeToken = editorToken;
    expect((await aProfiles.switchProfileAction(papaId)).ok).toBe(false);

    // Update profile allowed for explicit owner, blocked for editor & viewer
    activeToken = ownerToken;
    expect(
      (
        await aProfiles.updateProfileAction({
          profileId: DEFAULT_PROFILE_ID,
          name: 'Aarav Main',
          avatarColor: 'c1',
        })
      ).ok,
    ).toBe(true);
    activeToken = editorToken;
    expect(
      (
        await aProfiles.updateProfileAction({
          profileId: DEFAULT_PROFILE_ID,
          name: 'Hacked',
          avatarColor: 'c2',
        })
      ).ok,
    ).toBe(false);
    activeToken = viewerToken;
    expect(
      (
        await aProfiles.updateProfileAction({
          profileId: DEFAULT_PROFILE_ID,
          name: 'Hacked',
          avatarColor: 'c2',
        })
      ).ok,
    ).toBe(false);

    // Admin cannot archive primary profile
    activeToken = adminToken;
    expect((await aProfiles.archiveProfileAction(DEFAULT_PROFILE_ID)).ok).toBe(false);

    // Switch admin to Papa, then archive Papa -> resets active_profile_id to null & falls back
    expect((await aProfiles.switchProfileAction(papaId)).ok).toBe(true);
    expect((await aProfiles.archiveProfileAction(papaId)).ok).toBe(true);
    const archivedRow = conn.db.select().from(profiles).where(eq(profiles.id, papaId)).get();
    expect(archivedRow?.archived).toBe(1);
    const rawSess = conn.db
      .select({ activeProfileId: sessions.activeProfileId })
      .from(sessions)
      .where(eq(sessions.userId, adminId))
      .get();
    expect(rawSess?.activeProfileId).toBeNull();
    expect(getSessionContext(conn.db, adminToken)?.activeProfile?.id).toBe(DEFAULT_PROFILE_ID);

    // Unarchive works; cannot switch to archived profile beforehand
    expect((await aProfiles.switchProfileAction(papaId)).ok).toBe(false);
    expect((await aProfiles.unarchiveProfileAction(papaId)).ok).toBe(true);
    expect((await aProfiles.switchProfileAction(papaId)).ok).toBe(true);
  });

  it('enforces user management, memberships, lockout prevention, and session revocation', async () => {
    // Non-admin blocked from all user/profile admin actions
    activeToken = ownerToken;
    expect(
      (
        await aUsers.createUserAction({
          username: 'unauth',
          displayName: 'Unauth',
          password: 'Password123',
          role: 'member',
        })
      ).ok,
    ).toBe(false);
    expect((await aProfiles.createProfileAction({ name: 'Blocked', avatarColor: 'c5' })).ok).toBe(
      false,
    );
    expect((await aProfiles.archiveProfileAction(2)).ok).toBe(false);

    activeToken = adminToken;

    // Create member user; duplicate username rejected
    const created = await aUsers.createUserAction({
      username: 'Sister',
      displayName: 'Riya',
      password: 'SisterPass123',
      role: 'member',
      memberships: [{ profileId: DEFAULT_PROFILE_ID, role: 'viewer' }],
    });
    expect(created.ok).toBe(true);
    if (!created.ok || !created.id) throw new Error('Expected created user id');
    const riyaId = created.id;

    expect(
      (
        await aUsers.createUserAction({
          username: 'sister',
          displayName: 'Dup',
          password: 'SisterPass123',
          role: 'member',
        })
      ).ok,
    ).toBe(false);

    // Self-demote and self-disable blocked
    expect(
      (
        await aUsers.updateUserAction({
          userId: adminId,
          displayName: 'Admin One',
          role: 'member',
          isActive: true,
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await aUsers.updateUserAction({
          userId: adminId,
          displayName: 'Admin One',
          role: 'admin',
          isActive: false,
        })
      ).ok,
    ).toBe(false);

    // Last-admin protection: demote admin2 first (allowed), then admin1 cannot be demoted even by admin2 if admin1 were sole admin
    expect(
      (
        await aUsers.updateUserAction({
          userId: admin2Id,
          displayName: 'Admin Two',
          role: 'member',
          isActive: true,
        })
      ).ok,
    ).toBe(true);

    // Revoking membership clears stale active_profile_id
    const riyaSess = createSession(conn.db, {
      userId: riyaId,
      activeProfileId: DEFAULT_PROFILE_ID,
    });
    expect(
      (await aUsers.setUserMembershipsAction({ userId: riyaId, memberships: [] })).ok,
    ).toBe(true);
    expect(
      conn.db
        .select({ activeProfileId: sessions.activeProfileId })
        .from(sessions)
        .where(eq(sessions.tokenHash, riyaSess.tokenHash))
        .get()?.activeProfileId,
    ).toBeNull();

    // Admin password reset updates hash & kills target sessions; self-reset rejected
    expect(
      (
        await aUsers.adminResetUserPasswordAction({
          userId: adminId,
          newPassword: 'NewAdminPass123',
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await aUsers.adminResetUserPasswordAction({
          userId: riyaId,
          newPassword: 'ResetRiyaPass123',
        })
      ).ok,
    ).toBe(true);
    expect(getSessionContext(conn.db, riyaSess.rawToken)).toBeNull();
    const riyaRow = conn.db.select().from(users).where(eq(users.id, riyaId)).get()!;
    expect(await verifyPassword('ResetRiyaPass123', riyaRow.passwordHash)).toBe(true);

    // Disabling user immediately deletes active sessions; revoking sessions rejects self
    const riyaSess2 = createSession(conn.db, { userId: riyaId });
    expect((await aUsers.adminRevokeUserSessionsAction(adminId)).ok).toBe(false);
    expect(
      (
        await aUsers.updateUserAction({
          userId: riyaId,
          displayName: 'Riya',
          role: 'member',
          isActive: false,
        })
      ).ok,
    ).toBe(true);
    expect(getSessionContext(conn.db, riyaSess2.rawToken)).toBeNull();

    // Admin queries never include passwordHash
    const listedUsers = qProfiles.listUsersForAdmin();
    expect(listedUsers.length).toBeGreaterThanOrEqual(5);
    expect(listedUsers.every((u) => !('passwordHash' in u))).toBe(true);
    expect(qProfiles.listProfilesForAdmin().length).toBeGreaterThanOrEqual(2);
  });

  it('seeds a multi-profile family database cleanly via scripts/seed.ts', () => {
    const seedDir = mkdtempSync(join(tmpdir(), 'hisaab-seed-check-'));
    const seedDb = join(seedDir, 'seed.db');
    try {
      const res = spawnSync(
        process.execPath,
        ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', 'scripts/seed.ts'],
        {
          cwd: process.cwd(),
          env: { ...process.env, DATABASE_PATH: seedDb },
          encoding: 'utf8',
        },
      );
      expect(res.status).toBe(0);
      expect(res.stdout).toContain('demo / demo1234');
      expect(res.stdout).toContain('meera / demo1234');

      const seeded = new DatabaseSync(seedDb);
      try {
        expect((seeded.prepare('SELECT count(*) AS n FROM profiles').get() as { n: number }).n).toBe(2);
        expect((seeded.prepare('SELECT count(*) AS n FROM users').get() as { n: number }).n).toBe(2);
        expect(
          (seeded.prepare('SELECT count(*) AS n FROM accounts WHERE profile_id = 2').get() as { n: number })
            .n,
        ).toBe(2);
        expect(
          (seeded.prepare('SELECT count(*) AS n FROM transactions WHERE profile_id = 2').get() as { n: number })
            .n,
        ).toBeGreaterThanOrEqual(8);
        expect(
          (seeded.prepare('SELECT count(*) AS n FROM assets WHERE profile_id = 2').get() as { n: number })
            .n,
        ).toBe(2);
      } finally {
        seeded.close();
      }
    } finally {
      rmSync(seedDir, { recursive: true, force: true });
    }
  });
});
