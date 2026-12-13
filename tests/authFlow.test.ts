import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '@/lib/auth/password';
import { createSession, createUser, getSessionContext } from '@/lib/auth/store';
import { SESSION_COOKIE_NAME, hashSessionToken } from '@/lib/auth/tokens';
import { openDatabase, type Connection } from '@/lib/db/connect';
import { users } from '@/lib/db/schema';

class RedirectSignal extends Error {
  readonly location: string;
  constructor(location: string) {
    super(`NEXT_REDIRECT:${location}`);
    this.location = location;
  }
}

const dir = mkdtempSync(join(tmpdir(), 'hisaab-authflow-'));
const dbFile = join(dir, 'flow.db');
const cookieJar = new Map<string, { value: string; secure?: boolean }>();
let reqHeaders = new Headers({ host: '127.0.0.1:3000', 'x-forwarded-for': '127.0.0.1' });
let conn: Connection;

let completeSetupAction: typeof import('@/lib/actions/auth').completeSetupAction;
let loginAction: typeof import('@/lib/actions/auth').loginAction;
let logoutAction: typeof import('@/lib/actions/auth').logoutAction;
let changeOwnPasswordAction: typeof import('@/lib/actions/auth').changeOwnPasswordAction;
let backupPost: typeof import('@/app/api/backup/route').POST;
let exportAllGet: typeof import('@/app/api/export/all/route').GET;
let exportTxnsGet: typeof import('@/app/api/export/transactions/route').GET;

beforeAll(async () => {
  const prev = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = dbFile;
  conn = openDatabase();
  process.env.DATABASE_PATH = prev;

  vi.resetModules();
  vi.doMock('server-only', () => ({}));
  vi.doMock('next/cache', () => ({ revalidatePath: () => {} }));
  vi.doMock('next/navigation', () => ({
    redirect: (location: string) => {
      throw new RedirectSignal(location);
    },
  }));
  vi.doMock('next/headers', () => ({
    cookies: async () => ({
      get: (name: string) => {
        const found = cookieJar.get(name);
        return found ? { name, value: found.value } : undefined;
      },
      set: (name: string, value: string, opts?: { secure?: boolean; maxAge?: number }) => {
        if (opts?.maxAge === 0 || value === '') cookieJar.delete(name);
        else cookieJar.set(name, { value, secure: opts?.secure });
      },
    }),
    headers: async () => reqHeaders,
  }));
  vi.doMock('@/lib/db/client', () => ({ db: conn.db, sqlite: conn.sqlite }));

  ({
    completeSetupAction,
    loginAction,
    logoutAction,
    changeOwnPasswordAction,
  } = await import('@/lib/actions/auth'));
  ({ POST: backupPost } = await import('@/app/api/backup/route'));
  ({ GET: exportAllGet } = await import('@/app/api/export/all/route'));
  ({ GET: exportTxnsGet } = await import('@/app/api/export/transactions/route'));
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

function form(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
}

describe('auth server actions and API route authorization', () => {
  it('completes initial setup once and rejects a second setup attempt', async () => {
    cookieJar.clear();
    const setupForm = form({
      profileName: 'Household',
      displayName: 'Ujju',
      username: 'ujju',
      password: 'SetupPassword123',
      confirmPassword: 'SetupPassword123',
    });

    let redirectedTo = '';
    try {
      await completeSetupAction(setupForm);
    } catch (err) {
      if (err instanceof RedirectSignal) redirectedTo = err.location;
      else throw err;
    }
    expect(redirectedTo).toBe('/');
    const cookie = cookieJar.get(SESSION_COOKIE_NAME);
    expect(cookie?.value).toBeTruthy();
    expect(cookie?.secure).toBe(false);

    const ctx = getSessionContext(conn.db, cookie!.value);
    expect(ctx?.user.role).toBe('admin');
    expect(ctx?.activeProfile?.name).toBe('Household');

    const second = await completeSetupAction(setupForm);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.message).toBe('Setup has already been completed.');
  });

  it('signs out, signs in with safe next, uses identical error messages, and rate-limits', async () => {
    // Logout clears session and redirects to /login
    let logoutRedirect = '';
    try {
      await logoutAction();
    } catch (err) {
      if (err instanceof RedirectSignal) logoutRedirect = err.location;
      else throw err;
    }
    expect(logoutRedirect).toBe('/login');
    expect(cookieJar.get(SESSION_COOKIE_NAME)).toBeUndefined();

    // Create a disabled user too
    const disabled = createUser(conn.db, {
      username: 'disableduser',
      displayName: 'Disabled',
      passwordHash: await hashPassword('DisabledPass123'),
      role: 'member',
      isActive: false,
    });
    expect(disabled.isActive).toBe(false);

    const unknownRes = await loginAction(
      form({ username: 'nobody', password: 'WrongPassword123', next: '/money' }),
    );
    const wrongPassRes = await loginAction(
      form({ username: 'ujju', password: 'WrongPassword123', next: '/money' }),
    );
    const disabledRes = await loginAction(
      form({ username: 'disableduser', password: 'DisabledPass123', next: '/money' }),
    );
    expect(unknownRes).toEqual(wrongPassRes);
    expect(wrongPassRes).toEqual(disabledRes);
    expect(wrongPassRes.ok).toBe(false);
    if (!wrongPassRes.ok) expect(wrongPassRes.message).toBe('Invalid username or password.');

    // Rate limit kicks in on 10th failure for (ip, username)
    for (let i = 0; i < 9; i++) {
      await loginAction(form({ username: 'ujju', password: 'WrongPassword123' }));
    }
    const locked = await loginAction(form({ username: 'ujju', password: 'SetupPassword123' }));
    expect(locked.ok).toBe(false);
    if (!locked.ok) expect(locked.message).toMatch(/Too many failed/);

    // Login from another IP succeeds and sets Secure cookie on Tailscale HTTPS
    reqHeaders = new Headers({
      host: '127.0.0.1:8787',
      'x-forwarded-host': 'myvm.tail276cc3.ts.net',
      'x-forwarded-proto': 'https',
      'x-forwarded-for': '100.64.0.2',
    });
    let loginRedirect = '';
    try {
      await loginAction(
        form({ username: 'ujju', password: 'SetupPassword123', next: '//evil.com' }),
      );
    } catch (err) {
      if (err instanceof RedirectSignal) loginRedirect = err.location;
      else throw err;
    }
    expect(loginRedirect).toBe('/');
    expect(cookieJar.get(SESSION_COOKIE_NAME)?.secure).toBe(true);
  });

  it('changes own password and revokes other sessions while keeping current session valid', async () => {
    reqHeaders = new Headers({ host: '127.0.0.1:3000', 'x-forwarded-for': '127.0.0.1' });
    const admin = conn.db.select().from(users).where(eq(users.username, 'ujju')).get()!;
    const current = createSession(conn.db, { userId: admin.id });
    const other = createSession(conn.db, { userId: admin.id });
    cookieJar.set(SESSION_COOKIE_NAME, { value: current.rawToken });

    const badCurrent = await changeOwnPasswordAction(
      form({
        currentPassword: 'WrongPassword123',
        newPassword: 'UpdatedPassword123',
        confirmPassword: 'UpdatedPassword123',
      }),
    );
    expect(badCurrent.ok).toBe(false);

    const changed = await changeOwnPasswordAction(
      form({
        currentPassword: 'SetupPassword123',
        newPassword: 'UpdatedPassword123',
        confirmPassword: 'UpdatedPassword123',
      }),
    );
    expect(changed.ok).toBe(true);
    expect(getSessionContext(conn.db, current.rawToken)).not.toBeNull();
    expect(getSessionContext(conn.db, other.rawToken)).toBeNull();

    // Clean up tokenHash check
    expect(hashSessionToken(current.rawToken)).toBe(current.tokenHash);
  });

  it('enforces API authorization on /api/backup and /api/export/*', async () => {
    // Unauthenticated -> 401
    cookieJar.clear();
    const unauthBackup = await backupPost();
    expect(unauthBackup.status).toBe(401);
    const unauthExportAll = await exportAllGet();
    expect(unauthExportAll.status).toBe(401);
    const unauthExportTxns = await exportTxnsGet(
      new Request('http://127.0.0.1:3000/api/export/transactions'),
    );
    expect(unauthExportTxns.status).toBe(401);

    // Non-admin member with 0 profiles -> 403 on both /api/backup and /api/export/*
    const member = createUser(conn.db, {
      username: 'member0',
      displayName: 'Member Zero',
      passwordHash: await hashPassword('MemberPass123'),
      role: 'member',
    });
    const memSess = createSession(conn.db, { userId: member.id });
    cookieJar.set(SESSION_COOKIE_NAME, { value: memSess.rawToken });

    const forbiddenBackup = await backupPost();
    expect(forbiddenBackup.status).toBe(403);
    const forbiddenExportAll = await exportAllGet();
    expect(forbiddenExportAll.status).toBe(403);
    const forbiddenExportTxns = await exportTxnsGet(
      new Request('http://127.0.0.1:3000/api/export/transactions'),
    );
    expect(forbiddenExportTxns.status).toBe(403);
  });
});
