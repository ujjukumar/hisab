import 'server-only';
import { and, asc, desc, eq, gte, lte, or, sql, type SQL } from 'drizzle-orm';
import { alias } from 'drizzle-orm/sqlite-core';
import { db } from '@/lib/db/client';
import { accounts, budgets, categories, fxRates, transactions } from '@/lib/db/schema';
import { fxForDate, usdCentsToPaise } from '@/lib/domain/fx';
import { accountBalance, summarise, type Flow } from '@/lib/domain/balances';
import {
  currentMonth,
  daysInMonth,
  endOfMonth,
  financialYearLabel,
  financialYearOf,
  financialYearRange,
  isValidDate,
  monthEndsBetween,
  monthOf,
  startOfMonth,
  today,
  type IsoDate,
  type IsoMonth,
} from '@/lib/domain/dates';
import type { Paise } from '@/lib/domain/money';
import { monthBudgets } from './budgets';
import { financialYearStartMonth } from './settings';

// ponytail: balances replay every transaction on each request. Fine for a
// household's few thousand rows a year; add a per-account running total if it ever drags.
export function allFlows(profileId: number): Flow[] {
  return db
    .select({
      date: transactions.date,
      type: transactions.type,
      amount: transactions.amount,
      toAmount: transactions.toAmount,
      accountId: transactions.accountId,
      toAccountId: transactions.toAccountId,
    })
    .from(transactions)
    .where(eq(transactions.profileId, profileId))
    .all();
}

/** Every stored USD/INR daily rate, by date. */
export function allFxRates(): Map<IsoDate, string> {
  return new Map(
    db
      .select({ date: fxRates.date, rate: fxRates.rate })
      .from(fxRates)
      .all()
      .map((r) => [r.date, r.rate] as const),
  );
}

/** A row's amount in paise: a USD row converts at its stored rate, else that day's rate. */
export function amountInInr(
  row: { amount: number; date: IsoDate; fxRate?: string | null; currency?: string | null },
  rates: ReadonlyMap<IsoDate, string>,
): Paise {
  if (row.currency !== 'USD') return row.amount;
  const rate = row.fxRate ?? fxForDate(rates, row.date);
  return rate ? usdCentsToPaise(row.amount, rate) : row.amount;
}

/* ---------- accounts ---------- */

export type AccountRow = {
  id: number;
  name: string;
  type: (typeof accounts.$inferSelect)['type'];
  currency: (typeof accounts.$inferSelect)['currency'];
  openingBalance: Paise;
  openingDate: IsoDate;
  note: string | null;
  /** Day of the month a card's bill is due; null for other accounts or when not set. */
  dueDay: number | null;
  archived: boolean;
  /** Balance in the account's own minor units (cents for a USD account). */
  balance: Paise;
  /** Balance converted to paise at `onDate`'s USD/INR rate (paise itself for INR accounts). */
  balanceInr: Paise;
  lastDate: IsoDate | null;
  transactionCount: number;
};

/** Every account of `profileId` with its balance at the end of `onDate`. */
export function listAccounts(profileId: number, onDate: IsoDate = today()): AccountRow[] {
  const flows = allFlows(profileId);
  const rates = allFxRates();
  return db
    .select()
    .from(accounts)
    .where(eq(accounts.profileId, profileId))
    .orderBy(asc(accounts.sortOrder), asc(accounts.id))
    .all()
    .map((a) => {
      let lastDate: IsoDate | null = null;
      let transactionCount = 0;
      for (const f of flows) {
        if (f.accountId !== a.id && f.toAccountId !== a.id) continue;
        transactionCount += 1;
        if (!lastDate || f.date > lastDate) lastDate = f.date;
      }
      const balance = accountBalance(a, flows, onDate);
      const rate = a.currency === 'USD' ? fxForDate(rates, onDate) : null;
      return {
        id: a.id,
        name: a.name,
        type: a.type,
        currency: a.currency,
        openingBalance: a.openingBalance,
        openingDate: a.openingDate,
        note: a.note,
        dueDay: a.dueDay,
        archived: a.archived === 1,
        balance,
        balanceInr: rate ? usdCentsToPaise(balance, rate) : balance,
        lastDate,
        transactionCount,
      };
    });
}

/* ---------- categories ---------- */

export type CategoryOption = {
  id: number;
  name: string;
  kind: 'income' | 'expense';
  color: string;
  archived: boolean;
};

export function listCategories(profileId: number): CategoryOption[] {
  return db
    .select({
      id: categories.id,
      name: categories.name,
      kind: categories.kind,
      color: categories.color,
      archived: sql<boolean>`${categories.archived} = 1`.mapWith(Boolean),
    })
    .from(categories)
    .where(eq(categories.profileId, profileId))
    .orderBy(asc(categories.sortOrder), asc(categories.name))
    .all();
}

export type CategoryRow = CategoryOption & { count: number; total: Paise; used: boolean };

/** Every category with its transactions this financial year, and whether anything refers to it at all. */
export async function listCategoriesWithTotals(profileId: number): Promise<{
  rows: CategoryRow[];
  yearLabel: string;
}> {
  const startMonth = await financialYearStartMonth(profileId);
  const year = financialYearOf(today(), startMonth);
  const range = financialYearRange(year, startMonth);
  const rates = allFxRates();
  const totals = new Map<number | null, { n: number; total: number }>();
  for (const r of db
    .select({
      id: transactions.categoryId,
      amount: transactions.amount,
      date: transactions.date,
      fxRate: transactions.fxRate,
      currency: accounts.currency,
    })
    .from(transactions)
    .leftJoin(accounts, eq(transactions.accountId, accounts.id))
    .where(
      and(
        eq(transactions.profileId, profileId),
        gte(transactions.date, range.from),
        lte(transactions.date, range.to),
      ),
    )
    .all()) {
    const entry = totals.get(r.id) ?? { n: 0, total: 0 };
    entry.n += 1;
    entry.total += amountInInr(r, rates);
    totals.set(r.id, entry);
  }
  const used = new Set(
    [
      ...db
        .selectDistinct({ id: transactions.categoryId })
        .from(transactions)
        .where(eq(transactions.profileId, profileId))
        .all(),
      ...db
        .selectDistinct({ id: budgets.categoryId })
        .from(budgets)
        .where(eq(budgets.profileId, profileId))
        .all(),
    ].map((r) => r.id),
  );
  const rows = listCategories(profileId).map((c) => ({
    ...c,
    count: totals.get(c.id)?.n ?? 0,
    total: totals.get(c.id)?.total ?? 0,
    used: used.has(c.id),
  }));
  return { rows, yearLabel: financialYearLabel(year, startMonth) };
}

/* ---------- transactions ---------- */

export const TYPE_FILTERS = ['income', 'expense', 'transfer'] as const;
export const TXN_SORTS = ['date', 'desc', 'category', 'account', 'amount'] as const;
export type TxnSort = (typeof TXN_SORTS)[number];

export type TxnFilters = {
  from: IsoDate;
  to: IsoDate;
  type: (typeof TYPE_FILTERS)[number] | null;
  categoryId: number | null;
  accountId: number | null;
  q: string;
  sort: TxnSort;
  dir: 'asc' | 'desc';
  limit: number;
};

export const PAGE_SIZE = 100;

export type Params = Record<string, string | string[] | undefined>;

/** Read single values and ids from search params; missing or malformed gives '' or null. */
export function paramReader(params: Params) {
  const one = (key: string) => {
    const v = params[key];
    return (Array.isArray(v) ? v[0] : v)?.trim() ?? '';
  };
  const id = (key: string) => {
    const n = Number(one(key));
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  const limit = () => {
    const n = Number(one('limit'));
    return Number.isInteger(n) && n > 0 ? Math.min(n, 100_000) : PAGE_SIZE;
  };
  return { one, id, limit };
}

/** Read the filter bar's state from the URL. Anything malformed falls back to its default. */
export function parseTxnFilters(params: Params): TxnFilters {
  const { one, id, limit } = paramReader(params);
  const month = currentMonth();
  const from = isValidDate(one('from')) ? one('from') : startOfMonth(month);
  const to = isValidDate(one('to')) ? one('to') : endOfMonth(month);
  const type = one('type');
  return {
    from: from <= to ? from : to,
    to: from <= to ? to : from,
    type: (TYPE_FILTERS as readonly string[]).includes(type) ? (type as TxnFilters['type']) : null,
    categoryId: id('cat'),
    accountId: id('acct'),
    q: one('q').slice(0, 100),
    sort: (TXN_SORTS as readonly string[]).includes(one('sort'))
      ? (one('sort') as TxnSort)
      : 'date',
    dir: one('dir') === 'asc' ? 'asc' : 'desc',
    limit: limit(),
  };
}

/** The filters as URL params, leaving out anything at its default. */
export function txnFilterParams(f: TxnFilters): URLSearchParams {
  const month = currentMonth();
  const p = new URLSearchParams();
  if (f.from !== startOfMonth(month) || f.to !== endOfMonth(month)) {
    p.set('from', f.from);
    p.set('to', f.to);
  }
  if (f.type) p.set('type', f.type);
  if (f.categoryId) p.set('cat', String(f.categoryId));
  if (f.accountId) p.set('acct', String(f.accountId));
  if (f.q) p.set('q', f.q);
  if (f.sort !== 'date') p.set('sort', f.sort);
  if (f.dir !== 'desc') p.set('dir', f.dir);
  if (f.limit !== PAGE_SIZE) p.set('limit', String(f.limit));
  return p;
}

/** The month a range covers exactly, or null. Drives the "September 2026 (n)" title. */
export function wholeMonth(from: IsoDate, to: IsoDate): IsoMonth | null {
  const m = monthOf(from);
  return from === startOfMonth(m) && to === endOfMonth(m) ? m : null;
}

const toAccount = alias(accounts, 'to_account');

function whereFor(profileId: number, f: TxnFilters): SQL | undefined {
  const pattern = `%${f.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  return and(
    eq(transactions.profileId, profileId),
    gte(transactions.date, f.from),
    lte(transactions.date, f.to),
    f.type ? eq(transactions.type, f.type) : undefined,
    f.categoryId ? eq(transactions.categoryId, f.categoryId) : undefined,
    f.accountId
      ? or(eq(transactions.accountId, f.accountId), eq(transactions.toAccountId, f.accountId))
      : undefined,
    f.q
      ? or(
          sql`${transactions.description} LIKE ${pattern} ESCAPE '\\'`,
          sql`${transactions.note} LIKE ${pattern} ESCAPE '\\'`,
        )
      : undefined,
  );
}

export type TxnRow = {
  id: number;
  date: IsoDate;
  type: 'income' | 'expense' | 'transfer';
  amount: Paise;
  description: string;
  note: string | null;
  categoryId: number | null;
  categoryName: string | null;
  categoryColor: string | null;
  accountId: number | null;
  accountName: string | null;
  accountCurrency: (typeof accounts.$inferSelect)['currency'] | null;
  toAccountId: number | null;
  toAccountName: string | null;
  toAccountCurrency: (typeof accounts.$inferSelect)['currency'] | null;
  /** Cross-currency transfer: destination minor units, in the destination account's currency. */
  toAmount: Paise | null;
  fxRate: string | null;
  /** Set on rows created by an investment transaction. */
  investmentTxnId: number | null;
};

export function listTransactions(
  profileId: number,
  f: TxnFilters,
  options: { all?: boolean } = {},
): { rows: TxnRow[]; count: number; income: Paise; spending: Paise } {
  const where = whereFor(profileId, f);
  const rates = allFxRates();
  const totals = { count: 0, income: 0, spending: 0 };
  for (const r of db
    .select({
      type: transactions.type,
      amount: transactions.amount,
      date: transactions.date,
      fxRate: transactions.fxRate,
      currency: accounts.currency,
    })
    .from(transactions)
    .leftJoin(accounts, eq(transactions.accountId, accounts.id))
    .where(where)
    .all()) {
    totals.count += 1;
    if (r.type === 'income') totals.income += amountInInr(r, rates);
    else if (r.type === 'expense') totals.spending += amountInInr(r, rates);
  }

  const order = f.dir === 'asc' ? asc : desc;
  const sortColumn = {
    date: transactions.date,
    desc: transactions.description,
    category: sql`coalesce(${categories.name}, 'Transfer')`,
    account: sql`coalesce(${accounts.name}, ${toAccount.name}, 'Investments')`,
    amount: transactions.amount,
  }[f.sort];
  const query = db
    .select({
      id: transactions.id,
      date: transactions.date,
      type: transactions.type,
      amount: transactions.amount,
      description: transactions.description,
      note: transactions.note,
      categoryId: transactions.categoryId,
      categoryName: categories.name,
      categoryColor: categories.color,
      accountId: transactions.accountId,
      accountName: accounts.name,
      accountCurrency: accounts.currency,
      toAccountId: transactions.toAccountId,
      toAccountName: toAccount.name,
      toAccountCurrency: toAccount.currency,
      toAmount: transactions.toAmount,
      fxRate: transactions.fxRate,
      investmentTxnId: transactions.investmentTxnId,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .leftJoin(accounts, eq(transactions.accountId, accounts.id))
    .leftJoin(toAccount, eq(transactions.toAccountId, toAccount.id))
    .where(where)
    .orderBy(order(sortColumn), order(transactions.id));

  const rows = options.all ? query.all() : query.limit(f.limit).all();
  return { rows, ...totals };
}

/* ---------- the Money strip ---------- */

export type MoneyStrip = {
  month: IsoMonth;
  income: Paise;
  incomeCount: number;
  spending: Paise;
  budget: Paise;
  saved: Paise;
  savingsRate: number | null;
  bankAndCash: Paise;
  accountCount: number;
};

/** The day a month's balances and values are shown at: its last day, or today while it runs. */
export function asOfDate(month: IsoMonth): IsoDate {
  const end = endOfMonth(month);
  const now = today();
  return end < now ? end : now;
}

export function moneyStrip(profileId: number, month: IsoMonth = currentMonth()): MoneyStrip {
  const rates = allFxRates();
  const summary = summarise(
    db
      .select({
        type: transactions.type,
        amount: transactions.amount,
        date: transactions.date,
        fxRate: transactions.fxRate,
        currency: accounts.currency,
      })
      .from(transactions)
      .leftJoin(accounts, eq(transactions.accountId, accounts.id))
      .where(
        and(
          eq(transactions.profileId, profileId),
          gte(transactions.date, startOfMonth(month)),
          lte(transactions.date, endOfMonth(month)),
        ),
      )
      .all()
      .map((r) => ({ type: r.type, amount: amountInInr(r, rates) })),
  );
  const { budget } = monthBudgets(profileId, month);
  const date = asOfDate(month);
  const active = listAccounts(profileId, date).filter((a) => !a.archived && a.openingDate <= date);
  return {
    month,
    ...summary,
    budget,
    bankAndCash: active.reduce((total, a) => total + a.balanceInr, 0),
    accountCount: active.length,
  };
}

/* ---------- Dashboard ---------- */

export type MonthTotals = { month: IsoMonth; income: Paise; spending: Paise };

/** Income and spending for each month from `from` to `to`, zero months included. Transfers are left out. */
export function monthlyTotals(profileId: number, from: IsoMonth, to: IsoMonth): MonthTotals[] {
  const rates = allFxRates();
  const found = new Map<string, { income: number; spending: number }>();
  for (const r of db
    .select({
      date: transactions.date,
      type: transactions.type,
      amount: transactions.amount,
      fxRate: transactions.fxRate,
      currency: accounts.currency,
    })
    .from(transactions)
    .leftJoin(accounts, eq(transactions.accountId, accounts.id))
    .where(
      and(
        eq(transactions.profileId, profileId),
        gte(transactions.date, startOfMonth(from)),
        lte(transactions.date, endOfMonth(to)),
      ),
    )
    .all()) {
    const m = r.date.slice(0, 7);
    const entry = found.get(m) ?? { income: 0, spending: 0 };
    if (r.type === 'income') entry.income += amountInInr(r, rates);
    else if (r.type === 'expense') entry.spending += amountInInr(r, rates);
    found.set(m, entry);
  }
  return monthEndsBetween(from, to).map((end) => {
    const m = monthOf(end);
    return { month: m, income: found.get(m)?.income ?? 0, spending: found.get(m)?.spending ?? 0 };
  });
}

/** Spending on each day of a month, index 0 for the 1st. Transfers are left out. */
export function dailySpending(profileId: number, month: IsoMonth): Paise[] {
  const days = Array<Paise>(daysInMonth(Number(month.slice(0, 4)), Number(month.slice(5, 7)))).fill(0);
  const rates = allFxRates();
  for (const r of db
    .select({
      date: transactions.date,
      amount: transactions.amount,
      fxRate: transactions.fxRate,
      currency: accounts.currency,
    })
    .from(transactions)
    .leftJoin(accounts, eq(transactions.accountId, accounts.id))
    .where(
      and(
        eq(transactions.profileId, profileId),
        eq(transactions.type, 'expense'),
        gte(transactions.date, startOfMonth(month)),
        lte(transactions.date, endOfMonth(month)),
      ),
    )
    .all()) {
    const idx = Number(r.date.slice(8, 10)) - 1;
    days[idx] = (days[idx] ?? 0) + amountInInr(r, rates);
  }
  return days;
}

export type SpendShare = { key: string; name: string; value: Paise; color: string | null };

/** A month's spending by category (with its colour) and by the account it was paid from. Largest first. */
export function spendingBreakdown(
  profileId: number,
  month: IsoMonth,
): {
  byCategory: SpendShare[];
  byAccount: SpendShare[];
} {
  const inMonth = and(
    eq(transactions.profileId, profileId),
    eq(transactions.type, 'expense'),
    gte(transactions.date, startOfMonth(month)),
    lte(transactions.date, endOfMonth(month)),
  );
  const rates = allFxRates();
  const rows = db
    .select({
      categoryId: categories.id,
      categoryName: categories.name,
      categoryColor: categories.color,
      accountId: accounts.id,
      accountName: accounts.name,
      amount: transactions.amount,
      date: transactions.date,
      fxRate: transactions.fxRate,
      currency: accounts.currency,
    })
    .from(transactions)
    .leftJoin(categories, eq(transactions.categoryId, categories.id))
    .leftJoin(accounts, eq(transactions.accountId, accounts.id))
    .where(inMonth)
    .all();
  const catMap = new Map<string, SpendShare>();
  const acctMap = new Map<string, SpendShare>();
  for (const r of rows) {
    const value = amountInInr(r, rates);
    const ck = `c${r.categoryId ?? 0}`;
    const c = catMap.get(ck) ?? { key: ck, name: r.categoryName ?? 'Uncategorised', value: 0, color: r.categoryColor };
    c.value += value;
    catMap.set(ck, c);
    const ak = `a${r.accountId ?? 0}`;
    const a = acctMap.get(ak) ?? { key: ak, name: r.accountName ?? 'No account', value: 0, color: null };
    a.value += value;
    acctMap.set(ak, a);
  }
  const byCategory = [...catMap.values()].sort((a, b) => b.value - a.value);
  const byAccount = [...acctMap.values()].sort((a, b) => b.value - a.value);  return { byCategory, byAccount };
}
