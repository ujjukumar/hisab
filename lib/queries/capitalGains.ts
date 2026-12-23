import 'server-only';
import { asc, eq } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { assets, investmentTransactions } from '@/lib/db/schema';
import {
  ASSET_TAX_CATEGORIES,
  computeCapitalGains,
  SLAB_RATE_OPTIONS,
  type BroughtForwardLosses,
  type CapitalGainAsset,
  type CapitalGainsReport,
  type CapitalGainTxn,
  type TaxCategory,
} from '@/lib/domain/capitalGains';
import {
  financialYearLabel,
  financialYearOf,
  financialYearRange,
  today,
  type IsoDate,
} from '@/lib/domain/dates';
import { parsePaise } from '@/lib/domain/money';
import { paramReader, type Params } from './money';
import { financialYearStartMonth } from './settings';

export type CapitalGainsFilters = {
  fy: number;
  platformKey: string | null;
  taxCategory: TaxCategory | null;
  includeProvisional: boolean;
  slabRatePct: number | null;
  bfStcl: string;
  bfLtcl: string;
  bfIntraday: string;
  bfFno: string;
};

export type CapitalGainsPageData = {
  filters: CapitalGainsFilters;
  fyOptions: { value: number; label: string }[];
  fyLabel: string;
  from: IsoDate;
  to: IsoDate;
  report: CapitalGainsReport;
};

const VALID_TAX_CATEGORIES: readonly string[] = [...ASSET_TAX_CATEGORIES, 'intraday'];

export async function getCapitalGainsData(
  profileId: number,
  params: Params,
): Promise<CapitalGainsPageData> {
  const startMonth = await financialYearStartMonth(profileId);
  const nowDate = today();
  const currentFy = financialYearOf(nowDate, startMonth);

  const profileAssets = db
    .select({
      id: assets.id,
      name: assets.name,
      type: assets.type,
      assetClass: assets.assetClass,
      symbol: assets.symbol,
      currency: assets.currency,
      accountRef: assets.accountRef,
      taxCategory: assets.taxCategory,
    })
    .from(assets)
    .where(eq(assets.profileId, profileId))
    .orderBy(asc(assets.name))
    .all() as CapitalGainAsset[];

  const profileTxns = db
    .select({
      id: investmentTransactions.id,
      assetId: investmentTransactions.assetId,
      date: investmentTransactions.date,
      action: investmentTransactions.action,
      units: investmentTransactions.units,
      price: investmentTransactions.price,
      sellPrice: investmentTransactions.sellPrice,
      amount: investmentTransactions.amount,
      fees: investmentTransactions.fees,
      splitFrom: investmentTransactions.splitFrom,
      splitTo: investmentTransactions.splitTo,
      platform: investmentTransactions.platform,
      source: investmentTransactions.source,
      externalId: investmentTransactions.externalId,
      syncStatus: investmentTransactions.syncStatus,
    })
    .from(investmentTransactions)
    .where(eq(investmentTransactions.profileId, profileId))
    .all() as CapitalGainTxn[];

  let earliestFy = currentFy;
  for (const t of profileTxns) {
    const fy = financialYearOf(t.date, startMonth);
    if (fy < earliestFy) earliestFy = fy;
  }
  const fyValues = Array.from({ length: currentFy - earliestFy + 1 }, (_, i) => currentFy - i);

  const { one } = paramReader(params);
  const parseBf = (key: string): { raw: string; paise: number | undefined } => {
    const raw = one(key).trim();
    if (!raw) return { raw: '', paise: undefined };
    const parsed = parsePaise(raw);
    return parsed.ok && parsed.value >= 0 ? { raw, paise: parsed.value } : { raw: '', paise: undefined };
  };
  const bfStcl = parseBf('bfStcl');
  const bfLtcl = parseBf('bfLtcl');
  const bfIntraday = parseBf('bfIntraday');
  const bfFno = parseBf('bfFno');
  const hasOverride =
    bfStcl.paise !== undefined ||
    bfLtcl.paise !== undefined ||
    bfIntraday.paise !== undefined ||
    bfFno.paise !== undefined;
  const broughtForward: Partial<BroughtForwardLosses> | null = hasOverride
    ? {
        ...(bfStcl.paise !== undefined ? { stcl: bfStcl.paise } : {}),
        ...(bfLtcl.paise !== undefined ? { ltcl: bfLtcl.paise } : {}),
        ...(bfIntraday.paise !== undefined ? { intradayLoss: bfIntraday.paise } : {}),
        ...(bfFno.paise !== undefined ? { fnoLoss: bfFno.paise } : {}),
      }
    : null;

  const askedFy = Number(one('fy'));
  const fy = Number.isInteger(askedFy) && fyValues.includes(askedFy) ? askedFy : currentFy;

  const platformKey = one('platform') || null;
  const rawCat = one('cat');
  const taxCategory = VALID_TAX_CATEGORIES.includes(rawCat) ? (rawCat as TaxCategory) : null;
  const includeProvisional = one('provisional') !== '0';
  const rawSlab = one('slab');
  const parsedSlab = rawSlab === '' ? null : Number(rawSlab);
  const slabRatePct =
    parsedSlab !== null &&
    Number.isFinite(parsedSlab) &&
    (SLAB_RATE_OPTIONS as readonly number[]).includes(parsedSlab)
      ? parsedSlab
      : null;

  const { from, to } = financialYearRange(fy, startMonth);
  const report = computeCapitalGains(profileAssets, profileTxns, {
    from,
    to,
    fyStartMonth: startMonth,
    platformKey,
    taxCategory,
    includeProvisional,
    slabRatePct,
    asOf: nowDate,
    broughtForward,
  });

  const fyLabel = `FY ${financialYearLabel(fy, startMonth)}`;
  return {
    filters: {
      fy,
      platformKey,
      taxCategory,
      includeProvisional,
      slabRatePct,
      bfStcl: bfStcl.raw,
      bfLtcl: bfLtcl.raw,
      bfIntraday: bfIntraday.raw,
      bfFno: bfFno.raw,
    },
    fyOptions: fyValues.map((value) => ({
      value,
      label: `FY ${financialYearLabel(value, startMonth)}`,
    })),
    fyLabel,
    from,
    to,
    report,
  };
}
