import { Decimal } from 'decimal.js';
import type { Asset, AssetType, InvestmentAction } from '@/lib/db/schema';
import { maskRef } from './assets';
import { addMonthsToDate, daysBetween, type IsoDate } from './dates';
import { byDateThenId, unitsAmount } from './holdings';
import type { Paise } from './money';

/* ---------- tax categories ---------- */

export const ASSET_TAX_CATEGORIES = [
  'equity_listed',
  'debt_mf',
  'gold_etf',
  'gold_physical',
  'foreign_equity',
  'fno',
  'exempt_or_na',
] as const;

export type AssetTaxCategory = (typeof ASSET_TAX_CATEGORIES)[number];
export type TaxCategory = AssetTaxCategory | 'intraday';

export const TAX_CATEGORY_LABELS: Record<TaxCategory, string> = {
  equity_listed: 'Listed equity',
  debt_mf: 'Debt mutual fund / bond',
  gold_etf: 'Gold ETF',
  gold_physical: 'Physical gold',
  foreign_equity: 'Foreign stock / ETF',
  intraday: 'Intraday (speculative)',
  fno: 'F&O (non-speculative)',
  exempt_or_na: 'Exempt / not capital gains',
};

export const BUDGET_2024_DATE: IsoDate = '2024-07-23';
export const SEC_50AA_DATE: IsoDate = '2023-04-01';
export const EXEMPTION_112A_OLD: Paise = 10_000_000; // ₹1,00,000
export const EXEMPTION_112A_NEW: Paise = 12_500_000; // ₹1,25,000
export const CESS_RATE_PCT = 4;

export const SLAB_RATE_OPTIONS = [0, 5, 10, 15, 20, 25, 30] as const;

export type TaxBucketKey =
  | 'equity_stcg_20'
  | 'equity_stcg_15'
  | 'slab_stcg'
  | 'equity_ltcg_12_5'
  | 'equity_ltcg_10'
  | 'other_ltcg_12_5'
  | 'intraday'
  | 'fno';

export const TAX_BUCKET_META: Record<
  TaxBucketKey,
  {
    label: string;
    shortLabel: string;
    kind: 'stcg' | 'ltcg' | 'intraday' | 'fno';
    fixedRatePct: number | null; // null = slab rate
    section: string;
    is112A: boolean;
  }
> = {
  equity_stcg_20: {
    label: 'Equity STCG (20%)',
    shortLabel: 'STCG',
    kind: 'stcg',
    fixedRatePct: 20,
    section: 'Sec 111A (from 23 Jul 2024)',
    is112A: false,
  },
  equity_stcg_15: {
    label: 'Equity STCG (15%)',
    shortLabel: 'STCG',
    kind: 'stcg',
    fixedRatePct: 15,
    section: 'Sec 111A (to 22 Jul 2024)',
    is112A: false,
  },
  slab_stcg: {
    label: 'STCG at slab rate',
    shortLabel: 'STCG',
    kind: 'stcg',
    fixedRatePct: null,
    section: 'Debt MF, gold & foreign equity',
    is112A: false,
  },
  equity_ltcg_12_5: {
    label: 'Equity LTCG (12.5%)',
    shortLabel: 'LTCG',
    kind: 'ltcg',
    fixedRatePct: 12.5,
    section: 'Sec 112A (from 23 Jul 2024)',
    is112A: true,
  },
  equity_ltcg_10: {
    label: 'Equity LTCG (10%)',
    shortLabel: 'LTCG',
    kind: 'ltcg',
    fixedRatePct: 10,
    section: 'Sec 112A (to 22 Jul 2024)',
    is112A: true,
  },
  other_ltcg_12_5: {
    label: 'Other LTCG (12.5%)',
    shortLabel: 'LTCG',
    kind: 'ltcg',
    fixedRatePct: 12.5,
    section: 'Sec 112 (no ₹1.25L exemption)',
    is112A: false,
  },
  intraday: {
    label: 'Intraday (speculative)',
    shortLabel: 'Intraday',
    kind: 'intraday',
    fixedRatePct: null,
    section: 'Business income (slab rate)',
    is112A: false,
  },
  fno: {
    label: 'F&O (non-speculative)',
    shortLabel: 'F&O',
    kind: 'fno',
    fixedRatePct: null,
    section: 'Business income (slab rate)',
    is112A: false,
  },
};

export type CapitalGainAsset = Pick<
  Asset,
  'id' | 'name' | 'type' | 'assetClass' | 'symbol' | 'currency' | 'accountRef'
> & {
  /** Optional owner override stored on assets.tax_category. */
  taxCategory?: AssetTaxCategory | null;
};

export type CapitalGainTxn = {
  id: number;
  assetId: number;
  date: IsoDate;
  action: InvestmentAction;
  units: string | null;
  price: string | null;
  sellPrice: string | null;
  amount: Paise | null;
  fees: Paise;
  splitFrom: number | null;
  splitTo: number | null;
  platform?: string | null;
  source?: string | null;
  externalId?: string | null;
  syncStatus?: 'provisional' | 'settled' | null;
};

export function inferAssetTaxCategory(
  asset: Pick<CapitalGainAsset, 'type' | 'assetClass' | 'currency'>,
): AssetTaxCategory {
  if (
    asset.type === 'ppf' ||
    asset.type === 'epf' ||
    asset.type === 'nps' ||
    asset.type === 'fixed_deposit'
  ) {
    return 'exempt_or_na';
  }
  if (asset.type === 'fno') return 'fno';
  if (asset.currency === 'USD' && (asset.type === 'stock' || asset.type === 'etf')) {
    return 'foreign_equity';
  }
  if (asset.type === 'gold') return 'gold_physical';
  if (asset.type === 'etf' && asset.assetClass === 'gold') return 'gold_etf';
  if (asset.type === 'mutual_fund' && asset.assetClass === 'debt') return 'debt_mf';
  if (asset.type === 'bond') return 'debt_mf';
  if (asset.type === 'stock' || asset.type === 'etf' || asset.type === 'mutual_fund') {
    return 'equity_listed';
  }
  return 'debt_mf';
}

export function effectiveAssetTaxCategory(asset: CapitalGainAsset): AssetTaxCategory {
  return asset.taxCategory ?? inferAssetTaxCategory(asset);
}

/** Whether an asset's inferred tax category is worth prompting the owner to double-check. */
export function needsTaxCategoryReview(asset: CapitalGainAsset): boolean {
  if (asset.taxCategory) return false;
  if (asset.type === 'other' || asset.type === 'bond') return true;
  if (asset.type === 'mutual_fund') {
    if (asset.assetClass === 'gold' || asset.assetClass === 'other') return true;
    return /hybrid|arbitrage|international|global|nasdaq|s&p|us\b|overseas|fof|gold|silver|balanced/i.test(
      asset.name,
    );
  }
  return false;
}

/* ---------- pool keys ---------- */

export function resolveSymbolKey(asset: Pick<CapitalGainAsset, 'id' | 'symbol'>): string {
  const sym = (asset.symbol ?? '').trim().toUpperCase();
  return sym || `asset:${asset.id}`;
}

export function resolvePlatformInfo(
  txn: Pick<CapitalGainTxn, 'platform' | 'source' | 'externalId'>,
  asset: Pick<CapitalGainAsset, 'id' | 'accountRef' | 'name'>,
): { key: string; label: string } {
  const explicit = (txn.platform ?? '').trim();
  if (explicit) {
    return {
      key: `p:${explicit.toLowerCase().replace(/\s+/g, ' ')}`,
      label: explicit,
    };
  }
  if (txn.source === 'dhan') {
    const clientId = txn.externalId?.split(':')[0]?.trim() ?? '';
    if (clientId) {
      return {
        key: `dhan:${clientId.toLowerCase()}`,
        label: `Dhan (${clientId})`,
      };
    }
    return { key: 'dhan', label: 'Dhan' };
  }
  const ref = (asset.accountRef ?? '').trim();
  if (ref) {
    return {
      key: `ref:${ref.toLowerCase().replace(/\s+/g, ' ')}`,
      label: maskRef(ref) || ref,
    };
  }
  return {
    key: `asset:${asset.id}`,
    label: 'Unassigned',
  };
}

/* ---------- disposal classification ---------- */

export function classifyDisposal(
  category: TaxCategory,
  acquiredDate: IsoDate,
  sellDate: IsoDate,
): { gainType: 'stcg' | 'ltcg' | 'intraday' | 'fno'; bucket: TaxBucketKey } {
  if (category === 'fno') return { gainType: 'fno', bucket: 'fno' };
  if (category === 'intraday') return { gainType: 'intraday', bucket: 'intraday' };

  const isPostBudget24 = sellDate >= BUDGET_2024_DATE;

  if (category === 'equity_listed') {
    const isLtcg = sellDate > addMonthsToDate(acquiredDate, 12);
    if (isLtcg) {
      return { gainType: 'ltcg', bucket: isPostBudget24 ? 'equity_ltcg_12_5' : 'equity_ltcg_10' };
    }
    return { gainType: 'stcg', bucket: isPostBudget24 ? 'equity_stcg_20' : 'equity_stcg_15' };
  }

  if (category === 'debt_mf') {
    if (acquiredDate >= SEC_50AA_DATE) {
      return { gainType: 'stcg', bucket: 'slab_stcg' };
    }
    const threshold = isPostBudget24 ? 24 : 36;
    const isLtcg = sellDate > addMonthsToDate(acquiredDate, threshold);
    return isLtcg
      ? { gainType: 'ltcg', bucket: 'other_ltcg_12_5' }
      : { gainType: 'stcg', bucket: 'slab_stcg' };
  }

  if (category === 'gold_etf') {
    const threshold = isPostBudget24 ? 12 : 36;
    const isLtcg = sellDate > addMonthsToDate(acquiredDate, threshold);
    return isLtcg
      ? { gainType: 'ltcg', bucket: 'other_ltcg_12_5' }
      : { gainType: 'stcg', bucket: 'slab_stcg' };
  }

  if (category === 'gold_physical') {
    const threshold = isPostBudget24 ? 24 : 36;
    const isLtcg = sellDate > addMonthsToDate(acquiredDate, threshold);
    return isLtcg
      ? { gainType: 'ltcg', bucket: 'other_ltcg_12_5' }
      : { gainType: 'stcg', bucket: 'slab_stcg' };
  }

  // foreign_equity
  const isLtcg = sellDate > addMonthsToDate(acquiredDate, 24);
  return isLtcg
    ? { gainType: 'ltcg', bucket: 'other_ltcg_12_5' }
    : { gainType: 'stcg', bucket: 'slab_stcg' };
}

/* ---------- FIFO + intraday engine ---------- */

export type MatchKind = 'fifo' | 'paired_intraday' | 'recorded_intraday';

export type RealizedGainRow = {
  key: string;
  assetId: number;
  assetName: string;
  assetType: AssetType;
  symbolKey: string;
  platformKey: string;
  platformLabel: string;
  taxCategory: TaxCategory;
  bucket: TaxBucketKey;
  gainType: 'stcg' | 'ltcg' | 'intraday' | 'fno';
  matchKind: MatchKind;
  buyDate: IsoDate;
  sellDate: IsoDate;
  holdingDays: number;
  units: string;
  /** Purchase value before fees, in paise. */
  buyValue: Paise;
  /** Sale value before fees, in paise. */
  sellValue: Paise;
  /** Combined buy + sell fees, in paise. */
  fees: Paise;
  /** Net gain/loss = sellValue - buyValue - fees. */
  gain: Paise;
  /** Business turnover contribution (|gross P&L|) for intraday/F&O; 0 for capital gains. */
  turnover: Paise;
  buyTxnId: number | null;
  sellTxnId: number;
  provisional: boolean;
  isInferredCategory: boolean;
};

export type OpenLot = {
  assetId: number;
  assetName: string;
  symbolKey: string;
  platformKey: string;
  platformLabel: string;
  acquiredDate: IsoDate;
  units: string;
  /** Purchase value before fees, in paise. */
  costValue: Paise;
  /** Buy fees, in paise. */
  fees: Paise;
  /** Total cost basis = costValue + fees. */
  totalCost: Paise;
  txnId: number;
};

export type UnmatchedSell = {
  key: string;
  assetId: number;
  assetName: string;
  symbolKey: string;
  platformKey: string;
  platformLabel: string;
  date: IsoDate;
  units: string;
  proceeds: Paise;
  fees: Paise;
  txnId: number;
};

export type BucketSummary = {
  bucket: TaxBucketKey;
  label: string;
  section: string;
  kind: 'stcg' | 'ltcg' | 'intraday' | 'fno';
  ratePct: number | null;
  grossGain: Paise;
  grossLoss: Paise;
  netBeforeSetOff: Paise;
  setOffApplied: Paise; // negative when losses reduced this bucket, positive when losses moved out
  exemptionApplied: Paise;
  taxable: Paise;
  estimatedTax: Paise;
  turnover: Paise;
  count: number;
};

export type AssetGainSummary = {
  assetId: number;
  assetName: string;
  symbolKey: string;
  platformLabel: string;
  taxCategory: AssetTaxCategory;
  stcg: Paise;
  ltcg: Paise;
  intraday: Paise;
  fno: Paise;
  fees: Paise;
  totalGain: Paise;
  trades: number;
};

export type CapitalGainsReport = {
  realized: RealizedGainRow[];
  openLots: OpenLot[];
  unmatchedSells: UnmatchedSell[];
  buckets: BucketSummary[];
  byAsset: AssetGainSummary[];
  platforms: { key: string; label: string }[];
  totals: {
    stcg: Paise;
    ltcg: Paise;
    intraday: Paise;
    intradayTurnover: Paise;
    fno: Paise;
    fnoTurnover: Paise;
    totalFees: Paise;
    exemptionLimit: Paise;
    exemptionUsed: Paise;
    exemptionRemaining: Paise;
    carryForwardStcl: Paise;
    carryForwardLtcl: Paise;
    carryForwardIntradayLoss: Paise;
    carryForwardFnoLoss: Paise;
    totalTaxBeforeCess: Paise;
    cess: Paise;
    totalEstimatedTax: Paise;
    provisionalCount: number;
  };
  reviewAssets: { assetId: number; assetName: string; taxCategory: AssetTaxCategory }[];
};

type MutableSlice = {
  txnId: number;
  assetId: number;
  assetName: string;
  assetType: AssetType;
  date: IsoDate;
  units: Decimal;
  amount: Paise;
  fees: Paise;
  provisional: boolean;
  taxCategory: AssetTaxCategory;
  isInferredCategory: boolean;
};

/**
 * Remove `takeQty` from `rem`, allocating amount and fees proportionally in integer paise.
 * Final slices receive the exact remainder so totals never drift by a paisa.
 */
function takeSlice(
  rem: { units: Decimal; amount: Paise; fees: Paise },
  takeQty: Decimal,
): { units: Decimal; amount: Paise; fees: Paise } {
  if (takeQty.gte(rem.units)) {
    const out = { units: rem.units, amount: rem.amount, fees: rem.fees };
    rem.units = new Decimal(0);
    rem.amount = 0;
    rem.fees = 0;
    return out;
  }
  const ratio = takeQty.div(rem.units);
  const amount = new Decimal(rem.amount).times(ratio).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
  const fees = new Decimal(rem.fees).times(ratio).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
  rem.units = rem.units.minus(takeQty);
  rem.amount -= amount;
  rem.fees -= fees;
  return { units: takeQty, amount, fees };
}

/**
 * Allocate a standalone fee across open FIFO lots proportionally (remainder to last lot).
 * Returns true if at least one open lot absorbed the fee.
 */
function allocateFeeToLots(openLots: MutableSlice[], feeAmount: Paise): boolean {
  if (!openLots.length || feeAmount <= 0) return false;
  const totalUnits = openLots.reduce((sum, lot) => sum.plus(lot.units), new Decimal(0));
  if (totalUnits.lte(0)) return false;
  let remaining = feeAmount;
  for (let i = 0; i < openLots.length; i++) {
    const lot = openLots[i]!;
    if (i === openLots.length - 1) {
      lot.fees += remaining;
      remaining = 0;
    } else {
      const share = new Decimal(feeAmount)
        .times(lot.units)
        .div(totalUnits)
        .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
        .toNumber();
      lot.fees += share;
      remaining -= share;
    }
  }
  return true;
}

export type CapitalGainsOptions = {
  from?: IsoDate;
  to?: IsoDate;
  platformKey?: string | null;
  taxCategory?: TaxCategory | null;
  includeProvisional?: boolean;
  slabRatePct?: number | null;
  asOf?: IsoDate;
};

/**
 * Compute realized capital gains (FIFO), same-day same-symbol same-platform intraday trades,
 * F&O P&L, intra-year loss set-off, Section 112A exemption, and open FIFO lots.
 *
 * Always replays transactions from inception through `to` (or all dates) so FIFO lots
 * entering the selected window have accurate cost bases and acquisition dates.
 */
export function computeCapitalGains(
  assets: readonly CapitalGainAsset[],
  txns: readonly CapitalGainTxn[],
  options: CapitalGainsOptions = {},
): CapitalGainsReport {
  const {
    from,
    to,
    platformKey: filterPlatform = null,
    taxCategory: filterCategory = null,
    includeProvisional = true,
    slabRatePct = null,
  } = options;

  const assetById = new Map<number, CapitalGainAsset>();
  for (const a of assets) assetById.set(a.id, a);

  const platformIndex = new Map<string, string>();
  type PoolEntry = {
    symbolKey: string;
    platformKey: string;
    platformLabel: string;
    items: { txn: CapitalGainTxn; asset: CapitalGainAsset }[];
  };
  const pools = new Map<string, PoolEntry>();

  for (const txn of txns) {
    const asset = assetById.get(txn.assetId);
    if (!asset) continue;
    if (to && txn.date > to) continue;
    if (!includeProvisional && txn.syncStatus === 'provisional') continue;

    const category = effectiveAssetTaxCategory(asset);
    if (category === 'exempt_or_na') continue;
    if (
      txn.action !== 'buy' &&
      txn.action !== 'sell' &&
      txn.action !== 'intraday' &&
      txn.action !== 'split' &&
      txn.action !== 'fee'
    ) {
      continue;
    }

    const symbolKey = resolveSymbolKey(asset);
    const platform = resolvePlatformInfo(txn, asset);
    platformIndex.set(platform.key, platform.label);
    const poolId = `${symbolKey}\u0000${platform.key}`;
    let pool = pools.get(poolId);
    if (!pool) {
      pool = { symbolKey, platformKey: platform.key, platformLabel: platform.label, items: [] };
      pools.set(poolId, pool);
    }
    pool.items.push({ txn, asset });
  }

  const allRealized: RealizedGainRow[] = [];
  const allOpenLots: OpenLot[] = [];
  const allUnmatched: UnmatchedSell[] = [];
  let rowSeq = 0;

  for (const pool of pools.values()) {
    const sorted = [...pool.items].sort((a, b) => byDateThenId(a.txn, b.txn));
    const openLots: MutableSlice[] = [];
    const byDate = new Map<IsoDate, { txn: CapitalGainTxn; asset: CapitalGainAsset }[]>();

    for (const entry of sorted) {
      const { txn, asset } = entry;
      if (txn.action === 'intraday') {
        const assetCat = effectiveAssetTaxCategory(asset);
        const taxCat: TaxCategory = assetCat === 'fno' ? 'fno' : 'intraday';
        const gross = txn.amount ?? 0;
        const fees = txn.fees ?? 0;
        const buyValue =
          txn.units && txn.price && new Decimal(txn.units).gt(0) && new Decimal(txn.price).gte(0)
            ? unitsAmount(txn.units, txn.price)
            : 0;
        const sellValue = buyValue + gross;
        const classified = classifyDisposal(taxCat, txn.date, txn.date);
        allRealized.push({
          key: `ri-${txn.id}-${rowSeq++}`,
          assetId: asset.id,
          assetName: asset.name,
          assetType: asset.type,
          symbolKey: pool.symbolKey,
          platformKey: pool.platformKey,
          platformLabel: pool.platformLabel,
          taxCategory: taxCat,
          bucket: classified.bucket,
          gainType: classified.gainType,
          matchKind: 'recorded_intraday',
          buyDate: txn.date,
          sellDate: txn.date,
          holdingDays: 0,
          units: txn.units ?? '0',
          buyValue,
          sellValue,
          fees,
          gain: gross - fees,
          turnover: Math.abs(gross),
          buyTxnId: txn.id,
          sellTxnId: txn.id,
          provisional: txn.syncStatus === 'provisional',
          isInferredCategory: needsTaxCategoryReview(asset),
        });
        continue;
      }

      const list = byDate.get(txn.date) ?? [];
      list.push(entry);
      byDate.set(txn.date, list);
    }

    const dates = [...byDate.keys()].sort();
    for (const date of dates) {
      const dayEntries = byDate.get(date)!;

      // 1. Apply splits at the start of the day, keeping each lot's cost and original acquiredDate.
      for (const { txn } of dayEntries) {
        if (txn.action === 'split' && txn.splitFrom && txn.splitTo && txn.splitFrom > 0 && txn.splitTo > 0) {
          const factor = new Decimal(txn.splitTo).div(txn.splitFrom);
          for (const lot of openLots) {
            lot.units = lot.units.times(factor);
          }
        }
      }

      // 2. Apply standalone fees proportionally across currently open lots (if any).
      for (const { txn } of dayEntries) {
        if (txn.action === 'fee' && (txn.amount ?? 0) > 0) {
          allocateFeeToLots(openLots, txn.amount!);
        }
      }

      // 3. Gather day buys and sells in id order for same-day intraday pairing.
      const dayBuys: MutableSlice[] = [];
      const daySells: MutableSlice[] = [];
      for (const { txn, asset } of dayEntries) {
        if (txn.action !== 'buy' && txn.action !== 'sell') continue;
        const u = new Decimal(txn.units ?? 0);
        if (u.lte(0)) continue;
        const slice: MutableSlice = {
          txnId: txn.id,
          assetId: asset.id,
          assetName: asset.name,
          assetType: asset.type,
          date: txn.date,
          units: u,
          amount: txn.amount ?? 0,
          fees: txn.fees ?? 0,
          provisional: txn.syncStatus === 'provisional',
          taxCategory: effectiveAssetTaxCategory(asset),
          isInferredCategory: needsTaxCategoryReview(asset),
        };
        if (txn.action === 'buy') dayBuys.push(slice);
        else daySells.push(slice);
      }

      // 4. Pair same-day buys and sells FIFO by id into intraday (speculative) or F&O.
      let bi = 0;
      let si = 0;
      while (bi < dayBuys.length && si < daySells.length) {
        const b = dayBuys[bi]!;
        const s = daySells[si]!;
        if (b.units.lte(0)) {
          bi++;
          continue;
        }
        if (s.units.lte(0)) {
          si++;
          continue;
        }
        const pairQty = Decimal.min(b.units, s.units);
        const buyPart = takeSlice(b, pairQty);
        const sellPart = takeSlice(s, pairQty);
        const fees = buyPart.fees + sellPart.fees;
        const gross = sellPart.amount - buyPart.amount;
        const taxCat: TaxCategory = s.taxCategory === 'fno' ? 'fno' : 'intraday';
        const classified = classifyDisposal(taxCat, date, date);

        allRealized.push({
          key: `pi-${b.txnId}-${s.txnId}-${rowSeq++}`,
          assetId: s.assetId,
          assetName: s.assetName,
          assetType: s.assetType,
          symbolKey: pool.symbolKey,
          platformKey: pool.platformKey,
          platformLabel: pool.platformLabel,
          taxCategory: taxCat,
          bucket: classified.bucket,
          gainType: classified.gainType,
          matchKind: 'paired_intraday',
          buyDate: date,
          sellDate: date,
          holdingDays: 0,
          units: pairQty.toFixed(),
          buyValue: buyPart.amount,
          sellValue: sellPart.amount,
          fees,
          gain: gross - fees,
          turnover: Math.abs(gross),
          buyTxnId: b.txnId,
          sellTxnId: s.txnId,
          provisional: b.provisional || s.provisional,
          isInferredCategory: s.isInferredCategory,
        });

        if (b.units.lte(0)) bi++;
        if (s.units.lte(0)) si++;
      }

      // 5. Match remaining day sells FIFO against prior-day open lots (acquiredDate < date).
      for (const s of daySells) {
        while (s.units.gt(0) && openLots.length > 0) {
          const lot = openLots[0]!;
          const matchQty = Decimal.min(lot.units, s.units);
          const buyPart = takeSlice(lot, matchQty);
          const sellPart = takeSlice(s, matchQty);
          if (lot.units.lte(0)) openLots.shift();

          const fees = buyPart.fees + sellPart.fees;
          const gross = sellPart.amount - buyPart.amount;
          const classified = classifyDisposal(s.taxCategory, lot.date, date);
          const isFno = classified.gainType === 'fno';

          allRealized.push({
            key: `fifo-${lot.txnId}-${s.txnId}-${rowSeq++}`,
            assetId: s.assetId,
            assetName: s.assetName,
            assetType: s.assetType,
            symbolKey: pool.symbolKey,
            platformKey: pool.platformKey,
            platformLabel: pool.platformLabel,
            taxCategory: s.taxCategory,
            bucket: classified.bucket,
            gainType: classified.gainType,
            matchKind: 'fifo',
            buyDate: lot.date,
            sellDate: date,
            holdingDays: Math.max(0, daysBetween(lot.date, date)),
            units: matchQty.toFixed(),
            buyValue: buyPart.amount,
            sellValue: sellPart.amount,
            fees,
            gain: gross - fees,
            turnover: isFno ? Math.abs(gross) : 0,
            buyTxnId: lot.txnId,
            sellTxnId: s.txnId,
            provisional: lot.provisional || s.provisional,
            isInferredCategory: s.isInferredCategory,
          });
        }

        if (s.units.gt(0)) {
          allUnmatched.push({
            key: `un-${s.txnId}-${rowSeq++}`,
            assetId: s.assetId,
            assetName: s.assetName,
            symbolKey: pool.symbolKey,
            platformKey: pool.platformKey,
            platformLabel: pool.platformLabel,
            date,
            units: s.units.toFixed(),
            proceeds: s.amount,
            fees: s.fees,
            txnId: s.txnId,
          });
        }
      }

      // 6. Push remaining day buys as new FIFO lots for future dates.
      for (const b of dayBuys) {
        if (b.units.gt(0)) openLots.push(b);
      }
    }

    for (const lot of openLots) {
      if (lot.units.lte(0)) continue;
      allOpenLots.push({
        assetId: lot.assetId,
        assetName: lot.assetName,
        symbolKey: pool.symbolKey,
        platformKey: pool.platformKey,
        platformLabel: pool.platformLabel,
        acquiredDate: lot.date,
        units: lot.units.toFixed(),
        costValue: lot.amount,
        fees: lot.fees,
        totalCost: lot.amount + lot.fees,
        txnId: lot.txnId,
      });
    }
  }

  // Filter realized rows & unmatched sells to the requested FY window and filters.
  const inWindow = (date: IsoDate) => (!from || date >= from) && (!to || date <= to);
  const realized = allRealized
    .filter((r) => inWindow(r.sellDate))
    .filter((r) => !filterPlatform || r.platformKey === filterPlatform)
    .filter((r) => !filterCategory || r.taxCategory === filterCategory)
    .sort((a, b) =>
      a.sellDate < b.sellDate
        ? 1
        : a.sellDate > b.sellDate
          ? -1
          : a.assetName.localeCompare(b.assetName) || a.buyDate.localeCompare(b.buyDate),
    );

  const unmatchedSells = allUnmatched
    .filter((u) => inWindow(u.date))
    .filter((u) => !filterPlatform || u.platformKey === filterPlatform);

  const openLots = allOpenLots
    .filter((l) => !filterPlatform || l.platformKey === filterPlatform)
    .sort((a, b) =>
      a.acquiredDate < b.acquiredDate
        ? -1
        : a.acquiredDate > b.acquiredDate
          ? 1
          : a.assetName.localeCompare(b.assetName),
    );

  // Aggregate by tax bucket.
  const bucketOrder: TaxBucketKey[] = [
    'equity_stcg_20',
    'equity_stcg_15',
    'slab_stcg',
    'equity_ltcg_12_5',
    'equity_ltcg_10',
    'other_ltcg_12_5',
    'intraday',
    'fno',
  ];
  const rawBuckets = new Map<
    TaxBucketKey,
    { grossGain: Paise; grossLoss: Paise; net: Paise; turnover: Paise; count: number }
  >();
  for (const key of bucketOrder) {
    rawBuckets.set(key, { grossGain: 0, grossLoss: 0, net: 0, turnover: 0, count: 0 });
  }
  for (const r of realized) {
    const b = rawBuckets.get(r.bucket)!;
    if (r.gain >= 0) b.grossGain += r.gain;
    else b.grossLoss += Math.abs(r.gain);
    b.net += r.gain;
    b.turnover += r.turnover;
    b.count++;
  }

  // Intra-year loss set-off.
  const working = new Map<TaxBucketKey, number>();
  const setOffDelta = new Map<TaxBucketKey, number>();
  for (const key of bucketOrder) {
    working.set(key, rawBuckets.get(key)!.net);
    setOffDelta.set(key, 0);
  }

  const effectiveRate = (key: TaxBucketKey): number => {
    const fixed = TAX_BUCKET_META[key].fixedRatePct;
    return fixed ?? slabRatePct ?? 0;
  };

  // Order STCG buckets by highest effective rate first so losses absorb the costliest tax first.
  const stcgKeys: TaxBucketKey[] = (['slab_stcg', 'equity_stcg_20', 'equity_stcg_15'] as TaxBucketKey[]).sort(
    (a, b) => effectiveRate(b) - effectiveRate(a),
  );
  // Order LTCG buckets: non-exempt Sec 112 first, then 12.5% 112A, then 10% 112A.
  const ltcgKeys: TaxBucketKey[] = ['other_ltcg_12_5', 'equity_ltcg_12_5', 'equity_ltcg_10'];

  // Collect STCL pool.
  let stclPool = 0;
  for (const key of stcgKeys) {
    const v = working.get(key)!;
    if (v < 0) {
      stclPool += -v;
      setOffDelta.set(key, setOffDelta.get(key)! - v); // move loss out
      working.set(key, 0);
    }
  }
  // Collect LTCL pool.
  let ltclPool = 0;
  for (const key of ltcgKeys) {
    const v = working.get(key)!;
    if (v < 0) {
      ltclPool += -v;
      setOffDelta.set(key, setOffDelta.get(key)! - v);
      working.set(key, 0);
    }
  }

  const absorb = (keys: TaxBucketKey[], pool: number): number => {
    let rem = pool;
    for (const key of keys) {
      if (rem <= 0) break;
      const gain = working.get(key)!;
      if (gain <= 0) continue;
      const used = Math.min(gain, rem);
      working.set(key, gain - used);
      setOffDelta.set(key, setOffDelta.get(key)! - used);
      rem -= used;
    }
    return rem;
  };

  // STCL sets off against STCG first, then LTCG.
  stclPool = absorb(stcgKeys, stclPool);
  stclPool = absorb(ltcgKeys, stclPool);
  // LTCL sets off only against LTCG.
  ltclPool = absorb(ltcgKeys, ltclPool);

  // Section 112A exemption (annual cap across equity LTCG buckets).
  const isPostBudgetFy = !to || to >= BUDGET_2024_DATE;
  const exemptionLimit = isPostBudgetFy ? EXEMPTION_112A_NEW : EXEMPTION_112A_OLD;
  let remExemption = exemptionLimit;
  const exemptionUsedByBucket = new Map<TaxBucketKey, Paise>();
  for (const key of ['equity_ltcg_12_5', 'equity_ltcg_10'] as const) {
    const gain = working.get(key)!;
    if (gain <= 0 || remExemption <= 0) {
      exemptionUsedByBucket.set(key, 0);
      continue;
    }
    const used = Math.min(gain, remExemption);
    working.set(key, gain - used);
    remExemption -= used;
    exemptionUsedByBucket.set(key, used);
  }
  const exemptionUsed = exemptionLimit - remExemption;

  const carryForwardIntradayLoss = Math.max(0, -working.get('intraday')!);
  const carryForwardFnoLoss = Math.max(0, -working.get('fno')!);

  let totalTaxBeforeCess = 0;
  const buckets: BucketSummary[] = bucketOrder.map((bucket) => {
    const meta = TAX_BUCKET_META[bucket];
    const raw = rawBuckets.get(bucket)!;
    const netAfterSetOffAndExemption = working.get(bucket)!;
    const taxable = Math.max(0, netAfterSetOffAndExemption);
    const ratePct = meta.fixedRatePct ?? slabRatePct;
    const estimatedTax =
      ratePct !== null && taxable > 0
        ? new Decimal(taxable).times(ratePct).div(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber()
        : 0;
    totalTaxBeforeCess += estimatedTax;
    return {
      bucket,
      label: meta.label,
      section: meta.section,
      kind: meta.kind,
      ratePct,
      grossGain: raw.grossGain,
      grossLoss: raw.grossLoss,
      netBeforeSetOff: raw.net,
      setOffApplied: setOffDelta.get(bucket)!,
      exemptionApplied: exemptionUsedByBucket.get(bucket) ?? 0,
      taxable,
      estimatedTax,
      turnover: raw.turnover,
      count: raw.count,
    };
  });

  const cess =
    totalTaxBeforeCess > 0
      ? new Decimal(totalTaxBeforeCess)
          .times(CESS_RATE_PCT)
          .div(100)
          .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
          .toNumber()
      : 0;

  // Asset-wise breakdown (by assetId + platformKey).
  const assetMap = new Map<string, AssetGainSummary>();
  const reviewMap = new Map<number, { assetId: number; assetName: string; taxCategory: AssetTaxCategory }>();
  let totalFees = 0;
  let provisionalCount = 0;

  for (const r of realized) {
    totalFees += r.fees;
    if (r.provisional) provisionalCount++;
    if (r.isInferredCategory && !reviewMap.has(r.assetId)) {
      const a = assetById.get(r.assetId);
      if (a) {
        reviewMap.set(r.assetId, {
          assetId: a.id,
          assetName: a.name,
          taxCategory: effectiveAssetTaxCategory(a),
        });
      }
    }
    const k = `${r.assetId}\u0000${r.platformKey}`;
    let row = assetMap.get(k);
    if (!row) {
      const a = assetById.get(r.assetId)!;
      row = {
        assetId: r.assetId,
        assetName: r.assetName,
        symbolKey: r.symbolKey,
        platformLabel: r.platformLabel,
        taxCategory: effectiveAssetTaxCategory(a),
        stcg: 0,
        ltcg: 0,
        intraday: 0,
        fno: 0,
        fees: 0,
        totalGain: 0,
        trades: 0,
      };
      assetMap.set(k, row);
    }
    row[r.gainType] += r.gain;
    row.fees += r.fees;
    row.totalGain += r.gain;
    row.trades++;
  }

  const byAsset = [...assetMap.values()].sort(
    (a, b) => Math.abs(b.totalGain) - Math.abs(a.totalGain) || a.assetName.localeCompare(b.assetName),
  );

  const stcgTotal =
    rawBuckets.get('equity_stcg_20')!.net +
    rawBuckets.get('equity_stcg_15')!.net +
    rawBuckets.get('slab_stcg')!.net;
  const ltcgTotal =
    rawBuckets.get('equity_ltcg_12_5')!.net +
    rawBuckets.get('equity_ltcg_10')!.net +
    rawBuckets.get('other_ltcg_12_5')!.net;

  const platforms = [...platformIndex.entries()]
    .map(([key, label]) => ({ key, label }))
    .sort((a, b) => a.label.localeCompare(b.label));

  return {
    realized,
    openLots,
    unmatchedSells,
    buckets,
    byAsset,
    platforms,
    totals: {
      stcg: stcgTotal,
      ltcg: ltcgTotal,
      intraday: rawBuckets.get('intraday')!.net,
      intradayTurnover: rawBuckets.get('intraday')!.turnover,
      fno: rawBuckets.get('fno')!.net,
      fnoTurnover: rawBuckets.get('fno')!.turnover,
      totalFees,
      exemptionLimit,
      exemptionUsed,
      exemptionRemaining: remExemption,
      carryForwardStcl: stclPool,
      carryForwardLtcl: ltclPool,
      carryForwardIntradayLoss,
      carryForwardFnoLoss,
      totalTaxBeforeCess,
      cess,
      totalEstimatedTax: totalTaxBeforeCess + cess,
      provisionalCount,
    },
    reviewAssets: [...reviewMap.values()].sort((a, b) => a.assetName.localeCompare(b.assetName)),
  };
}
