import { Decimal } from 'decimal.js';
import type { Asset, AssetType, InvestmentAction } from '@/lib/db/schema';
import { maskRef } from './assets';
import { addMonthsToDate, daysBetween, financialYearOf, type IsoDate } from './dates';
import { byDateThenId, unitsAmount } from './holdings';
import type { Paise } from './money';

/* ---------- tax categories ---------- */

export const ASSET_TAX_CATEGORIES = [
  'equity_listed',
  'non_equity_etf',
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
  non_equity_etf: 'Gold, silver & intl ETF',
  debt_mf: 'Debt mutual fund / bond',
  gold_etf: 'Gold ETF',
  gold_physical: 'Physical gold / FoF',
  foreign_equity: 'Foreign stock / ETF / FoF',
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

const GOLD_NAME_RE = /\b(?:gold|goldbees|goldietf|goldcase|goldetf|sgb)\b/i;
const SILVER_NAME_RE = /\b(?:silver|silverbees|silverietf|silvretf|silveretf|silvercase)\b/i;
const INTL_NAME_RE =
  /\b(?:mafang|mon100|monq50|masptop50|hngsngbees|hngsng|hang\s*seng|nasdaq|nq\s*100|s&p\s*500|sp\s*500|fang\+?|international|global|overseas|world)\b|\bus\s+(?:equity|stock|tech|bluechip|treasury|etf)\b/i;
const DEBT_ETF_RE = /\b(?:liquidbees|liquidcase|liquid\s*etf|gilt|g-?sec|bharat\s*bond|sdl)\b/i;

export function inferAssetTaxCategory(
  asset: Pick<CapitalGainAsset, 'name' | 'symbol' | 'type' | 'assetClass' | 'currency'>,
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

  const haystack = `${asset.symbol ?? ''} ${asset.name}`;
  if (asset.type === 'etf') {
    if (asset.assetClass === 'debt' || DEBT_ETF_RE.test(haystack)) return 'debt_mf';
    if (asset.assetClass === 'gold') {
      return SILVER_NAME_RE.test(haystack) ? 'non_equity_etf' : 'gold_etf';
    }
    if (GOLD_NAME_RE.test(haystack)) return 'gold_etf';
    if (asset.assetClass === 'other' || SILVER_NAME_RE.test(haystack) || INTL_NAME_RE.test(haystack)) {
      return 'non_equity_etf';
    }
    return 'equity_listed';
  }
  if (asset.type === 'mutual_fund') {
    if (asset.assetClass === 'debt') return 'debt_mf';
    if (INTL_NAME_RE.test(haystack)) return 'foreign_equity';
    if (asset.assetClass === 'gold' || GOLD_NAME_RE.test(haystack) || SILVER_NAME_RE.test(haystack)) {
      return 'gold_physical';
    }
    if (asset.assetClass === 'other') return 'foreign_equity';
    return 'equity_listed';
  }
  if (asset.type === 'bond') return 'debt_mf';
  if (asset.type === 'stock') return 'equity_listed';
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
  options: {
    dhanClientCount?: number;
    fallbackDhanPlatform?: { key: string; label: string } | null;
  } = {},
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
    const multiDhan = (options.dhanClientCount ?? 1) > 1;
    if (clientId && multiDhan) {
      return {
        key: `dhan:${clientId.toLowerCase()}`,
        label: `Dhan (${clientId})`,
      };
    }
    return {
      key: clientId ? `dhan:${clientId.toLowerCase()}` : 'dhan',
      label: 'Dhan',
    };
  }
  const ref = (asset.accountRef ?? '').trim();
  const masked = maskRef(ref);
  if (masked) {
    return {
      key: `ref:${ref.toLowerCase().replace(/\s+/g, ' ')}`,
      label: masked,
    };
  }
  if (options.fallbackDhanPlatform) {
    return options.fallbackDhanPlatform;
  }
  return {
    key: 'unassigned',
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

  if (category === 'gold_etf' || category === 'non_equity_etf') {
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
    broughtForwardStcl: Paise;
    broughtForwardLtcl: Paise;
    broughtForwardIntradayLoss: Paise;
    broughtForwardFnoLoss: Paise;
    autoBroughtForwardStcl: Paise;
    autoBroughtForwardLtcl: Paise;
    autoBroughtForwardIntradayLoss: Paise;
    autoBroughtForwardFnoLoss: Paise;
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
  mixedPlatformAssets: { assetId: number; assetName: string }[];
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

export type BroughtForwardLosses = {
  stcl: Paise;
  ltcl: Paise;
  intradayLoss: Paise;
  fnoLoss: Paise;
};

export type CapitalGainsOptions = {
  from?: IsoDate;
  to?: IsoDate;
  fyStartMonth?: number;
  platformKey?: string | null;
  taxCategory?: TaxCategory | null;
  includeProvisional?: boolean;
  slabRatePct?: number | null;
  asOf?: IsoDate;
  /** Optional explicit Schedule CFL brought-forward losses; omitted/null auto-chains from prior FYs. */
  broughtForward?: Partial<BroughtForwardLosses> | null;
};

const BUCKET_ORDER: TaxBucketKey[] = [
  'equity_stcg_20',
  'equity_stcg_15',
  'slab_stcg',
  'equity_ltcg_12_5',
  'equity_ltcg_10',
  'other_ltcg_12_5',
  'intraday',
  'fno',
];

function computeLossSetOff(
  rawNet: Map<TaxBucketKey, number>,
  exemptionLimit: Paise,
  slabRatePct: number | null,
  bf: BroughtForwardLosses,
) {
  const working = new Map<TaxBucketKey, number>();
  const setOffDelta = new Map<TaxBucketKey, number>();
  for (const key of BUCKET_ORDER) {
    working.set(key, rawNet.get(key) ?? 0);
    setOffDelta.set(key, 0);
  }

  // When slab rate is not chosen, still prioritize slab_stcg ahead of 20% equity STCG.
  const sortPriority = (key: TaxBucketKey): number => {
    const fixed = TAX_BUCKET_META[key].fixedRatePct;
    return fixed ?? slabRatePct ?? 30;
  };

  const stcgKeys: TaxBucketKey[] = (['slab_stcg', 'equity_stcg_20', 'equity_stcg_15'] as TaxBucketKey[]).sort(
    (a, b) => sortPriority(b) - sortPriority(a),
  );
  const ltcgNon112AKeys: TaxBucketKey[] = ['other_ltcg_12_5'];
  const ltcg112AKeys: TaxBucketKey[] = ['equity_ltcg_12_5', 'equity_ltcg_10'];
  const ltcgAllKeys: TaxBucketKey[] = [...ltcgNon112AKeys, ...ltcg112AKeys];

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

  // 1. Current-year losses (Schedule CYLA): mandatory intra-year set-off.
  let cyStcl = 0;
  for (const key of stcgKeys) {
    const v = working.get(key)!;
    if (v < 0) {
      cyStcl += -v;
      setOffDelta.set(key, setOffDelta.get(key)! - v);
      working.set(key, 0);
    }
  }
  let cyLtcl = 0;
  for (const key of ltcgAllKeys) {
    const v = working.get(key)!;
    if (v < 0) {
      cyLtcl += -v;
      setOffDelta.set(key, setOffDelta.get(key)! - v);
      working.set(key, 0);
    }
  }

  cyStcl = absorb(stcgKeys, cyStcl);
  cyStcl = absorb(ltcgAllKeys, cyStcl);
  cyLtcl = absorb(ltcgAllKeys, cyLtcl);

  // 2. Brought-forward STCL/LTCL (Schedule BFLA) against non-exempt buckets first,
  // preserving the Sec 112A exemption (₹1.25L / ₹1L).
  let bfStcl = Math.max(0, bf.stcl);
  let bfLtcl = Math.max(0, bf.ltcl);
  bfStcl = absorb(stcgKeys, bfStcl);
  bfStcl = absorb(ltcgNon112AKeys, bfStcl);
  bfLtcl = absorb(ltcgNon112AKeys, bfLtcl);

  // 3. Apply Section 112A annual exemption before using remaining BF losses on 112A gains.
  let remExemption = exemptionLimit;
  const exemptionUsedByBucket = new Map<TaxBucketKey, Paise>();
  for (const key of ltcg112AKeys) {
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

  // 4. Only consume remaining BF losses against taxable 112A gains above the exemption.
  bfStcl = absorb(ltcg112AKeys, bfStcl);
  bfLtcl = absorb(ltcg112AKeys, bfLtcl);

  // 5. Intraday speculative & F&O non-speculative brought-forward losses stay in their own heads.
  let carryForwardIntradayLoss = 0;
  const idrNet = working.get('intraday')!;
  if (idrNet < 0) {
    carryForwardIntradayLoss = -idrNet + Math.max(0, bf.intradayLoss);
  } else {
    const used = Math.min(idrNet, Math.max(0, bf.intradayLoss));
    working.set('intraday', idrNet - used);
    setOffDelta.set('intraday', setOffDelta.get('intraday')! - used);
    carryForwardIntradayLoss = Math.max(0, bf.intradayLoss) - used;
  }

  let carryForwardFnoLoss = 0;
  const fnoNet = working.get('fno')!;
  if (fnoNet < 0) {
    carryForwardFnoLoss = -fnoNet + Math.max(0, bf.fnoLoss);
  } else {
    const used = Math.min(fnoNet, Math.max(0, bf.fnoLoss));
    working.set('fno', fnoNet - used);
    setOffDelta.set('fno', setOffDelta.get('fno')! - used);
    carryForwardFnoLoss = Math.max(0, bf.fnoLoss) - used;
  }

  return {
    working,
    setOffDelta,
    exemptionUsedByBucket,
    exemptionUsed,
    remExemption,
    carryForwardStcl: cyStcl + bfStcl,
    carryForwardLtcl: cyLtcl + bfLtcl,
    carryForwardIntradayLoss,
    carryForwardFnoLoss,
  };
}

/** Auto-chain prior-FY carry-forward losses up to `currentFyStartYear` (exclusive). */
function computeAutoBroughtForward(
  allRealized: readonly RealizedGainRow[],
  targetFrom: IsoDate,
  fyStartMonth: number,
  slabRatePct: number | null,
): BroughtForwardLosses {
  const targetFy = financialYearOf(targetFrom, fyStartMonth);
  const byFy = new Map<number, Map<TaxBucketKey, number>>();
  for (const r of allRealized) {
    if (r.sellDate >= targetFrom) continue;
    const fy = financialYearOf(r.sellDate, fyStartMonth);
    if (fy >= targetFy) continue;
    let map = byFy.get(fy);
    if (!map) {
      map = new Map(BUCKET_ORDER.map((k) => [k, 0]));
      byFy.set(fy, map);
    }
    map.set(r.bucket, (map.get(r.bucket) ?? 0) + r.gain);
  }

  const years = [...byFy.keys()].sort((a, b) => a - b);
  let stcl = 0;
  let ltcl = 0;
  let intradayLoss = 0;
  let fnoLoss = 0;

  for (const fy of years) {
    const rawNet = byFy.get(fy)!;
    const exemption = fy >= 2024 ? EXEMPTION_112A_NEW : EXEMPTION_112A_OLD;
    const res = computeLossSetOff(rawNet, exemption, slabRatePct, {
      stcl,
      ltcl,
      intradayLoss,
      fnoLoss,
    });
    stcl = res.carryForwardStcl;
    ltcl = res.carryForwardLtcl;
    intradayLoss = res.carryForwardIntradayLoss;
    fnoLoss = res.carryForwardFnoLoss;
  }

  return { stcl, ltcl, intradayLoss, fnoLoss };
}

/**
 * Compute realized capital gains (FIFO), same-day same-symbol same-platform intraday trades,
 * F&O P&L, intra-year (CYLA) + brought-forward (BFLA) loss set-off, Section 112A exemption,
 * and open FIFO lots.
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
    fyStartMonth = 4,
    platformKey: filterPlatform = null,
    taxCategory: filterCategory = null,
    includeProvisional = true,
    slabRatePct = null,
    broughtForward = null,
  } = options;

  const assetById = new Map<number, CapitalGainAsset>();
  for (const a of assets) assetById.set(a.id, a);

  // Discover distinct Dhan clientIds in the profile and per-asset Dhan ownership so
  // unlabeled manual/VR rows on the same asset share that asset's single Dhan FIFO pool.
  const allDhanClients = new Set<string>();
  const dhanClientsByAsset = new Map<number, Set<string>>();
  for (const txn of txns) {
    if (txn.source !== 'dhan') continue;
    if (txn.platform && txn.platform.trim()) continue;
    const clientId = (txn.externalId?.split(':')[0]?.trim() ?? '').toLowerCase();
    allDhanClients.add(clientId);
    const set = dhanClientsByAsset.get(txn.assetId) ?? new Set<string>();
    set.add(clientId);
    dhanClientsByAsset.set(txn.assetId, set);
  }
  const dhanClientCount = allDhanClients.size;
  const singleDhanForAsset = (assetId: number): { key: string; label: string } | null => {
    const set = dhanClientsByAsset.get(assetId);
    if (!set || set.size !== 1) return null;
    const [clientId] = set;
    const multiDhan = dhanClientCount > 1;
    return {
      key: clientId ? `dhan:${clientId}` : 'dhan',
      label: clientId && multiDhan ? `Dhan (${clientId})` : 'Dhan',
    };
  };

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
    const platform = resolvePlatformInfo(txn, asset, {
      dhanClientCount,
      fallbackDhanPlatform: singleDhanForAsset(asset.id),
    });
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
  const rawBuckets = new Map<
    TaxBucketKey,
    { grossGain: Paise; grossLoss: Paise; net: Paise; turnover: Paise; count: number }
  >();
  for (const key of BUCKET_ORDER) {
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

  // Auto-chain prior-FY carry-forward losses (scoped to matching platform/category filters).
  const scopedPriorRealized = allRealized
    .filter((r) => !filterPlatform || r.platformKey === filterPlatform)
    .filter((r) => !filterCategory || r.taxCategory === filterCategory);
  const autoBf: BroughtForwardLosses = from
    ? computeAutoBroughtForward(scopedPriorRealized, from, fyStartMonth, slabRatePct)
    : { stcl: 0, ltcl: 0, intradayLoss: 0, fnoLoss: 0 };
  const effectiveBf: BroughtForwardLosses = {
    stcl: broughtForward?.stcl ?? autoBf.stcl,
    ltcl: broughtForward?.ltcl ?? autoBf.ltcl,
    intradayLoss: broughtForward?.intradayLoss ?? autoBf.intradayLoss,
    fnoLoss: broughtForward?.fnoLoss ?? autoBf.fnoLoss,
  };

  const isPostBudgetFy = !to || to >= BUDGET_2024_DATE;
  const exemptionLimit = isPostBudgetFy ? EXEMPTION_112A_NEW : EXEMPTION_112A_OLD;
  const rawNet = new Map<TaxBucketKey, number>(BUCKET_ORDER.map((k) => [k, rawBuckets.get(k)!.net]));
  const {
    working,
    setOffDelta,
    exemptionUsedByBucket,
    exemptionUsed,
    remExemption,
    carryForwardStcl,
    carryForwardLtcl,
    carryForwardIntradayLoss,
    carryForwardFnoLoss,
  } = computeLossSetOff(rawNet, exemptionLimit, slabRatePct, effectiveBf);

  let totalTaxBeforeCess = 0;
  const buckets: BucketSummary[] = BUCKET_ORDER.map((bucket) => {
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

  // Only flag assets mixing non-Dhan rows with MULTIPLE Dhan accounts and no explicit platform.
  // Single-Dhan unlabeled assets already unify cleanly into that Dhan FIFO pool above.
  const mixedFlags = new Map<number, boolean>();
  for (const txn of txns) {
    if (txn.platform && txn.platform.trim()) continue;
    if (txn.action !== 'buy' && txn.action !== 'sell' && txn.action !== 'intraday') continue;
    if (txn.source === 'dhan') continue;
    const asset = assetById.get(txn.assetId);
    if (asset && maskRef((asset.accountRef ?? '').trim())) continue;
    const dhanSet = dhanClientsByAsset.get(txn.assetId);
    if (dhanSet && dhanSet.size > 1) mixedFlags.set(txn.assetId, true);
  }
  const mixedPlatformAssets = [...mixedFlags.keys()]
    .map((assetId) => assetById.get(assetId))
    .filter((a): a is CapitalGainAsset => Boolean(a))
    .map((a) => ({ assetId: a.id, assetName: a.name }))
    .sort((a, b) => a.assetName.localeCompare(b.assetName));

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
      broughtForwardStcl: effectiveBf.stcl,
      broughtForwardLtcl: effectiveBf.ltcl,
      broughtForwardIntradayLoss: effectiveBf.intradayLoss,
      broughtForwardFnoLoss: effectiveBf.fnoLoss,
      autoBroughtForwardStcl: autoBf.stcl,
      autoBroughtForwardLtcl: autoBf.ltcl,
      autoBroughtForwardIntradayLoss: autoBf.intradayLoss,
      autoBroughtForwardFnoLoss: autoBf.fnoLoss,
      carryForwardStcl,
      carryForwardLtcl,
      carryForwardIntradayLoss,
      carryForwardFnoLoss,
      totalTaxBeforeCess,
      cess,
      totalEstimatedTax: totalTaxBeforeCess + cess,
      provisionalCount,
    },
    reviewAssets: [...reviewMap.values()].sort((a, b) => a.assetName.localeCompare(b.assetName)),
    mixedPlatformAssets,
  };
}
