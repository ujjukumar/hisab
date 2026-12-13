import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '@/lib/auth/password';
import { createSession, createUser } from '@/lib/auth/store';
import { SESSION_COOKIE_NAME } from '@/lib/auth/tokens';
import {
  DEFAULT_PROFILE_ID,
  openDatabase,
  seedProfileDefaults,
  type Connection,
} from '@/lib/db/connect';
import {
  accounts,
  assets,
  budgets,
  categories,
  investmentTransactions,
  prices,
  profileMembers,
  profileSettings,
  profiles,
  sessions,
  transactions,
  users,
  valuations,
} from '@/lib/db/schema';
import type { VrFile } from '@/lib/domain/valueResearch';

const dir = mkdtempSync(join(tmpdir(), 'hisaab-isolation-'));
const dbFile = join(dir, 'isolation.db');
let activeToken = '';
let conn: Connection;

const profileA = DEFAULT_PROFILE_ID;
let profileB = 0;
let adminToken = '';
let editorAToken = '';
let viewerAToken = '';
let editorBToken = '';

let acctA!: typeof accounts.$inferSelect;
let acctA2!: typeof accounts.$inferSelect;
let acctB!: typeof accounts.$inferSelect;
let catA!: typeof categories.$inferSelect;
let catAInc!: typeof categories.$inferSelect;
let catB!: typeof categories.$inferSelect;
let txnA!: typeof transactions.$inferSelect;
let txnB!: typeof transactions.$inferSelect;
let assetAUnit!: typeof assets.$inferSelect;
let assetBUnit!: typeof assets.$inferSelect;
let assetBFD!: typeof assets.$inferSelect;
let assetBManual!: typeof assets.$inferSelect;
let invTxnA!: typeof investmentTransactions.$inferSelect;
let invTxnB!: typeof investmentTransactions.$inferSelect;

let qMoney: typeof import('@/lib/queries/money');
let qBudgets: typeof import('@/lib/queries/budgets');
let qInvestments: typeof import('@/lib/queries/investments');
let qReports: typeof import('@/lib/queries/reports');
let qImports: typeof import('@/lib/queries/imports');
let qSettings: typeof import('@/lib/queries/settings');
let aAccounts: typeof import('@/lib/actions/accounts');
let aCategories: typeof import('@/lib/actions/categories');
let aBudgets: typeof import('@/lib/actions/budgets');
let aTransactions: typeof import('@/lib/actions/transactions');
let aInvestments: typeof import('@/lib/actions/investments');
let aApplyImport: typeof import('@/lib/actions/applyImport');
let aSettings: typeof import('@/lib/actions/settings');
let rExportAll: typeof import('@/app/api/export/all/route').GET;
let rExportTxns: typeof import('@/app/api/export/transactions/route').GET;
let rExportInv: typeof import('@/app/api/export/investments/route').GET;
let rExportInvTxns: typeof import('@/app/api/export/investment-transactions/route').GET;
let rExportPerf: typeof import('@/app/api/export/performance/route').GET;
let rExportReport: typeof import('@/app/api/export/report/route').GET;

function unzipAllEntries(buf: Buffer): { name: string; text: string }[] {
  const out: { name: string; text: string }[] = [];
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const total = buf.readUInt16LE(end + 10);
  let cd = buf.readUInt32LE(end + 16);
  for (let i = 0; i < total; i++) {
    const nameLen = buf.readUInt16LE(cd + 28);
    const extraLen = buf.readUInt16LE(cd + 30);
    const commentLen = buf.readUInt16LE(cd + 32);
    const packedSize = buf.readUInt32LE(cd + 20);
    const method = buf.readUInt16LE(cd + 10);
    const local = buf.readUInt32LE(cd + 42);
    const name = buf.subarray(cd + 46, cd + 46 + nameLen).toString('utf8');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(start, start + packedSize);
    const data = method === 0 ? raw : inflateRawSync(raw);
    out.push({ name, text: data.toString('utf8') });
    cd += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

beforeAll(async () => {
  const prev = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = dbFile;
  conn = openDatabase();
  process.env.DATABASE_PATH = prev;

  const { db, sqlite } = conn;
  const p2 = db.insert(profiles).values({ name: 'Family B', avatarColor: 'c2' }).returning().get();
  profileB = p2.id;
  seedProfileDefaults(sqlite, profileB);

  const hash = await hashPassword('IsolationPass123');
  const admin = createUser(db, { username: 'admin', displayName: 'Admin', passwordHash: hash, role: 'admin' });
  const editorA = createUser(db, { username: 'editor_a', displayName: 'Editor A', passwordHash: hash, role: 'member' });
  const viewerA = createUser(db, { username: 'viewer_a', displayName: 'Viewer A', passwordHash: hash, role: 'member' });
  const editorB = createUser(db, { username: 'editor_b', displayName: 'Editor B', passwordHash: hash, role: 'member' });

  db.insert(profileMembers)
    .values([
      { profileId: profileA, userId: editorA.id, role: 'editor' },
      { profileId: profileA, userId: viewerA.id, role: 'viewer' },
      { profileId: profileB, userId: editorB.id, role: 'editor' },
    ])
    .run();

  adminToken = createSession(db, { userId: admin.id, activeProfileId: profileA }).rawToken;
  editorAToken = createSession(db, { userId: editorA.id, activeProfileId: profileA }).rawToken;
  viewerAToken = createSession(db, { userId: viewerA.id, activeProfileId: profileA }).rawToken;
  editorBToken = createSession(db, { userId: editorB.id, activeProfileId: profileB }).rawToken;

  // Distinct profile_settings
  db.update(profileSettings)
    .set({ value: '4' })
    .where(and(eq(profileSettings.profileId, profileA), eq(profileSettings.key, 'financial_year_start_month')))
    .run();
  db.update(profileSettings)
    .set({ value: '"quarterly"' })
    .where(and(eq(profileSettings.profileId, profileA), eq(profileSettings.key, 'default_fd_compounding')))
    .run();
  db.update(profileSettings)
    .set({ value: '1' })
    .where(and(eq(profileSettings.profileId, profileB), eq(profileSettings.key, 'financial_year_start_month')))
    .run();
  db.update(profileSettings)
    .set({ value: '"monthly"' })
    .where(and(eq(profileSettings.profileId, profileB), eq(profileSettings.key, 'default_fd_compounding')))
    .run();

  // Accounts (both have "HDFC Savings"!)
  acctA = db
    .insert(accounts)
    .values({ profileId: profileA, name: 'HDFC Savings', type: 'bank', openingBalance: 100000, openingDate: '2026-01-01' })
    .returning()
    .get();
  acctA2 = db
    .insert(accounts)
    .values({ profileId: profileA, name: 'Alpha Card', type: 'card', openingBalance: 0, openingDate: '2026-01-01' })
    .returning()
    .get();
  acctB = db
    .insert(accounts)
    .values({ profileId: profileB, name: 'HDFC Savings', type: 'bank', openingBalance: 900000, openingDate: '2026-01-01' })
    .returning()
    .get();

  catA = db.select().from(categories).where(and(eq(categories.profileId, profileA), eq(categories.name, 'Groceries'))).get()!;
  catAInc = db.select().from(categories).where(and(eq(categories.profileId, profileA), eq(categories.name, 'Salary'))).get()!;
  catB = db.select().from(categories).where(and(eq(categories.profileId, profileB), eq(categories.name, 'Groceries'))).get()!;
  const catBInc = db.select().from(categories).where(and(eq(categories.profileId, profileB), eq(categories.name, 'Salary'))).get()!;

  db.insert(budgets)
    .values([
      { profileId: profileA, categoryId: catA.id, startMonth: '2026-09', amount: 500000 },
      { profileId: profileB, categoryId: catB.id, startMonth: '2026-09', amount: 1200000 },
    ])
    .run();

  assetAUnit = db
    .insert(assets)
    .values({ profileId: profileA, name: 'Alpha Equity Fund', type: 'mutual_fund', assetClass: 'equity', valuation: 'units', symbol: 'INF00000000A' })
    .returning()
    .get();
  assetBUnit = db
    .insert(assets)
    .values({ profileId: profileB, name: 'Beta Secret Fund', type: 'mutual_fund', assetClass: 'equity', valuation: 'units', symbol: 'INF00000000B' })
    .returning()
    .get();
  assetBFD = db
    .insert(assets)
    .values({ profileId: profileB, name: 'Beta Fixed Deposit', type: 'fixed_deposit', assetClass: 'debt', valuation: 'fd', interestRate: '7.5', compounding: 'monthly', startDate: '2026-01-01' })
    .returning()
    .get();
  assetBManual = db
    .insert(assets)
    .values({ profileId: profileB, name: 'Beta PPF', type: 'ppf', assetClass: 'debt', valuation: 'manual', startDate: '2026-01-01' })
    .returning()
    .get();

  db.insert(prices)
    .values([
      { assetId: assetAUnit.id, date: '2026-09-25', price: '110', source: 'manual' },
      { assetId: assetBUnit.id, date: '2026-09-25', price: '220', source: 'manual' },
    ])
    .run();
  db.insert(valuations).values({ assetId: assetBManual.id, date: '2026-09-25', value: 750000 }).run();

  invTxnA = db
    .insert(investmentTransactions)
    .values({ profileId: profileA, assetId: assetAUnit.id, date: '2026-09-10', action: 'buy', units: '10', price: '100', amount: 100000 })
    .returning()
    .get();
  invTxnB = db
    .insert(investmentTransactions)
    .values({ profileId: profileB, assetId: assetBUnit.id, date: '2026-09-10', action: 'buy', units: '20', price: '200', amount: 400000 })
    .returning()
    .get();
  db.insert(investmentTransactions)
    .values([
      { profileId: profileB, assetId: assetBFD.id, date: '2026-01-01', action: 'deposit', amount: 500000 },
      { profileId: profileB, assetId: assetBManual.id, date: '2026-01-01', action: 'deposit', amount: 700000 },
    ])
    .run();

  txnA = db
    .insert(transactions)
    .values({ profileId: profileA, date: '2026-09-12', type: 'expense', amount: 4500, accountId: acctA.id, categoryId: catA.id, description: 'ALPHA_GROCERY_MARKER' })
    .returning()
    .get();
  db.insert(transactions)
    .values([
      { profileId: profileA, date: '2026-09-01', type: 'income', amount: 250000, accountId: acctA.id, categoryId: catAInc.id, description: 'ALPHA_SALARY_MARKER' },
      { profileId: profileA, date: '2026-09-14', type: 'transfer', amount: 2000, accountId: acctA.id, toAccountId: acctA2.id, description: 'ALPHA_TRANSFER_MARKER' },
      { profileId: profileA, date: '2026-09-10', type: 'transfer', amount: 100000, accountId: acctA.id, description: 'Buy Alpha Equity', investmentTxnId: invTxnA.id },
    ])
    .run();
  txnB = db
    .insert(transactions)
    .values({ profileId: profileB, date: '2026-09-12', type: 'expense', amount: 98765, accountId: acctB.id, categoryId: catB.id, description: 'BETA_SECRET_MARKER' })
    .returning()
    .get();
  db.insert(transactions)
    .values([
      { profileId: profileB, date: '2026-09-01', type: 'income', amount: 888800, accountId: acctB.id, categoryId: catBInc.id, description: 'BETA_SALARY_MARKER' },
      { profileId: profileB, date: '2026-09-10', type: 'transfer', amount: 400000, accountId: acctB.id, description: 'Buy Beta Secret', investmentTxnId: invTxnB.id },
    ])
    .run();

  vi.resetModules();
  vi.doMock('server-only', () => ({}));
  vi.doMock('next/cache', () => ({ revalidatePath: () => {} }));
  vi.doMock('next/navigation', () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); } }));
  vi.doMock('next/headers', () => ({
    cookies: async () => ({
      get: (name: string) => (name === SESSION_COOKIE_NAME && activeToken ? { name, value: activeToken } : undefined),
      set: () => {},
    }),
    headers: async () => new Headers({ host: '127.0.0.1:3000' }),
  }));
  vi.doMock('@/lib/db/client', () => ({ db: conn.db, sqlite: conn.sqlite }));

  qMoney = await import('@/lib/queries/money');
  qBudgets = await import('@/lib/queries/budgets');
  qInvestments = await import('@/lib/queries/investments');
  qReports = await import('@/lib/queries/reports');
  qImports = await import('@/lib/queries/imports');
  qSettings = await import('@/lib/queries/settings');
  aAccounts = await import('@/lib/actions/accounts');
  aCategories = await import('@/lib/actions/categories');
  aBudgets = await import('@/lib/actions/budgets');
  aTransactions = await import('@/lib/actions/transactions');
  aInvestments = await import('@/lib/actions/investments');
  aApplyImport = await import('@/lib/actions/applyImport');
  aSettings = await import('@/lib/actions/settings');
  rExportAll = (await import('@/app/api/export/all/route')).GET;
  rExportTxns = (await import('@/app/api/export/transactions/route')).GET;
  rExportInv = (await import('@/app/api/export/investments/route')).GET;
  rExportInvTxns = (await import('@/app/api/export/investment-transactions/route')).GET;
  rExportPerf = (await import('@/app/api/export/performance/route')).GET;
  rExportReport = (await import('@/app/api/export/report/route')).GET;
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

describe('cross-profile isolation', () => {
  it('isolates all queries and settings strictly by profileId', async () => {
    expect(qMoney.listAccounts(profileA).map((a) => a.id)).toEqual([acctA.id, acctA2.id]);
    expect(qMoney.listAccounts(profileB).map((a) => a.id)).toEqual([acctB.id]);

    const txnsA = qMoney.listTransactions(profileA, qMoney.parseTxnFilters({ from: '2026-09-01', to: '2026-09-30' }));
    expect(txnsA.rows.some((r) => r.description === 'ALPHA_GROCERY_MARKER')).toBe(true);
    expect(txnsA.rows.some((r) => r.description.includes('BETA_'))).toBe(false);

    const budgetsA = qBudgets.monthBudgets(profileA, '2026-09');
    const budgetsB = qBudgets.monthBudgets(profileB, '2026-09');
    expect(budgetsA.budget).toBe(500000);
    expect(budgetsB.budget).toBe(1200000);

    expect(qInvestments.portfolio(profileA, '2026-09-28').map((r) => r.asset.name)).toEqual(['Alpha Equity Fund']);
    expect(qInvestments.portfolio(profileB, '2026-09-28').map((r) => r.asset.name)).toEqual([
      'Beta Fixed Deposit',
      'Beta PPF',
      'Beta Secret Fund',
    ]);
    expect(qInvestments.getAssetDetail(profileA, assetBUnit.id)).toBeNull();
    expect(qInvestments.getAssetDetail(profileB, assetBUnit.id)?.asset.id).toBe(assetBUnit.id);
    expect(qInvestments.holdingHistory(profileA, assetBUnit.id)).toEqual([]);
    expect(qInvestments.listInvestmentTxns(profileA, qInvestments.parseInvTxnFilters({})).rows.map((r) => r.id)).toEqual([invTxnA.id]);

    const repA = await qReports.yearReport(profileA, { year: '2026', basis: 'fy' });
    const repB = await qReports.yearReport(profileB, { year: '2026', basis: 'cal' });
    expect(repA.months[0]).toBe('2026-04');
    expect(repB.months[0]).toBe('2026-01');
    expect(repA.spending.reduce((s, r) => s + r.total, 0)).toBe(4500);
    expect(repB.spending.reduce((s, r) => s + r.total, 0)).toBe(98765);

    expect(await qSettings.financialYearStartMonth(profileA)).toBe(4);
    expect(await qSettings.financialYearStartMonth(profileB)).toBe(1);
    expect(await qSettings.defaultCompounding(profileA)).toBe('quarterly');
    expect(await qSettings.defaultCompounding(profileB)).toBe('monthly');
  });

  it('rejects forged cross-profile IDs and cross-profile undo tokens', async () => {
    activeToken = editorAToken;

    // Account IDOR
    expect((await aAccounts.saveAccount(acctB.id, form({ name: 'Hacked', type: 'bank', openingBalance: '0', openingDate: '2026-01-01' }))).ok).toBe(false);
    expect((await aAccounts.setAccountArchived(acctB.id, true)).ok).toBe(false);
    expect((await aAccounts.deleteAccount(acctB.id)).ok).toBe(false);
    expect(conn.db.select().from(accounts).where(eq(accounts.id, acctB.id)).get()?.name).toBe('HDFC Savings');

    // Category & Budget IDOR
    expect((await aCategories.saveCategory(catB.id, form({ name: 'Hacked', kind: 'expense', color: 'c1' }))).ok).toBe(false);
    expect((await aCategories.setCategoryArchived(catB.id, true)).ok).toBe(false);
    expect((await aCategories.deleteCategory(catB.id)).ok).toBe(false);
    expect((await aCategories.mergeCategory(catA.id, catB.id)).ok).toBe(false);
    expect((await aBudgets.setBudget({ categoryId: catB.id, month: '2026-09', amount: '100' })).ok).toBe(false);

    // Transaction IDOR & cross-profile FK forging
    expect((await aTransactions.saveTransaction(txnB.id, form({ date: '2026-09-12', type: 'expense', amount: '100', accountId: String(acctA.id), categoryId: String(catA.id), description: 'Forged' }))).ok).toBe(false);
    expect((await aTransactions.saveTransaction(null, form({ date: '2026-09-12', type: 'expense', amount: '100', accountId: String(acctB.id), categoryId: String(catA.id), description: 'Forged acct' }))).ok).toBe(false);
    expect((await aTransactions.saveTransaction(null, form({ date: '2026-09-12', type: 'expense', amount: '100', accountId: String(acctA.id), categoryId: String(catB.id), description: 'Forged cat' }))).ok).toBe(false);
    expect((await aTransactions.deleteTransaction(txnB.id)).ok).toBe(false);
    expect(conn.db.select().from(transactions).where(eq(transactions.id, txnB.id)).get()?.description).toBe('BETA_SECRET_MARKER');

    // Cross-profile undo token cannot be replayed or consumed by Profile B
    const delA = await aTransactions.deleteTransaction(txnA.id);
    expect(delA.ok).toBe(true);
    activeToken = editorBToken;
    expect((await aTransactions.undoDelete(delA.ok ? delA.undo! : '')).ok).toBe(false);
    activeToken = editorAToken;
    expect((await aTransactions.undoDelete(delA.ok ? delA.undo! : '')).ok).toBe(true);

    // Asset, InvestmentTxn, Price, Valuation IDOR
    expect((await aInvestments.saveAsset(assetBUnit.id, form({ name: 'Hacked', type: 'mutual_fund', assetClass: 'equity' }))).ok).toBe(false);
    expect((await aInvestments.setAssetArchived(assetBManual.id, true)).ok).toBe(false);
    expect((await aInvestments.deleteInvestmentTxn(invTxnB.id)).ok).toBe(false);
    expect((await aInvestments.saveInvestmentTxn(invTxnB.id, form({ assetId: String(assetBUnit.id), date: '2026-09-10', action: 'buy', units: '1', price: '100', amount: '100' }))).ok).toBe(false);
    expect((await aInvestments.saveInvestmentTxn(null, form({ assetId: String(assetBUnit.id), date: '2026-09-10', action: 'buy', units: '1', price: '100', amount: '100' }))).ok).toBe(false);
    expect((await aInvestments.saveInvestmentTxn(null, form({ assetId: String(assetAUnit.id), accountId: String(acctB.id), date: '2026-09-10', action: 'buy', units: '1', price: '100', amount: '100' }))).ok).toBe(false);

    const priceRes = await aInvestments.saveUpdates(form({ date: '2026-09-26', [`u-${assetBUnit.id}`]: '999' }));
    expect(priceRes.ok).toBe(false);
    const valRes = await aInvestments.saveUpdates(form({ date: '2026-09-26', [`u-${assetBManual.id}`]: '9999' }));
    expect(valRes.ok).toBe(false);
    expect(conn.db.select().from(prices).where(eq(prices.assetId, assetBUnit.id)).all()).toHaveLength(1);
    expect(conn.db.select().from(valuations).where(eq(valuations.assetId, assetBManual.id)).all()).toHaveLength(1);
  });

  it('isolates Value Research import planning and writes by profileId', () => {
    const vrFile: VrFile = {
      rows: [
        {
          isin: 'INF00000000B',
          name: 'Imported Alpha Mirror Fund',
          type: 'mutual_fund',
          accountRef: 'Folio 99',
          date: '2026-09-10',
          action: 'buy',
          units: '20',
          price: '200',
          amount: 400000,
          fees: 0,
          priceAdjusted: false,
          sheet: 'Transactions',
          line: 2,
        },
      ],
      skipped: [],
      problems: [],
    };
    const plan = qImports.planImport(conn.db, profileA, vrFile);
    expect(plan.duplicates).toBe(0);
    expect(plan.investments[0]?.assetId).toBeNull();
    expect(plan.add).toHaveLength(1);

    // Reject forged accountId from Profile B
    expect(aApplyImport.applyImport(conn.db, profileA, vrFile, { match: {}, assetClass: {} }, acctB.id).ok).toBe(false);

    // Applying into Profile A creates a separate Profile A asset & txn without touching Profile B
    const applied = aApplyImport.applyImport(conn.db, profileA, vrFile, { match: {}, assetClass: {} }, acctA.id);
    expect(applied).toEqual({ ok: true, added: 1 });
    expect(conn.db.select().from(assets).where(eq(assets.profileId, profileA)).all()).toHaveLength(2);
    expect(conn.db.select().from(investmentTransactions).where(eq(investmentTransactions.profileId, profileB)).all()).toHaveLength(3);
  });

  it('allows viewer exports scoped to Profile A while blocking all mutations', async () => {
    activeToken = viewerAToken;

    // Exports succeed with Profile A data and zero Profile B leaks
    const resAll = await rExportAll();
    expect(resAll.status).toBe(200);
    const entries = unzipAllEntries(Buffer.from(await resAll.arrayBuffer()));
    expect(entries.some((e) => e.name === 'users.csv' || e.name === 'sessions.csv')).toBe(false);
    const joinedAll = entries.map((e) => e.text).join('\n');
    expect(joinedAll).toContain('ALPHA_GROCERY_MARKER');
    expect(joinedAll).not.toContain('BETA_');
    expect(joinedAll).not.toContain('Beta Secret Fund');

    const resTxns = await rExportTxns(new Request('http://127.0.0.1:3000/api/export/transactions?from=2026-09-01&to=2026-09-30'));
    expect(resTxns.status).toBe(200);
    const csvTxns = await resTxns.text();
    expect(csvTxns).toContain('ALPHA_GROCERY_MARKER');
    expect(csvTxns).not.toContain('BETA_');

    const resInv = await rExportInv(new Request('http://127.0.0.1:3000/api/export/investments'));
    expect(resInv.status).toBe(200);
    const csvInv = await resInv.text();
    expect(csvInv).toContain('Alpha Equity Fund');
    expect(csvInv).not.toContain('Beta ');

    const resInvTxns = await rExportInvTxns(new Request('http://127.0.0.1:3000/api/export/investment-transactions'));
    expect(resInvTxns.status).toBe(200);
    const csvInvTxns = await resInvTxns.text();
    expect(csvInvTxns).toContain('Alpha Equity Fund');
    expect(csvInvTxns).not.toContain('Beta ');

    const resPerf = await rExportPerf(new Request('http://127.0.0.1:3000/api/export/performance'));
    expect(resPerf.status).toBe(200);
    const csvPerf = await resPerf.text();
    expect(csvPerf).toContain('Alpha Equity Fund');
    expect(csvPerf).not.toContain('Beta ');

    const resRep = await rExportReport(new Request('http://127.0.0.1:3000/api/export/report?year=2026&basis=fy'));
    expect(resRep.status).toBe(200);
    const csvRep = await resRep.text();
    expect(csvRep).toContain('45.00');
    expect(csvRep).not.toContain('987.65');

    // Viewer mutations are blocked
    expect((await aAccounts.saveAccount(null, form({ name: 'Viewer Acct', type: 'bank', openingBalance: '0', openingDate: '2026-01-01' }))).ok).toBe(false);
    expect((await aTransactions.saveTransaction(null, form({ date: '2026-09-12', type: 'expense', amount: '100', accountId: String(acctA.id), categoryId: String(catA.id), description: 'Viewer Txn' }))).ok).toBe(false);
    expect((await aInvestments.saveUpdates(form({ date: '2026-09-26', [`u-${assetAUnit.id}`]: '120' }))).ok).toBe(false);
    expect((await aSettings.savePreferences(form({ financialYearStartMonth: '1', defaultCompounding: 'monthly' }))).ok).toBe(false);
  });

  it('preserves users, sessions, profiles, and memberships during startFresh', async () => {
    activeToken = adminToken;
    const usersBefore = conn.db.select().from(users).all().length;
    const sessionsBefore = conn.db.select().from(sessions).all().length;
    const profilesBefore = conn.db.select().from(profiles).all().length;
    const membersBefore = conn.db.select().from(profileMembers).all().length;

    const res = await aSettings.startFresh({ confirm: 'DELETE' });
    expect(res.ok).toBe(true);

    expect(conn.db.select().from(users).all()).toHaveLength(usersBefore);
    expect(conn.db.select().from(sessions).all()).toHaveLength(sessionsBefore);
    expect(conn.db.select().from(profiles).all()).toHaveLength(profilesBefore);
    expect(conn.db.select().from(profileMembers).all()).toHaveLength(membersBefore);
    expect(conn.db.select().from(transactions).all()).toHaveLength(0);
    expect(conn.db.select().from(accounts).all()).toHaveLength(0);
    expect(conn.db.select().from(assets).all()).toHaveLength(0);
    expect(conn.db.select().from(categories).where(eq(categories.profileId, profileA)).all().length).toBeGreaterThan(0);
    expect(conn.db.select().from(categories).where(eq(categories.profileId, profileB)).all().length).toBeGreaterThan(0);
    expect(await qSettings.isSampleData()).toBe(false);
  });
});
