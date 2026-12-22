import { eq } from 'drizzle-orm';
import { applyFeedPrices, applyFxRates } from '@/lib/actions/applyPrices';
import { db } from '@/lib/db/client';
import { accounts, transactions } from '@/lib/db/schema';
import type { Asset, InvestmentTransaction } from '@/lib/db/schema';
import {
  LOOK_BACK_DAYS,
  PUBLISH_GRACE_DAYS,
  feedAssets,
  fxOnOrBefore,
  pricesFor,
  toInrPrice,
  type FeedAsset,
  type PriceMap,
} from '@/lib/domain/priceFeeds';
import { addDays, today, type IsoDate } from '@/lib/domain/dates';
import { computeHolding } from '@/lib/domain/holdings';
import type { PortfolioData } from '@/lib/domain/portfolio';
import {
  FeedError,
  FeedNotReadyError,
  FeedUnreachableError,
  bseLatest,
  listedPricesOn,
  nseLatest,
  usDailyCloses,
  usdInrCloses,
} from '@/lib/feeds';
import {
  UpstoxError,
  fetchUpstoxDailyHistory,
  fetchUpstoxLtp,
  isUpstoxConfigured,
  resolveInstrumentKeys,
} from '@/lib/feeds/upstox';

const DEBUG_FEEDS = process.env.NODE_ENV === 'development' || process.env.HISAAB_PRICE_DEBUG === '1';

/** A price row ready to save. USD assets carry the day's USD/INR rate too. */
export type PriceRow = { assetId: number; date: IsoDate; price: string; fxRate?: string | null };

function maskIsin(isin: string): string {
  return `${isin.slice(0, 3)}***${isin.slice(-4)}`;
}

export type FetchResult = {
  updated: number;
  problems: string[];
  /** A source failed for this date. */
  unavailable: boolean;
  /** A source couldn't be reached at all, so later dates would fail too. */
  unreachable: boolean;
  /** Neither exchange published a file for this date (daily backfill only). */
  noMarketFile: boolean;
  /** Investments a settled, published file didn't list on this date (daily backfill only). */
  absent: number[];
};

export async function fetchAndSave(
  linked: FeedAsset[],
  date: IsoDate,
  funds: (isins: string[], earliestDates: ReadonlyMap<string, IsoDate>) => Promise<PriceMap>,
  lookBackDays = LOOK_BACK_DAYS,
  canSave: () => boolean = () => true,
  dailyBackfill = false,
): Promise<FetchResult> {
  const amfi = linked.filter((a) => a.feed === 'amfi');
  const nse = linked.filter((a) => a.feed === 'nse');
  const earliestDates = new Map(
    amfi.flatMap((asset) => asset.navStartDate ? [[asset.isin, asset.navStartDate] as const] : []),
  );
  const fundIsins = [...new Set(amfi.map((asset) => asset.isin))];
  // In a daily backfill, a file missing after the grace period is final; before it, try again later.
  const settled = dailyBackfill && date <= addDays(today(), -PUBLISH_GRACE_DAYS);
  const none: PriceMap = new Map();
  let noMarketFile = false;
  let marketFileFound = !dailyBackfill;
  const upstoxOn = isUpstoxConfigured();
  const upstoxMap: PriceMap = new Map();
  let upstoxError: string | null = null;
  if (!dailyBackfill && nse.length && upstoxOn) {
    try {
      const ltpMap = await fetchUpstoxLtp(nse.map((asset) => asset.isin));
      for (const [id, quote] of ltpMap) {
        upstoxMap.set(id, { date, price: quote.lastPrice });
      }
    } catch (error) {
      if (error instanceof UpstoxError) {
        upstoxError = error.message;
        if (DEBUG_FEEDS) console.warn('[price-feed] upstox ltp error', { error: error.message });
      } else {
        throw error;
      }
    }
  } else if (dailyBackfill && nse.length && upstoxOn) {
    try {
      const keys = await resolveInstrumentKeys(nse.map((asset) => asset.isin));
      for (const asset of nse) {
        const key = keys.get(asset.isin);
        if (!key) continue;
        const candles = await fetchUpstoxDailyHistory(key, date, date);
        const hit = candles.find((c) => c.date === date);
        if (hit) upstoxMap.set(asset.isin, { date: hit.date, price: hit.close });
      }
    } catch (error) {
      if (error instanceof UpstoxError) {
        upstoxError = error.message;
        if (DEBUG_FEEDS) console.warn('[price-feed] upstox history error', { error: error.message });
      } else {
        throw error;
      }
    }
  }
  const remainingNseIsins = upstoxOn
    ? []
    : nse.filter((asset) => !upstoxMap.has(asset.isin) && !asset.isSymbolOnly).map((asset) => asset.isin);
  const listedRequest = !nse.length || upstoxOn
    ? Promise.resolve(none)
    : dailyBackfill
      ? listedPricesOn(date, nse.filter((a) => !a.isSymbolOnly).map((asset) => asset.isin)).then((result) => {
          noMarketFile = !result.marketFileFound;
          marketFileFound = result.marketFileFound;
          return result.prices;
        })
      : remainingNseIsins.length
        ? nseLatest(date, lookBackDays, remainingNseIsins)
        : Promise.resolve(none);
  const got = await Promise.allSettled([
    fundIsins.length ? funds(fundIsins, earliestDates) : none,
    listedRequest,
  ]);
  const problems: string[] = [];
  let unavailable = false;
  let unreachable = false;
  const fail = (reason: unknown) => {
    if (!(reason instanceof FeedError)) throw reason;
    if (reason instanceof FeedNotReadyError && dailyBackfill && !settled) return;
    if (!problems.includes(reason.message)) problems.push(reason.message);
    unavailable = true;
    if (reason instanceof FeedUnreachableError) unreachable = true;
  };
  const absent: number[] = [];

  const fundResult = got[0]!;
  let fundRows: ReturnType<typeof pricesFor> = [];
  if (fundIsins.length && fundResult.status === 'rejected') {
    fail(fundResult.reason);
  } else if (fundIsins.length && fundResult.status === 'fulfilled') {
    const fundMap = dailyBackfill ? new Map([...fundResult.value].filter(([isin, found]) =>
      found.date === date && date >= (earliestDates.get(isin) ?? date))) : fundResult.value;
    fundRows = pricesFor(amfi, fundMap);
    const missing = amfi.length - fundRows.length;
    if (settled && fundResult.value.size) {
      absent.push(...amfi.filter((asset) => !fundRows.some((row) => row.assetId === asset.id))
        .map((asset) => asset.id));
    } else if (missing && !dailyBackfill) {
      problems.push(
        `AMFI had no price for ${missing === 1 ? '1 investment' : `${missing} investments`}. Check the ISIN in each one.`,
      );
    }
  }

  const nseResult = got[1]!;
  if (nseResult.status === 'rejected' && !(nseResult.reason instanceof FeedError))
    throw nseResult.reason;
  const nseMap = nseResult.status === 'fulfilled' ? nseResult.value : none;
  const missingNse = nse.filter(
    (asset) => !upstoxMap.has(asset.isin) && !nseMap.has(asset.isin) && !asset.isSymbolOnly,
  );
  let bseMap: PriceMap = none;
  if (missingNse.length && !dailyBackfill && !upstoxOn) {
    try {
      bseMap = await bseLatest(date, lookBackDays, missingNse.map((a) => a.isin));
    } catch (error) {
      fail(error);
    }
  }
  const upstoxRows = pricesFor(nse, upstoxMap);
  const nseRows = pricesFor(
    nse.filter((a) => !upstoxMap.has(a.isin)),
    nseMap,
  );
  const bseRows = pricesFor(missingNse, bseMap);
  const listedRows = [...upstoxRows, ...nseRows, ...bseRows];
  const matchedIds = new Set(listedRows.map((r) => r.assetId));
  const missingIndian = nse.filter((a) => !a.isSymbolOnly && !matchedIds.has(a.id)).length;
  if (missingIndian && upstoxError && !problems.includes(upstoxError)) problems.push(upstoxError);
  if (missingIndian && nseResult.status === 'rejected') {
    fail(nseResult.reason);
  } else if (dailyBackfill) {
    if (settled && missingIndian && marketFileFound) {
      absent.push(...nse.filter((asset) => !listedRows.some((row) => row.assetId === asset.id))
        .map((asset) => asset.id));
    }
  } else if (missingIndian && !unavailable) {
    if (upstoxRows.length === 0 && nseMap.size === 0 && bseMap.size === 0) {
      if (lookBackDays > 1)
        problems.push('NSE and BSE had no closing prices for this week. Run again later to retry.');
    } else {
      problems.push(
        `NSE and BSE had no price for ${missingIndian === 1 ? '1 investment' : `${missingIndian} investments`}. Check the ISIN in each one.`,
      );
    }
  }
  const us = linked.filter((a) => a.feed === 'us');
  const usRows: PriceRow[] = [];
  // US history is filled per ticker by backfillUsHistory, so only the latest check runs here.
  if (us.length && !dailyBackfill) {
    const result = await fetchUsPrices(us, addDays(date, -lookBackDays), date, true);
    usRows.push(...result.rows);
    for (const message of result.problems) {
      if (!problems.includes(message)) problems.push(message);
    }
    if (result.problems.length) unavailable = true;
    if (result.unreachable) unreachable = true;
    const gotUs = new Set(usRows.map((row) => row.assetId));
    const missingUs = us.filter((a) => !gotUs.has(a.id));
    if (missingUs.length && !result.problems.length) {
      problems.push(
        `Yahoo Finance had no price for ${missingUs.length === 1 ? '1 US investment' : `${missingUs.length} US investments`}. Check the ticker in each one.`,
      );
    }
  }
  const rows: PriceRow[] = [...fundRows, ...listedRows, ...usRows];
  if (DEBUG_FEEDS) {
    const missingAssets = linked.filter((asset) => !rows.some((row) => row.assetId === asset.id));
    console.info('[price-feed] lookup summary', {
      targetDate: date,
      lookBackDays,
      matched: rows.map(({ assetId, date: priceDate }) => ({ assetId, date: priceDate })),
      missing: missingAssets.map(({ id, isin, feed }) => ({
        assetId: id,
        isin: feed === 'us' ? isin : maskIsin(isin),
        feed,
      })),
      sources: {
        amfi: { requested: amfi.length, matched: fundRows.length },
        nse: { requested: nse.length, matched: nseRows.length },
        bse: { requested: missingNse.length, matched: bseRows.length },
        us: { requested: us.length, matched: usRows.length },
      },
      unavailable,
      noMarketFile,
      absent,
      problems,
    });
  }
  return {
    updated: canSave() && rows.length ? applyFeedPrices(db, rows) : 0,
    problems,
    unavailable,
    unreachable,
    noMarketFile,
    absent,
  };
}

/**
 * Rupee prices for USD-quoted stocks and ETFs: each ticker's daily close times that day's
 * USD/INR close. `latest` keeps only the last close up to `to`; otherwise every close is kept.
 */
async function fetchUsPrices(
  assets: FeedAsset[],
  from: IsoDate,
  to: IsoDate,
  latest: boolean,
): Promise<{ rows: PriceRow[]; problems: string[]; unreachable: boolean }> {
  const rows: PriceRow[] = [];
  const problems: string[] = [];
  let unreachable = false;
  if (!assets.length) return { rows, problems, unreachable };

  let fx: Map<IsoDate, string>;
  try {
    fx = await usdInrCloses(addDays(from, -7), to);
    applyFxRates(db, fx);
  } catch (error) {
    if (!(error instanceof FeedError)) throw error;
    return { rows, problems: [error.message], unreachable: error instanceof FeedUnreachableError };
  }

  for (const asset of assets) {
    try {
      const closes = await usDailyCloses(asset.isin, from, to);
      const picked = latest
        ? closes.filter((c) => c.date <= to).slice(-1)
        : closes.filter((c) => c.date >= from && c.date <= to);
      for (const close of picked) {
        const rate = fxOnOrBefore(fx, close.date);
        if (!rate) continue;
        rows.push({
          assetId: asset.id,
          date: close.date,
          price: toInrPrice(close.price, rate),
          fxRate: rate,
        });
      }
    } catch (error) {
      if (!(error instanceof FeedError)) throw error;
      if (!problems.includes(error.message)) problems.push(error.message);
      if (error instanceof FeedUnreachableError) unreachable = true;
    }
  }
  return { rows, problems, unreachable };
}

/**
 * Fill daily USD/INR rates from the earliest USD account activity, so USD account
 * balances can be valued historically. One Yahoo request covers the whole range.
 */
export async function backfillFxRates(
  asOf: IsoDate = today(),
): Promise<{ updated: number; problems: string[] }> {
  const usdAccounts = db
    .select({ id: accounts.id, openingDate: accounts.openingDate })
    .from(accounts)
    .where(eq(accounts.currency, 'USD'))
    .all();
  if (!usdAccounts.length) return { updated: 0, problems: [] };
  const ids = new Set(usdAccounts.map((a) => a.id));
  let from = usdAccounts.reduce(
    (m, a) => (a.openingDate < m ? a.openingDate : m),
    usdAccounts[0]!.openingDate,
  );
  for (const t of db
    .select({ date: transactions.date, accountId: transactions.accountId, toAccountId: transactions.toAccountId })
    .from(transactions)
    .all()) {
    if (
      (t.accountId !== null && ids.has(t.accountId)) ||
      (t.toAccountId !== null && ids.has(t.toAccountId))
    ) {
      if (t.date < from) from = t.date;
    }
  }
  if (from > asOf) return { updated: 0, problems: [] };
  try {
    const fx = await usdInrCloses(addDays(from, -7), asOf);
    return { updated: applyFxRates(db, fx), problems: [] };
  } catch (error) {
    if (error instanceof FeedError) return { updated: 0, problems: [error.message] };
    throw error;
  }
}

/**
 * Fill missing daily closes for held US stocks and ETFs, from each ticker's first buy date
 * to yesterday. One Yahoo request per ticker covers the whole range; sold-out tickers are
 * not requested.
 */
export async function backfillUsHistory(
  data: PortfolioData,
  asOf: IsoDate = today(),
): Promise<{ updated: number; problems: string[] }> {
  const usAssets = feedAssets(data.assets).filter((a) => a.feed === 'us');
  if (!usAssets.length) return { updated: 0, problems: [] };
  const yesterday = addDays(asOf, -1);
  const existing = new Set(data.prices.map((p) => `${p.assetId}:${p.date}`));
  const latestByAsset = new Map<number, IsoDate>();
  for (const p of data.prices) {
    const prev = latestByAsset.get(p.assetId);
    if (!prev || p.date > prev) latestByAsset.set(p.assetId, p.date);
  }

  const targets: { asset: FeedAsset; from: IsoDate }[] = [];
  for (const asset of usAssets) {
    const own = data.txns.filter((t) => t.assetId === asset.id && t.date <= asOf);
    if (!own.length || computeHolding(own).units.lte(0)) continue;
    const latest = latestByAsset.get(asset.id);
    if (latest && latest >= yesterday) continue;
    const first = own.reduce((m, t) => (t.date < m ? t.date : m), own[0]!.date);
    if (first <= yesterday) targets.push({ asset, from: first });
  }
  if (!targets.length) return { updated: 0, problems: [] };

  const firstFrom = targets.reduce((m, t) => (t.from < m ? t.from : m), targets[0]!.from);
  let fx: Map<IsoDate, string>;
  try {
    fx = await usdInrCloses(addDays(firstFrom, -7), yesterday);
    applyFxRates(db, fx);
  } catch (error) {
    if (error instanceof FeedError) return { updated: 0, problems: [error.message] };
    throw error;
  }

  const rows: PriceRow[] = [];
  const problems: string[] = [];
  for (const { asset, from } of targets) {
    try {
      const closes = await usDailyCloses(asset.isin, from, yesterday);
      for (const close of closes) {
        if (existing.has(`${asset.id}:${close.date}`)) continue;
        const rate = fxOnOrBefore(fx, close.date);
        if (!rate) continue;
        rows.push({
          assetId: asset.id,
          date: close.date,
          price: toInrPrice(close.price, rate),
          fxRate: rate,
        });
      }
    } catch (error) {
      if (!(error instanceof FeedError)) throw error;
      if (!problems.includes(error.message)) problems.push(error.message);
    }
  }
  return { updated: rows.length ? applyFeedPrices(db, rows) : 0, problems };
}

/**
 * Backfill missing daily closes for stocks/ETFs via Upstox V3 historical candles,
 * starting strictly from each symbol's first buy date (`MIN(buy.date)`).
 */
export async function backfillUpstoxHistory(
  assetRows: Asset[],
  txns: Pick<InvestmentTransaction, 'assetId' | 'action' | 'date'>[],
  existingPrices: { assetId: number; date: IsoDate }[],
  asOf: IsoDate = today(),
): Promise<{ updated: number; problems: string[] }> {
  if (!isUpstoxConfigured()) return { updated: 0, problems: [] };
  const yesterday = addDays(asOf, -1);
  const stockAssets = feedAssets(assetRows, true).filter((a) => a.feed === 'nse');
  if (!stockAssets.length) return { updated: 0, problems: [] };

  const firstBuyByAsset = new Map<number, IsoDate>();
  for (const t of txns) {
    if (t.action !== 'buy') continue;
    const prev = firstBuyByAsset.get(t.assetId);
    if (!prev || t.date < prev) firstBuyByAsset.set(t.assetId, t.date);
  }

  const latestPriceByAsset = new Map<number, IsoDate>();
  const existingSet = new Set<string>();
  for (const p of existingPrices) {
    existingSet.add(`${p.assetId}:${p.date}`);
    const prev = latestPriceByAsset.get(p.assetId);
    if (!prev || p.date > prev) latestPriceByAsset.set(p.assetId, p.date);
  }

  const targets: { asset: FeedAsset; fromDate: IsoDate }[] = [];
  for (const asset of stockAssets) {
    const firstBuy = firstBuyByAsset.get(asset.id);
    if (!firstBuy || firstBuy > yesterday) continue;
    const latestStored = latestPriceByAsset.get(asset.id);
    const nextAfterLatest = latestStored ? addDays(latestStored, 1) : firstBuy;
    const fromDate = firstBuy > nextAfterLatest ? firstBuy : nextAfterLatest;
    if (fromDate <= yesterday) targets.push({ asset, fromDate });
  }
  if (!targets.length) return { updated: 0, problems: [] };

  const keys = await resolveInstrumentKeys(targets.map((t) => t.asset.isin));
  const rowsToSave: { assetId: number; date: IsoDate; price: string }[] = [];
  const problems: string[] = [];

  for (const { asset, fromDate } of targets) {
    const key = keys.get(asset.isin);
    if (!key) continue;
    try {
      const candles = await fetchUpstoxDailyHistory(key, fromDate, yesterday);
      for (const c of candles) {
        if (!existingSet.has(`${asset.id}:${c.date}`)) {
          rowsToSave.push({ assetId: asset.id, date: c.date, price: c.close });
        }
      }
    } catch (error) {
      if (error instanceof UpstoxError) {
        if (!problems.includes(error.message)) problems.push(error.message);
      } else {
        throw error;
      }
    }
  }

  const updated = rowsToSave.length ? applyFeedPrices(db, rowsToSave) : 0;
  return { updated, problems };
}
