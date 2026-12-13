import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '@/lib/auth/password';
import { createSession, createUser } from '@/lib/auth/store';
import { SESSION_COOKIE_NAME } from '@/lib/auth/tokens';
import { DEFAULT_PROFILE_ID, openDatabase, seedProfileDefaults, type Connection } from '@/lib/db/connect';
import {
  accounts,
  assets,
  categories,
  investmentTransactions,
  prices,
  profileMembers,
  profiles,
  transactions,
} from '@/lib/db/schema';
import { currentMonth, today } from '@/lib/domain/dates';
import { totals } from '@/lib/domain/portfolio';

const dir = mkdtempSync(join(tmpdir(), 'hisaab-family-view-'));
const dbFile = join(dir, 'family-view.db');
let activeToken = '';
let conn: Connection;

const profileAaravId = DEFAULT_PROFILE_ID;
let profileMeeraId = 0;
let profilePapaId = 0;

let meeraToken = '';
let soloToken = '';
let zeroToken = '';

let qFamily: typeof import('@/lib/queries/family');
let qInvestments: typeof import('@/lib/queries/investments');
let qMoney: typeof import('@/lib/queries/money');
let routeFamilyExport: typeof import('@/app/api/export/family/route');

beforeAll(async () => {
  const prev = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = dbFile;
  conn = openDatabase();
  process.env.DATABASE_PATH = prev;

  const { db, sqlite } = conn;
  const hash = await hashPassword('FamilyViewPass123');
  const month = currentMonth();
  const dateNow = today();
  const txDate = `${month}-05`;

  const meeraUser = createUser(db, {
    username: 'meera_view',
    displayName: 'Meera',
    passwordHash: hash,
    role: 'member',
  });
  const soloUser = createUser(db, {
    username: 'solo_view',
    displayName: 'Solo',
    passwordHash: hash,
    role: 'member',
  });
  const zeroUser = createUser(db, {
    username: 'zero_view',
    displayName: 'Zero',
    passwordHash: hash,
    role: 'member',
  });

  const meeraProfile = db
    .insert(profiles)
    .values({ name: 'Meera', avatarColor: 'c3' })
    .returning()
    .get();
  const papaProfile = db
    .insert(profiles)
    .values({ name: 'Papa', avatarColor: 'c4' })
    .returning()
    .get();
  seedProfileDefaults(sqlite, meeraProfile.id);
  seedProfileDefaults(sqlite, papaProfile.id);

  profileMeeraId = meeraProfile.id;
  profilePapaId = papaProfile.id;

  db.insert(profileMembers)
    .values([
      { profileId: profileAaravId, userId: meeraUser.id, role: 'viewer' },
      { profileId: profileMeeraId, userId: meeraUser.id, role: 'owner' },
      { profileId: profileMeeraId, userId: soloUser.id, role: 'viewer' },
    ])
    .run();

  // Seed Profile 1 (Aarav)
  const aIncomeCat = db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.profileId, profileAaravId), eq(categories.kind, 'income')))
    .get()!;
  const aExpenseCat = db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.profileId, profileAaravId), eq(categories.kind, 'expense')))
    .get()!;
  const aBank = db
    .insert(accounts)
    .values({
      profileId: profileAaravId,
      name: 'Aarav Bank',
      type: 'bank',
      openingBalance: 10_000_00,
      openingDate: '2025-01-01',
    })
    .returning()
    .get();
  db.insert(transactions)
    .values([
      {
        profileId: profileAaravId,
        date: txDate,
        type: 'income',
        amount: 2_500_00,
        accountId: aBank.id,
        categoryId: aIncomeCat.id,
        description: 'Aarav Bonus',
      },
      {
        profileId: profileAaravId,
        date: txDate,
        type: 'expense',
        amount: 500_00,
        accountId: aBank.id,
        categoryId: aExpenseCat.id,
        description: 'Aarav Groceries',
      },
    ])
    .run();
  const aAsset = db
    .insert(assets)
    .values({
      profileId: profileAaravId,
      name: 'Aarav Equity Fund',
      type: 'mutual_fund',
      assetClass: 'equity',
      valuation: 'units',
    })
    .returning()
    .get();
  db.insert(investmentTransactions)
    .values({
      profileId: profileAaravId,
      assetId: aAsset.id,
      date: '2025-01-15',
      action: 'buy',
      units: '100',
      price: '100',
      amount: 10_000_00,
    })
    .run();
  db.insert(prices)
    .values({ assetId: aAsset.id, date: dateNow, price: '120', source: 'manual' })
    .run();

  // Seed Profile 2 (Meera)
  const mExpenseCat = db
    .select({ id: categories.id })
    .from(categories)
    .where(and(eq(categories.profileId, profileMeeraId), eq(categories.kind, 'expense')))
    .get()!;
  const mBank = db
    .insert(accounts)
    .values({
      profileId: profileMeeraId,
      name: 'Meera Bank',
      type: 'bank',
      openingBalance: 5_000_00,
      openingDate: '2025-01-01',
    })
    .returning()
    .get();
  db.insert(transactions)
    .values({
      profileId: profileMeeraId,
      date: txDate,
      type: 'expense',
      amount: 1_000_00,
      accountId: mBank.id,
      categoryId: mExpenseCat.id,
      description: 'Meera Dining',
    })
    .run();
  const mAsset = db
    .insert(assets)
    .values({
      profileId: profileMeeraId,
      name: 'Meera Debt Bond',
      type: 'bond',
      assetClass: 'debt',
      valuation: 'manual',
    })
    .returning()
    .get();
  db.insert(investmentTransactions)
    .values({
      profileId: profileMeeraId,
      assetId: mAsset.id,
      date: '2025-06-01',
      action: 'deposit',
      amount: 8_000_00,
    })
    .run();

  // Profile 3 (Papa) starts empty for initial arithmetic invariant check

  meeraToken = createSession(db, { userId: meeraUser.id, activeProfileId: profileMeeraId }).rawToken;
  soloToken = createSession(db, { userId: soloUser.id, activeProfileId: profileMeeraId }).rawToken;
  zeroToken = createSession(db, { userId: zeroUser.id }).rawToken;

  vi.resetModules();
  vi.doMock('server-only', () => ({}));
  vi.doMock('next/cache', () => ({ revalidatePath: () => {} }));
  vi.doMock('next/headers', () => ({
    cookies: async () => ({
      get: (name: string) =>
        name === SESSION_COOKIE_NAME && activeToken ? { name, value: activeToken } : undefined,
      set: () => {},
    }),
    headers: async () => new Headers({ host: '127.0.0.1:3000' }),
  }));
  vi.doMock('@/lib/db/client', () => ({ db: conn.db, sqlite: conn.sqlite }));

  qFamily = await import('@/lib/queries/family');
  qInvestments = await import('@/lib/queries/investments');
  qMoney = await import('@/lib/queries/money');
  routeFamilyExport = await import('@/app/api/export/family/route');
});

afterAll(() => {
  vi.doUnmock('@/lib/db/client');
  vi.doUnmock('next/headers');
  vi.doUnmock('next/cache');
  vi.doUnmock('server-only');
  vi.resetModules();
  conn?.sqlite.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('family combined query and export', () => {
  it('matches exact per-profile sums, handles empty profiles cleanly, and avoids NaN on negative net worth', async () => {
    const asOf = today();
    const month = currentMonth();
    const overview = await qFamily.getFamilyOverview(
      [profileAaravId, profileMeeraId, profilePapaId],
      { asOf, month },
    );

    expect(overview.members.map((m) => m.id)).toEqual([profileAaravId, profileMeeraId, profilePapaId]);

    const perProfile = [profileAaravId, profileMeeraId, profilePapaId].map((pid) => {
      const strip = qMoney.moneyStrip(pid, month);
      const t = totals(qInvestments.portfolio(pid, asOf), asOf);
      return {
        pid,
        cash: strip.bankAndCash,
        investments: t.value,
        invested: t.invested,
        netWorth: strip.bankAndCash + t.value,
        income: strip.income,
        expense: strip.spending,
      };
    });

    const sum = <K extends keyof (typeof perProfile)[number]>(k: K) =>
      perProfile.reduce((acc, item) => acc + Number(item[k]), 0);

    expect(overview.totals.cash).toBe(sum('cash'));
    expect(overview.totals.investments).toBe(sum('investments'));
    expect(overview.totals.invested).toBe(sum('invested'));
    expect(overview.totals.netWorth).toBe(sum('netWorth'));
    expect(overview.monthCashflow.income).toBe(sum('income'));
    expect(overview.monthCashflow.expense).toBe(sum('expense'));
    expect(overview.monthCashflow.netSavings).toBe(sum('income') - sum('expense'));

    const papaSummary = overview.members.find((m) => m.id === profilePapaId)!;
    expect(papaSummary.cash).toBe(0);
    expect(papaSummary.investments).toBe(0);
    expect(papaSummary.netWorth).toBe(0);
    expect(Number.isFinite(papaSummary.sharePct)).toBe(true);
    expect(papaSummary.sharePct).toBe(0);

    // Asset allocation sums to totalInvestments (Aarav equity 12,000 + Meera debt 8,000)
    const equitySlice = overview.allocation.find((s) => s.assetClass === 'equity')!;
    const debtSlice = overview.allocation.find((s) => s.assetClass === 'debt')!;
    expect(equitySlice.value).toBe(12_000_00);
    expect(debtSlice.value).toBe(8_000_00);
    expect(overview.totals.xirr).not.toBeNull();

    // Negative net worth profile produces null sharePct (never NaN / Infinity)
    const debtProfile = conn.db
      .insert(profiles)
      .values({ name: 'DebtProfile', avatarColor: 'c5' })
      .returning()
      .get();
    seedProfileDefaults(conn.sqlite, debtProfile.id);
    conn.db
      .insert(accounts)
      .values({
        profileId: debtProfile.id,
        name: 'Debt Card',
        type: 'card',
        openingBalance: -50_000_00,
        openingDate: '2025-01-01',
      })
      .run();

    const negOnly = await qFamily.getFamilyOverview([debtProfile.id], { asOf, month });
    expect(negOnly.totals.netWorth).toBe(-50_000_00);
    expect(negOnly.members[0]!.sharePct).toBeNull();

    const withNeg = await qFamily.getFamilyOverview([profileAaravId, debtProfile.id], { asOf, month });
    expect(withNeg.totals.netWorth).toBeLessThan(0);
    for (const m of withNeg.members) {
      expect(m.sharePct).toBeNull();
    }
  });

  it('strictly scopes /family query and /api/export/family to permitted profiles (zero Papa leakage)', async () => {
    // Now add distinctive high-value data to Papa (which Meera CANNOT access)
    const pBank = conn.db
      .insert(accounts)
      .values({
        profileId: profilePapaId,
        name: 'Papa Secret Pension Bank',
        type: 'bank',
        openingBalance: 9_999_999_00,
        openingDate: '2025-01-01',
      })
      .returning()
      .get();
    expect(pBank.id).toBeGreaterThan(0);

    const pAsset = conn.db
      .insert(assets)
      .values({
        profileId: profilePapaId,
        name: 'Papa Sovereign Gold Hidden',
        type: 'gold',
        assetClass: 'gold',
        valuation: 'manual',
      })
      .returning()
      .get();
    conn.db
      .insert(investmentTransactions)
      .values({
        profileId: profilePapaId,
        assetId: pAsset.id,
        date: '2025-02-01',
        action: 'deposit',
        amount: 7_777_777_00,
      })
      .run();

    // Meera's scoped overview must contain ONLY Aarav + Meera
    const meeraOverview = await qFamily.getFamilyOverview([profileAaravId, profileMeeraId]);
    expect(meeraOverview.members.map((m) => m.id)).toEqual([profileAaravId, profileMeeraId]);
    expect(meeraOverview.accounts.some((a) => a.name.includes('Papa'))).toBe(false);
    expect(meeraOverview.holdings.some((h) => h.name.includes('Papa'))).toBe(false);

    // Export CSV as Meera
    activeToken = meeraToken;
    const res = await routeFamilyExport.GET();
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    const csv = await res.text();
    expect(csv).toContain('Aarav Equity Fund');
    expect(csv).toContain('Meera Debt Bond');
    expect(csv).not.toContain('Papa');
    expect(csv).not.toContain('9999999.00');
    expect(csv).not.toContain('7777777.00');
  });

  it('enforces auth (401 unauth, 403 zero-profile, 200 single-profile scoped) on GET /api/export/family', async () => {
    activeToken = '';
    const unauthRes = await routeFamilyExport.GET();
    expect(unauthRes.status).toBe(401);

    activeToken = zeroToken;
    const zeroRes = await routeFamilyExport.GET();
    expect(zeroRes.status).toBe(403);

    activeToken = soloToken;
    const soloRes = await routeFamilyExport.GET();
    expect(soloRes.status).toBe(200);
    const soloCsv = await soloRes.text();
    expect(soloCsv).toContain('Meera Debt Bond');
    expect(soloCsv).not.toContain('Aarav Equity Fund');
    expect(soloCsv).not.toContain('Papa');
  });
});
