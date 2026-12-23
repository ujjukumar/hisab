import { Decimal } from 'decimal.js';
import type { IsoDate } from './dates';
import type { Paise } from './money';

/** USD cents and INR paise both have 100 minor units per major unit, so paise = cents × (INR/USD). */

export function usdCentsToPaise(cents: number, rate: string): Paise {
  return new Decimal(cents).times(rate).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
}

export function paiseToUsdCents(paise: number, rate: string): number {
  const r = new Decimal(rate);
  if (r.lte(0)) return 0;
  return new Decimal(paise).div(r).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
}

/** INR per USD implied by a cross-currency transfer, given which side is USD. */
export function impliedFxRate(
  sourceCurrency: 'INR' | 'USD',
  sourceAmount: number,
  destinationAmount: number,
): string | null {
  if (sourceAmount <= 0 || destinationAmount <= 0) return null;
  // INR paise / USD cents = INR per USD in both directions.
  const rate =
    sourceCurrency === 'INR'
      ? new Decimal(sourceAmount).div(destinationAmount)
      : new Decimal(destinationAmount).div(sourceAmount);
  return rate.toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed();
}

/**
 * Build an O(log R) lookup over daily USD/INR rates.
 * When `fallbackToEarliest` is true, dates before the first rate return the earliest rate.
 */
export function createFxLookup(
  rates: ReadonlyMap<IsoDate, string>,
  fallbackToEarliest = true,
): (date: IsoDate) => string | null {
  if (rates.size === 0) return () => null;
  let sorted = true;
  let prev: IsoDate | null = null;
  const entries: [IsoDate, string][] = [];
  for (const entry of rates) {
    if (prev !== null && entry[0] < prev) sorted = false;
    prev = entry[0];
    entries.push(entry);
  }
  if (!sorted) entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return (date: IsoDate) => {
    let lo = 0;
    let hi = entries.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (entries[mid]![0] <= date) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) return entries[lo - 1]![1];
    return fallbackToEarliest ? entries[0]![1] : null;
  };
}

/** Rate on `date` or the latest earlier; before the first rate, the earliest available. */
export function fxForDate(rates: ReadonlyMap<IsoDate, string>, date: IsoDate): string | null {
  let best: IsoDate | null = null;
  let earliest: IsoDate | null = null;
  for (const day of rates.keys()) {
    if (earliest === null || day < earliest) earliest = day;
    if (day <= date && (best === null || day > best)) best = day;
  }
  const pick = best ?? earliest;
  return pick === null ? null : (rates.get(pick) ?? null);
}

export type UsdPool = { usdCents: number; inrPaise: number };

export function poolRate(pool: UsdPool): string | null {
  if (pool.usdCents <= 0) return null;
  return new Decimal(pool.inrPaise).div(pool.usdCents).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed();
}

export function poolAddIn(pool: UsdPool, usdCents: number, inrPaise: number): void {
  pool.usdCents += usdCents;
  pool.inrPaise += inrPaise;
}

/** Remove USD at the current average cost; returns paise of cost removed. */
export function poolRemove(pool: UsdPool, usdCents: number, fallbackRate?: string | null): number {
  if (pool.usdCents <= 0) return fallbackRate ? usdCentsToPaise(usdCents, fallbackRate) : 0;
  const removed = new Decimal(pool.inrPaise)
    .times(Math.min(usdCents, pool.usdCents))
    .div(pool.usdCents)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();
  if (usdCents >= pool.usdCents) {
    pool.inrPaise = 0;
    pool.usdCents = 0;
  } else {
    pool.usdCents -= usdCents;
    pool.inrPaise -= removed;
  }
  return removed;
}

export type PoolFlow = {
  id: number;
  date: IsoDate;
  type: 'income' | 'expense' | 'transfer';
  amount: number;
  toAmount: number | null;
  fxRate: string | null;
  accountId: number | null;
  toAccountId: number | null;
};

export type PoolAccount = {
  id: number;
  currency: 'INR' | 'USD';
  openingBalance: number;
  openingDate: IsoDate;
};

/**
 * Replay one USD account's flows into its weighted-average cost pool.
 * `until` (exclusive, by date+id of `beforeId`) lets an edit price a trade at the pool
 * as it stood before that trade. Returns the pool; use poolRate for the average.
 */
export function usdPoolState(
  account: PoolAccount,
  accounts: readonly PoolAccount[],
  flows: readonly PoolFlow[],
  options: { beforeDate?: IsoDate; excludeId?: number; upToDate?: IsoDate } = {},
): UsdPool {
  const pool: UsdPool = { usdCents: 0, inrPaise: 0 };
  if (account.openingBalance > 0) {
    // No recorded cost for an opening USD balance; callers fall back to market FX.
    pool.usdCents = account.openingBalance;
    pool.inrPaise = 0;
  }
  if (account.openingBalance < 0) pool.usdCents = account.openingBalance;
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const ordered = [...flows]
    .filter((f) => f.id !== options.excludeId)
    .filter((f) => f.date >= account.openingDate)
    .filter((f) => !options.upToDate || f.date <= options.upToDate)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id));
  for (const f of ordered) {
    if (options.beforeDate && f.date >= options.beforeDate) break;
    const isSource = f.accountId === account.id;
    const isDest = f.type === 'transfer' && f.toAccountId === account.id;
    if (!isSource && !isDest) continue;
    if (isDest && !isSource) {
      const usdCents = f.toAmount ?? f.amount;
      const source = f.accountId === null ? null : byId.get(f.accountId);
      let rate = f.fxRate;
      if (!rate && source?.currency === 'INR') rate = impliedFxRate('INR', f.amount, usdCents);
      if (rate) poolAddIn(pool, usdCents, usdCentsToPaise(usdCents, rate));
      else if (pool.usdCents > 0) poolAddIn(pool, usdCents, Math.round((pool.inrPaise / pool.usdCents) * usdCents));
      else poolAddIn(pool, usdCents, 0);
      continue;
    }
    if (f.type === 'income') {
      const rate = f.fxRate ?? poolRate(pool);
      if (rate) poolAddIn(pool, f.amount, usdCentsToPaise(f.amount, rate));
      else poolAddIn(pool, f.amount, 0);
      continue;
    }
    // Expense, transfer out, or money paid for a buy/fee: leaves at average cost.
    poolRemove(pool, f.amount, f.fxRate);
  }
  return pool;
}

/** The running average cost rate for a USD account, or `fallback` when the pool is empty/unpriced. */
export function usdPoolRate(
  account: PoolAccount,
  accounts: readonly PoolAccount[],
  flows: readonly PoolFlow[],
  fallback?: string | null,
  options: Parameters<typeof usdPoolState>[3] = {},
): string | null {
  const pool = usdPoolState(account, accounts, flows, options);
  return poolRate(pool) ?? fallback ?? null;
}
