import {
  addDays,
  addMonths,
  dayOfWeek,
  daysBetween,
  daysInMonth,
  endOfMonth,
  financialYearOf,
  financialYearRange,
  isValidDate,
  makeDate,
  monthEndsBetween,
  monthOf,
  parts,
  shortMonthLabel,
  SHORT_MONTHS,
  type IsoDate,
} from './dates';
import type { Flow, OpeningBalance } from './balances';
import { formatDate, formatDay } from './format';
import { createFxLookup, usdCentsToPaise } from './fx';
import type { Paise } from './money';
import {
  advanceCursor,
  buildPortfolio,
  createPortfolioCursors,
  type HoldingRow,
  type PortfolioData,
} from './portfolio';
import { annualReturn, type CashFlow } from './xirr';

export type PerformancePoint = { date: IsoDate; invested: Paise; worth: Paise };

/**
 * Invested vs worth at monthly, weekly, or available daily dates over the selected range.
 * Worth uses the latest price or statement on or before each date.
 */
export function seriesCadence(from: IsoDate | null, to: IsoDate): 'daily' | 'weekly' | 'monthly' {
  if (!from) return 'monthly';
  const days = daysBetween(from, to);
  return days <= 45 ? 'daily' : days <= 365 ? 'weekly' : 'monthly';
}

export function sampleHistoryDates(
  data: Pick<PortfolioData, 'txns' | 'prices' | 'valuations'>,
  first: IsoDate,
  to: IsoDate,
  from: IsoDate | null = null,
  includeTransactions = false,
): IsoDate[] {
  if (first > to) return [];
  const start = from && from > first ? from : first;
  const cadence = seriesCadence(from, to);
  const dates = new Set<IsoDate>([to]);
  if (from) dates.add(start);
  if (includeTransactions) {
    for (const txn of data.txns) {
      if (txn.date >= start && txn.date <= to) dates.add(txn.date);
    }
  }
  if (cadence === 'daily') {
    for (const row of [...data.txns, ...data.prices, ...data.valuations]) {
      if (row.date >= start && row.date <= to) dates.add(row.date);
    }
  } else if (cadence === 'weekly') {
    for (let date = addDays(start, (7 - dayOfWeek(start)) % 7); date < to; date = addDays(date, 7)) {
      dates.add(date);
    }
  } else {
    for (const date of monthEndsBetween(monthOf(start), monthOf(to))) {
      if (date >= start && date < to) dates.add(date);
    }
  }
  return [...dates].filter((date) => date <= to).sort();
}

export function performanceSeries(
  data: PortfolioData,
  to: IsoDate,
  from: IsoDate | null = null,
  includeTransactions = false,
): PerformancePoint[] {
  const first = data.txns.reduce<IsoDate | null>(
    (min, t) => (!min || t.date < min ? t.date : min),
    null,
  );
  if (!first || first > to) return [];
  const cursors = createPortfolioCursors(data);
  return sampleHistoryDates(data, first, to, from, includeTransactions).map((date) => {
    let invested = 0;
    let worth = 0;
    for (const c of cursors) {
      advanceCursor(c, date);
      invested += c.sold ? 0 : c.cost;
      worth += c.value;
    }
    return { date, invested, worth };
  });
}

export type NetWorthPoint = { date: IsoDate; accounts: Paise; investments: Paise; worth: Paise };

/** Net worth at historical account, transaction, and sampled valuation dates. */
export function netWorthSeries(
  data: PortfolioData,
  accounts: (OpeningBalance & { archived: boolean; currency?: 'INR' | 'USD' })[],
  flows: Flow[],
  to: IsoDate,
  from: IsoDate | null = null,
  fxRates: ReadonlyMap<IsoDate, string> = new Map(),
): NetWorthPoint[] {
  const active = accounts.filter((account) => !account.archived && account.openingDate <= to);
  let first: IsoDate | undefined;
  for (const a of active) if (!first || a.openingDate < first) first = a.openingDate;
  for (const t of data.txns) if (!first || t.date < first) first = t.date;
  if (!first || first > to) return [];
  const start = from && from > first ? from : first;
  const dates = new Set<IsoDate>([start, ...sampleHistoryDates(data, first, to, from)]);
  for (const account of active) {
    if (account.openingDate >= start) dates.add(account.openingDate);
  }
  if (seriesCadence(from, to) === 'daily') {
    for (const flow of flows) {
      if (flow.date >= start && flow.date <= to) dates.add(flow.date);
    }
  }
  const cursors = createPortfolioCursors(data);
  const fxLookup = createFxLookup(fxRates);
  const sortedFlows = [...flows]
    .filter((f) => f.date <= to)
    .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  const balances = new Map(active.map((a) => [a.id, a.openingBalance]));
  const byId = new Map(active.map((a) => [a.id, a]));
  let fi = 0;

  return [...dates].sort().map((date) => {
    while (fi < sortedFlows.length && sortedFlows[fi]!.date <= date) {
      const f = sortedFlows[fi++]!;
      if (f.accountId !== null) {
        const acct = byId.get(f.accountId);
        if (acct && f.date >= acct.openingDate) {
          balances.set(acct.id, balances.get(acct.id)! + (f.type === 'income' ? f.amount : -f.amount));
        }
      }
      if (f.type === 'transfer' && f.toAccountId !== null) {
        const dest = byId.get(f.toAccountId);
        if (dest && f.date >= dest.openingDate) {
          balances.set(dest.id, balances.get(dest.id)! + (f.toAmount ?? f.amount));
        }
      }
    }
    let accountValue = 0;
    for (const account of active) {
      if (account.openingDate > date) continue;
      const balance = balances.get(account.id)!;
      if (account.currency !== 'USD') accountValue += balance;
      else {
        const rate = fxLookup(date);
        accountValue += rate ? usdCentsToPaise(balance, rate) : balance;
      }
    }
    let investments = 0;
    for (const c of cursors) {
      advanceCursor(c, date);
      investments += c.value;
    }
    return { date, accounts: accountValue, investments, worth: accountValue + investments };
  });
}

export const PERIODS = ['1d', '1w', '1m', '3m', '6m', 'ytd', '1y', '3y', 'all'] as const;
export type Period = (typeof PERIODS)[number];

const MONTHS_BACK: Partial<Record<Period, number>> = {
  '1m': 1,
  '3m': 3,
  '6m': 6,
  '1y': 12,
  '3y': 36,
};

/**
 * The day a period is measured from: its value that day is the starting point and flows after
 * it count. The same day N months back, clamped to shorter months; for YTD the day before the
 * year starts (`yearStartMonth` 4 for the financial year, 1 for the calendar year).
 * Null for All time, which has no start date.
 */
export function periodStart(period: Period, asOf: IsoDate, yearStartMonth: number): IsoDate | null {
  if (period === '1d') return addDays(asOf, -1);
  if (period === '1w') return addDays(asOf, -7);
  if (period === 'ytd') {
    return addDays(
      financialYearRange(financialYearOf(asOf, yearStartMonth), yearStartMonth).from,
      -1,
    );
  }
  const back = MONTHS_BACK[period];
  if (!back) return null;
  const month = addMonths(monthOf(asOf), -back);
  const { year, month: m } = parts(`${month}-01`);
  return makeDate(year, m, Math.min(parts(asOf).day, daysInMonth(year, m)));
}

export type PeriodResult = {
  gain: Paise;
  /** Gain ÷ (starting value + money paid in during the period); null when nothing was in. */
  absolute: number | null;
  /** XIRR over the period; null under a year, where annualising misleads. */
  annual: number | null;
};

export type PeriodRow = PeriodResult & {
  /** The holding on the period's last day. */
  row: HoldingRow;
  from: IsoDate | null;
  start: Paise;
  paidIn: Paise;
  /** −start value, the period's flows, +end value. */
  flows: CashFlow[];
};

function result(
  start: Paise,
  paidIn: Paise,
  gain: Paise,
  flows: CashFlow[],
  to: IsoDate,
): PeriodResult {
  const ret = annualReturn(flows, to);
  return {
    gain,
    absolute: start + paidIn > 0 ? gain / (start + paidIn) : null,
    annual: ret?.kind === 'pa' ? ret.rate : null,
  };
}

/**
 * Each holding's gain over (from, to]: value at `to` + money out of it − value at `from` − money
 * put in. With no `from` this is the all-time return. Holdings with nothing at either end and no
 * activity in between are left out.
 */
function rowsFrom(
  data: PortfolioData,
  to: IsoDate,
  startDate: (row: HoldingRow) => IsoDate | null,
): PeriodRow[] {
  const startValues = new Map<IsoDate, Map<number, Paise>>();
  return buildPortfolio(data, to).flatMap((row) => {
    const from = startDate(row);
    if (from && !startValues.has(from)) {
      startValues.set(from, new Map(buildPortfolio(data, from).map((r) => [r.asset.id, r.value])));
    }
    const start = from ? (startValues.get(from)?.get(row.asset.id) ?? 0) : 0;
    const moved = row.holding.flows.filter((f) => !from || f.date > from);
    if (start === 0 && moved.length === 0 && row.value === 0) return [];
    const flows = [
      ...(start ? [{ date: from ?? to, amount: -start }] : []),
      ...moved,
      { date: to, amount: row.value },
    ];
    const paidIn = moved.reduce((sum, f) => sum + (f.amount < 0 ? -f.amount : 0), 0);
    const gain = flows.reduce((sum, f) => sum + f.amount, 0);
    return [{ row, from, start, paidIn, flows, ...result(start, paidIn, gain, flows, to) }];
  });
}

export function periodRows(data: PortfolioData, from: IsoDate | null, to: IsoDate): PeriodRow[] {
  return rowsFrom(data, to, () => from);
}

export function investmentPeriodRows(
  data: PortfolioData,
  period: Period,
  to: IsoDate,
  yearStartMonth: number,
): PeriodRow[] {
  if (period !== '1d') return periodRows(data, periodStart(period, to, yearStartMonth), to);
  const yesterday = addDays(to, -1);
  // Find each asset's second-latest distinct quote date <= to in a single O(P) pass.
  const prevDistinct = (rows: readonly { assetId: number; date: IsoDate }[]) => {
    const top = new Map<number, [IsoDate | null, IsoDate | null]>();
    for (const r of rows) {
      if (r.date > to) continue;
      const cur = top.get(r.assetId);
      if (!cur) top.set(r.assetId, [r.date, null]);
      else if (r.date > cur[0]!) {
        cur[1] = cur[0];
        cur[0] = r.date;
      } else if (r.date < cur[0]! && (!cur[1] || r.date > cur[1])) {
        cur[1] = r.date;
      }
    }
    return top;
  };
  const pricePrev = prevDistinct(data.prices);
  const valPrev = prevDistinct(data.valuations);
  return rowsFrom(data, to, (row) => {
    if (row.sold) return yesterday;
    const map =
      row.asset.valuation === 'units'
        ? pricePrev
        : row.asset.valuation === 'manual'
          ? valPrev
          : null;
    return map?.get(row.asset.id)?.[1] ?? yesterday;
  });
}

/** A group's or the whole portfolio's figures; XIRR combines every holding's flows. */
export function periodTotals(
  rows: PeriodRow[],
  to: IsoDate,
): PeriodResult & { value: Paise; invested: Paise } {
  let start = 0;
  let paidIn = 0;
  let value = 0;
  let invested = 0;
  let gain = 0;
  for (const r of rows) {
    start += r.start;
    paidIn += r.paidIn;
    value += r.row.value;
    invested += r.row.sold ? 0 : r.row.holding.cost;
    gain += r.gain;
  }
  return {
    ...result(
      start,
      paidIn,
      gain,
      rows.flatMap((r) => r.flows),
      to,
    ),
    value,
    invested,
  };
}

/**
 * Full dates label daily and weekly points; monthly series keep compact month labels.
 */
export function linePoints(
  points: PerformancePoint[],
  cadence: ReturnType<typeof seriesCadence> = 'monthly',
): { date: IsoDate; label: string; short: string; invested: Paise; worth: Paise }[] {
  const long = cadence === 'monthly' && points.length > 13;
  return points.map(({ date, invested, worth }) => {
    const { year, month } = parts(date);
    const monthEnd = date === endOfMonth(monthOf(date));
    return {
      date,
      label: cadence === 'monthly' && monthEnd ? shortMonthLabel(monthOf(date)) : formatDate(date),
      short: cadence !== 'monthly' ? formatDay(date) : long
        ? `${SHORT_MONTHS[month - 1]} ’${String(year).slice(2)}`
        : SHORT_MONTHS[month - 1]!,
      invested,
      worth,
    };
  });
}

export const PERIOD_LABELS: Record<Period, string> = {
  '1d': '1 day',
  '1w': '1 week',
  '1m': '1 month',
  '3m': '3 months',
  '6m': '6 months',
  ytd: 'Financial year to date',
  '1y': '1 year',
  '3y': '3 years',
  all: 'All time',
};

/** A named period or a start date of the owner's choosing; only the Performance tab offers Custom. */
export type PerformancePeriod = Period | 'custom';

/**
 * The Performance tab's period from its `?period=` and `?from=`. A custom start must be a real
 * day before `asOf`; when it isn't, Custom starts a month back so there is still a date to edit.
 */
export function choosePeriod(
  period: string,
  from: string,
  asOf: IsoDate,
): { period: PerformancePeriod; customFrom: IsoDate | null } {
  if (period === 'custom') {
    const valid = isValidDate(from) && from < asOf;
    return { period, customFrom: valid ? from : periodStart('1m', asOf, 1) };
  }
  return {
    period: (PERIODS as readonly string[]).includes(period) ? (period as Period) : '1d',
    customFrom: null,
  };
}
