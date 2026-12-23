import { Decimal } from 'decimal.js';
import type { Asset } from '@/lib/db/schema';
import { addDays, dayOfWeek, isValidDate, makeDate, SHORT_MONTHS, type IsoDate } from './dates';
import { createFxLookup } from './fx';
import { byDateThenId, createHoldingState, stepHolding } from './holdings';
import { groupByAsset, type PortfolioData } from './portfolio';

/** Parses dates like `07-Apr-25` or `07-Apr-2025` from AMFI and bhavcopy files. */
function parseDmyDate(raw: string): IsoDate | null {
  const [, day = '', mon = '', yy = ''] =
    /^(\d{1,2})-([A-Za-z]{3})-(\d{2}|\d{4})$/.exec(raw.trim()) ?? [];
  const month = SHORT_MONTHS.findIndex((s) => s.toLowerCase() === mon.toLowerCase()) + 1;
  const year = yy.length === 2 ? 2000 + Number(yy) : Number(yy);
  const date = makeDate(year, month, Number(day));
  return month > 0 && isValidDate(date) ? date : null;
}

/** Reads AMFI NAVs and NSE/BSE bhavcopy into prices by ISIN (PLAN section 11, phase 8). */

export type FeedPrice = { date: IsoDate; price: string };
export type PriceMap = Map<string, FeedPrice>;

export const ISIN_RE = /^IN[A-Z0-9]{10}$/;

/** A positive price with up to 6 decimals, as a plain decimal string. */
function price(text: string | undefined): string | null {
  const s = (text ?? '').trim();
  if (!/^\d+(\.\d{1,6})?$/.test(s) || !/[1-9]/.test(s)) return null;
  return new Decimal(s).toFixed();
}

/**
 * AMFI's `;`-separated NAV lists: the latest one (NAVAll.txt) and the history report for a date.
 * Columns are found by header name because the two files order them differently; fund house
 * and category headings, blank lines and `N.A.` NAVs are skipped.
 */
export function parseAmfiNav(text: string): PriceMap {
  const out: PriceMap = new Map();
  let cols: { isins: number[]; nav: number; date: number } | null = null;
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split(';').map((c) => c.trim());
    if (cells.length < 5) continue;
    if (!cols) {
      const at = (re: RegExp) => cells.findIndex((c) => re.test(c));
      const isins = cells.flatMap((c, i) => (/^ISIN/i.test(c) ? [i] : []));
      const nav = at(/^Net Asset Value$/i);
      const date = at(/^Date$/i);
      if (isins.length && nav >= 0 && date >= 0) cols = { isins, nav, date };
      continue;
    }
    const p = price(cells[cols.nav]);
    const date = parseDmyDate(cells[cols.date] ?? '');
    if (!p || !date) continue;
    for (const i of cols.isins) {
      const isin = (cells[i] ?? '').toUpperCase();
      if (ISIN_RE.test(isin) && !out.has(isin)) out.set(isin, { date, price: p });
    }
  }
  return out;
}

/**
 * An index's daily closes from Yahoo Finance's chart answer
 * (`{ chart: { result: [{ meta: { gmtoffset }, timestamp, indicators: { quote: [{ close }] } }] } }`),
 * oldest first, rounded to 2 decimals. Each timestamp is shifted by the exchange's offset to
 * give its local trading date. Null when the answer can't be read.
 */
export function parseYahooChart(body: unknown, decimals = 2): FeedPrice[] | null {
  const result = (body as { chart?: { result?: unknown[] } } | null)?.chart?.result?.[0] as {
    meta?: { gmtoffset?: unknown };
    timestamp?: unknown;
    indicators?: { quote?: { close?: unknown }[] };
  } | undefined;
  const stamps = result?.timestamp;
  const closes = result?.indicators?.quote?.[0]?.close;
  if (!Array.isArray(stamps) || !Array.isArray(closes)) return null;
  const offset = typeof result?.meta?.gmtoffset === 'number' ? result.meta.gmtoffset : 0;
  const out = new Map<IsoDate, string>();
  stamps.forEach((stamp, i) => {
    const close = closes[i];
    if (typeof stamp !== 'number' || typeof close !== 'number' || !Number.isFinite(close) || close <= 0) return;
    const date = new Date((stamp + offset) * 1000).toISOString().slice(0, 10);
    const level = new Decimal(close).toDecimalPlaces(decimals);
    if (isValidDate(date) && level.gt(0)) out.set(date, level.toFixed());
  });
  return [...out].map(([date, p]) => ({ date, price: p })).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * A USD price converted to rupees at that day's USD/INR rate, to two decimals.
 * US holdings are stored in rupees like everything else, with the rate kept for display.
 */
export function toInrPrice(usdPrice: string, fxRate: string): string {
  return new Decimal(usdPrice).times(fxRate).toDecimalPlaces(2).toFixed();
}

/** The dollar price behind a stored rupee price, or null when the rate wasn't recorded. */
export function usdPrice(inrPrice: string, fxRate: string | null | undefined): string | null {
  if (!fxRate) return null;
  const rate = new Decimal(fxRate);
  if (rate.lte(0)) return null;
  return new Decimal(inrPrice).div(rate).toDecimalPlaces(2).toFixed(2);
}

/** The USD/INR rate for `date`, or the latest earlier one when that day had no rate (weekend). */
export function fxOnOrBefore(rates: ReadonlyMap<IsoDate, string>, date: IsoDate): string | null {
  return createFxLookup(rates, false)(date);
}

/**
 * Whether a benchmark's stored index levels miss the start of the investments or the last few
 * days, so its history should be fetched. An index with no data that far back keeps a gap.
 */
export function benchmarkNeedsHistory(dates: readonly IsoDate[], first: IsoDate, asOf: IsoDate): boolean {
  if (!dates.length) return true;
  let earliest = dates[0]!;
  let latest = dates[0]!;
  for (const date of dates) {
    if (date < earliest) earliest = date;
    if (date > latest) latest = date;
  }
  return earliest > addDays(first, 7) || latest < addDays(asOf, -4);
}

/**
 * NSE cash-market UDiFF and older CSV; BSE cash-market UDiFF and Equity-with-ISIN CSV.
 * An ISIN listed in several series keeps NSE's `EQ` or BSE's `A` close.
 */
export function parseBhavcopy(csv: string): PriceMap {
  const out: PriceMap = new Map();
  const eq = new Set<string>();
  const [head = '', ...lines] = csv.split(/\r?\n/);
  const names = csvCells(head).map((h) => h.trim().toUpperCase());
  const col = (...want: string[]) => names.findIndex((n) => want.includes(n));
  const isinAt = col('ISIN', 'ISIN_CODE');
  const closeAt = col('CLSPRIC', 'CLOSE');
  const dateAt = col('TRADDT', 'TIMESTAMP', 'TRADING_DATE');
  const seriesAt = col('SCTYSRS', 'SERIES', 'SC_GROUP');
  const sourceAt = col('SRC');
  if (isinAt < 0 || closeAt < 0 || dateAt < 0) return out;

  for (const line of lines) {
    const cells = csvCells(line).map((c) => c.trim());
    const isin = (cells[isinAt] ?? '').toUpperCase();
    const p = price(cells[closeAt]);
    const raw = cells[dateAt] ?? '';
    const date = isValidDate(raw) ? raw : parseDmyDate(raw);
    if (!ISIN_RE.test(isin) || !p || !date || eq.has(isin)) continue;
    const preferred = names.includes('SC_GROUP') || cells[sourceAt]?.toUpperCase() === 'BSE' ? 'A' : 'EQ';
    const isEq = cells[seriesAt]?.toUpperCase() === preferred;
    if (isEq) eq.add(isin);
    if (isEq || !out.has(isin)) out.set(isin, { date, price: p });
  }
  return out;
}

function csvCells(line: string): string[] {
  const cells: string[] = [];
  let value = '';
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const char = line[index];
    if (char === '"') {
      if (quoted && line[index + 1] === '"') { value += '"'; index++; }
      else quoted = !quoted;
    } else if (char === ',' && !quoted) {
      cells.push(value);
      value = '';
    } else value += char;
  }
  cells.push(value);
  return cells;
}

/** Automatic prices are checked at most once a calendar day. */
export function isDue(lastCheck: IsoDate | null, today: IsoDate): boolean {
  return lastCheck === null || lastCheck < today;
}

/** An investment whose price can come from a feed: funds from AMFI, Indian stocks from NSE, US from Yahoo. */
export type FeedAsset = {
  id: number;
  /** The ISIN, or the ticker for a US asset. */
  isin: string;
  feed: 'amfi' | 'nse' | 'us';
  navStartDate?: IsoDate;
  isSymbolOnly?: boolean;
};

/** Whether automatic market feeds (AMFI/NSE/BSE/Yahoo) can price this holding. */
export function hasPriceFeed(
  asset: Pick<Asset, 'type' | 'valuation' | 'symbol' | 'currency'>,
  includeNonIsinStocks = false,
): boolean {
  const sym = (asset.symbol ?? '').trim().toUpperCase();
  if (asset.valuation !== 'units' || !sym) return false;
  if (asset.currency === 'USD') return asset.type === 'stock' || asset.type === 'etf';
  if (asset.type === 'mutual_fund') return ISIN_RE.test(sym);
  if (asset.type === 'stock' || asset.type === 'etf') {
    return ISIN_RE.test(sym) || includeNonIsinStocks;
  }
  return false;
}

/** Unit-priced funds, stocks and ETFs. Non-ISIN Indian stocks/ETFs are included only when Upstox is enabled. */
export function feedAssets(assets: Asset[], includeNonIsinStocks = false): FeedAsset[] {
  return assets.flatMap((a): FeedAsset[] => {
    if (!hasPriceFeed(a, includeNonIsinStocks)) return [];
    const sym = (a.symbol ?? '').trim().toUpperCase();
    if (a.currency === 'USD') return [{ id: a.id, isin: sym, feed: 'us' }];
    if (a.type === 'mutual_fund') return [{
      id: a.id,
      isin: sym,
      feed: 'amfi',
      ...(a.navStartDate ? { navStartDate: a.navStartDate as IsoDate } : {}),
    }];
    return [{ id: a.id, isin: sym, feed: 'nse', ...(!ISIN_RE.test(sym) ? { isSymbolOnly: true } : {}) }];
  });
}

/** The feed prices for these investments, as rows for the prices table. */
export function pricesFor(
  linked: FeedAsset[],
  map: PriceMap,
): { assetId: number; date: IsoDate; price: string }[] {
  return linked.flatMap((a) => {
    const found = map.get(a.isin);
    return found ? [{ assetId: a.id, ...found }] : [];
  });
}

/** Maximum lookback for a latest-price request or a manually requested weekly target. */
export const LOOK_BACK_DAYS = 7;
/** Days a source may take to publish a file before its absence is treated as final. */
export const PUBLISH_GRACE_DAYS = 3;
export const NO_MARKET_FILE_DATES_SETTING = 'price_no_market_file_dates';
export const ABSENT_PRICES_SETTING = 'price_absent_dates';

export type PriceNeed = { date: IsoDate; linked: FeedAsset[]; cadence: 'daily' };
/**
 * Settled gaps the backfill skips: dates when neither exchange published a file (listed
 * investments only), and investment-dates whose published file didn't list the investment.
 */
export type PriceGaps = { noFileDates?: ReadonlySet<IsoDate>; absent?: ReadonlySet<string> };

export function absentPriceKey(assetId: number, date: IsoDate): string {
  return `${assetId}:${date}`;
}

/**
 * Missing daily trading-date prices from each holding's first eligible date up to the day
 * before `asOf`. The day itself belongs to the latest-price check, not history.
 */
export function pastPriceNeeds(
  data: PortfolioData,
  asOf: IsoDate,
  gaps: PriceGaps = {},
): PriceNeed[] {
  // US prices come from a per-ticker history request, not the per-date India loop.
  const linked = feedAssets(data.assets).filter((a) => a.feed !== 'us');
  if (!linked.length) return [];
  const ids = new Set(linked.map((a) => a.id));
  const txnsByAsset = groupByAsset(data.txns, (t) => ids.has(t.assetId));
  let first: IsoDate | null = null;
  for (const list of txnsByAsset.values()) {
    list.sort(byDateThenId);
    const earliest = list[0]?.date;
    if (earliest && (first === null || earliest < first)) first = earliest;
  }
  if (first === null) return [];

  const priceDates = new Map<number, Set<IsoDate>>();
  for (const p of data.prices) {
    if (!ids.has(p.assetId)) continue;
    let set = priceDates.get(p.assetId);
    if (!set) {
      set = new Set<IsoDate>();
      priceDates.set(p.assetId, set);
    }
    set.add(p.date);
  }

  const cursors = linked.map((asset) => ({
    asset,
    txns: txnsByAsset.get(asset.id) ?? [],
    ti: 0,
    state: createHoldingState(),
    dates: priceDates.get(asset.id),
  }));

  const needs: PriceNeed[] = [];
  for (let date = first; date < asOf; date = addDays(date, 1)) {
    const weekday = dayOfWeek(date);
    if (weekday === 0 || weekday === 6) continue;
    const exchangesClosed = gaps.noFileDates?.has(date) ?? false;
    const missing: FeedAsset[] = [];
    for (const c of cursors) {
      while (c.ti < c.txns.length && c.txns[c.ti]!.date <= date) {
        stepHolding(c.state, c.txns[c.ti++]!);
      }
      if (c.ti === 0 || c.state.held.lte(0)) continue;
      if (c.asset.navStartDate && date < c.asset.navStartDate) continue;
      if (exchangesClosed && c.asset.feed === 'nse') continue;
      if (gaps.absent?.has(absentPriceKey(c.asset.id, date))) continue;
      if (!c.dates?.has(date)) missing.push(c.asset);
    }
    if (missing.length) needs.push({ date, linked: missing, cadence: 'daily' });
  }
  return needs;
}

export function priceWorkKey(need: Pick<PriceNeed, 'date' | 'cadence'>, assetId: number): string {
  return `${need.date}:${need.cadence}:${assetId}`;
}

export function pendingPriceNeeds(
  data: PortfolioData,
  asOf: IsoDate,
  attempted: ReadonlySet<string>,
  gaps: PriceGaps = {},
): PriceNeed[] {
  return pastPriceNeeds(data, asOf, gaps).flatMap((need) => {
    const linked = need.linked.filter((asset) => !attempted.has(priceWorkKey(need, asset.id)));
    return linked.length ? [{ ...need, linked }] : [];
  });
}
