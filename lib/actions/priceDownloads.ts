import { applyFeedPrices } from '@/lib/actions/applyPrices';
import { db } from '@/lib/db/client';
import type { Asset, InvestmentTransaction } from '@/lib/db/schema';
import {
  LOOK_BACK_DAYS,
  PUBLISH_GRACE_DAYS,
  feedAssets,
  pricesFor,
  type FeedAsset,
  type PriceMap,
} from '@/lib/domain/priceFeeds';
import { addDays, today, type IsoDate } from '@/lib/domain/dates';
import {
  FeedError,
  FeedNotReadyError,
  FeedUnreachableError,
  bseLatest,
  listedPricesOn,
  nseLatest,
} from '@/lib/feeds';
import {
  UpstoxError,
  fetchUpstoxDailyHistory,
  fetchUpstoxLtp,
  isUpstoxConfigured,
  resolveInstrumentKeys,
} from '@/lib/feeds/upstox';

const DEBUG_FEEDS = process.env.NODE_ENV === 'development' || process.env.HISAAB_PRICE_DEBUG === '1';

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
  const rows = [...fundRows, ...listedRows];
  if (DEBUG_FEEDS) {
    const missingAssets = linked.filter((asset) => !rows.some((row) => row.assetId === asset.id));
    console.info('[price-feed] lookup summary', {
      targetDate: date,
      lookBackDays,
      matched: rows.map(({ assetId, date: priceDate }) => ({ assetId, date: priceDate })),
      missing: missingAssets.map(({ id, isin, feed }) => ({
        assetId: id,
        isin: maskIsin(isin),
        feed,
      })),
      sources: {
        amfi: { requested: amfi.length, matched: fundRows.length },
        nse: { requested: nse.length, matched: nseRows.length },
        bse: { requested: missingNse.length, matched: bseRows.length },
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
