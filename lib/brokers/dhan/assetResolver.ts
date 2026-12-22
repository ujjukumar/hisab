import 'server-only';
import { and, eq } from 'drizzle-orm';
import type { Db } from '@/lib/db/connect';
import { assets, type Asset } from '@/lib/db/schema';
import type { IsoDate } from '@/lib/domain/dates';
import type { DhanTrade } from './client';
import { isUsExchangeSegment } from './usTrades';

const ETF_KEYWORDS = [
  'ETF',
  'BEES',
  'LIQUID',
  'GOLD',
  'SILVER',
  'NIFTY',
  'SENSEX',
  'MAFANG',
  'MON100',
  'JUNIOR',
  'MID150',
  'ITBEES',
];

const GOLD_SILVER_KEYWORDS = ['GOLD', 'SILVER'];

function isFnoSegment(segment: string): boolean {
  const seg = segment.toUpperCase();
  return seg.includes('FNO');
}

function inferEquityType(symbol: string, name: string): 'etf' | 'stock' {
  const haystack = `${symbol} ${name}`.toUpperCase();
  return ETF_KEYWORDS.some((kw) => haystack.includes(kw)) ? 'etf' : 'stock';
}

function inferEquityClass(type: 'etf' | 'stock', symbol: string, name: string): 'gold' | 'equity' {
  if (type === 'etf') {
    const haystack = `${symbol} ${name}`.toUpperCase();
    if (GOLD_SILVER_KEYWORDS.some((kw) => haystack.includes(kw))) return 'gold';
  }
  return 'equity';
}

export type ResolvedAssetResult = {
  assetId: number;
  assetName: string;
  created: boolean;
};

/**
 * Resolve or auto-create a Hisaab `assets` row scoped strictly to `profileId`
 * for a Dhan trade. Upgrades symbol-only equity assets to ISIN when EOD supplies it,
 * and pulls `navStartDate` earlier if an older historical buy is imported.
 */
export function resolveOrCreateAsset(
  tx: Db,
  profileId: number,
  trade: DhanTrade,
  tradeDate: IsoDate,
): ResolvedAssetResult {
  const existingRows = tx
    .select()
    .from(assets)
    .where(and(eq(assets.profileId, profileId)))
    .all() as Asset[];

  const isFno = isFnoSegment(trade.exchangeSegment);
  const isUs = isUsExchangeSegment(trade.exchangeSegment);
  const tradingSym = (trade.tradingSymbol ?? '').trim().toUpperCase();
  const customSym = (trade.customSymbol ?? '').trim().toUpperCase();
  const displayName = (trade.displayName || trade.customSymbol || trade.tradingSymbol || trade.securityId).trim();
  const isin = (trade.isin ?? '').trim().toUpperCase();

  if (isFno) {
    const fnoKey = customSym || tradingSym || trade.securityId;
    const matched = existingRows.find(
      (a) => a.type === 'fno' && (a.symbol ?? '').trim().toUpperCase() === fnoKey,
    );
    if (matched) {
      return { assetId: matched.id, assetName: matched.name, created: false };
    }
    const inserted = tx
      .insert(assets)
      .values({
        profileId,
        name: displayName,
        type: 'fno',
        assetClass: 'other',
        valuation: 'units',
        symbol: fnoKey,
        navStartDate: null,
      })
      .returning({ id: assets.id, name: assets.name })
      .get();
    return { assetId: inserted.id, assetName: inserted.name, created: true };
  }

  if (isUs) {
    const ticker = customSym || tradingSym;
    const matched = existingRows.find(
      (a) =>
        a.currency === 'USD' &&
        (a.type === 'stock' || a.type === 'etf') &&
        ticker !== '' &&
        (a.symbol ?? '').trim().toUpperCase() === ticker,
    );
    if (matched) {
      return { assetId: matched.id, assetName: matched.name, created: false };
    }
    const inferredType = inferEquityType(ticker, displayName);
    const inferredClass = inferEquityClass(inferredType, ticker, displayName);
    const inserted = tx
      .insert(assets)
      .values({
        profileId,
        name: displayName,
        type: inferredType,
        assetClass: inferredClass,
        valuation: 'units',
        symbol: ticker || trade.securityId,
        currency: 'USD',
        navStartDate: null,
      })
      .returning({ id: assets.id, name: assets.name })
      .get();
    return { assetId: inserted.id, assetName: inserted.name, created: true };
  }

  // Equity / ETF: match by ISIN first, then case-insensitive tradingSymbol (or unnamed-symbol asset by name)
  const byIsin = isin
    ? existingRows.find(
        (a) => a.currency !== 'USD' && (a.symbol ?? '').trim().toUpperCase() === isin,
      )
    : undefined;
  if (byIsin) {
    if (!byIsin.navStartDate || tradeDate < byIsin.navStartDate) {
      tx.update(assets)
        .set({ navStartDate: tradeDate, updatedAt: new Date().toISOString() })
        .where(eq(assets.id, byIsin.id))
        .run();
    }
    return { assetId: byIsin.id, assetName: byIsin.name, created: false };
  }

  const bySym = tradingSym
    ? existingRows.find(
        (a) =>
          a.currency !== 'USD' &&
          ((a.symbol ?? '').trim().toUpperCase() === tradingSym ||
            (!(a.symbol ?? '').trim() && a.name.trim().toUpperCase() === tradingSym)),
      )
    : undefined;
  if (bySym) {
    const updates: Partial<typeof assets.$inferInsert> = {};
    if (isin && !existingRows.some((a) => (a.symbol ?? '').trim().toUpperCase() === isin)) {
      updates.symbol = isin;
    }
    if (!bySym.navStartDate || tradeDate < bySym.navStartDate) {
      updates.navStartDate = tradeDate;
    }
    if (Object.keys(updates).length) {
      updates.updatedAt = new Date().toISOString();
      tx.update(assets).set(updates).where(eq(assets.id, bySym.id)).run();
    }
    return { assetId: bySym.id, assetName: bySym.name, created: false };
  }

  const canonicalSym = isin || tradingSym || trade.securityId;
  const inferredType = inferEquityType(tradingSym || canonicalSym, displayName);
  const inferredClass = inferEquityClass(inferredType, tradingSym || canonicalSym, displayName);
  const inserted = tx
    .insert(assets)
    .values({
      profileId,
      name: displayName,
      type: inferredType,
      assetClass: inferredClass,
      valuation: 'units',
      symbol: canonicalSym,
      navStartDate: tradeDate,
    })
    .returning({ id: assets.id, name: assets.name })
    .get();
  return { assetId: inserted.id, assetName: inserted.name, created: true };
}
