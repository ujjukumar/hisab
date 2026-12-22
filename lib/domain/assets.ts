import type { Asset, AssetType, InvestmentAction } from '@/lib/db/schema';

export type { AssetType, InvestmentAction };

/** Asset kinds, their display groups and defaults (PLAN section 5). */

export const ASSET_TYPES = [
  'mutual_fund',
  'stock',
  'etf',
  'gold',
  'fixed_deposit',
  'bond',
  'ppf',
  'epf',
  'nps',
  'fno',
  'other',
] as const satisfies readonly AssetType[];

export const ASSET_TYPE_LABELS: Record<AssetType, string> = {
  mutual_fund: 'Mutual fund',
  stock: 'Stock',
  etf: 'ETF',
  gold: 'Gold',
  fixed_deposit: 'Fixed deposit',
  bond: 'Bond',
  ppf: 'PPF',
  epf: 'EPF',
  nps: 'NPS',
  fno: 'F&O',
  other: 'Other',
};

export const ASSET_CLASSES = ['equity', 'debt', 'gold', 'other'] as const;

export const ASSET_CLASS_LABELS: Record<Asset['assetClass'], string> = {
  equity: 'Equity',
  debt: 'Debt',
  gold: 'Gold',
  other: 'Other',
};

export const COMPOUNDING = ['quarterly', 'monthly', 'half_yearly', 'yearly', 'simple'] as const;

export const COMPOUNDING_LABELS: Record<(typeof COMPOUNDING)[number], string> = {
  quarterly: 'Quarterly',
  monthly: 'Monthly',
  half_yearly: 'Half-yearly',
  yearly: 'Yearly',
  simple: 'Simple interest',
};

/** Currencies a stock or ETF price can be quoted in. US prices are stored in rupees. */
export const CURRENCIES = ['INR', 'USD'] as const;

export const CURRENCY_LABELS: Record<(typeof CURRENCIES)[number], string> = {
  INR: 'Rupees (India)',
  USD: 'US dollars (US)',
};

export const ACTION_LABELS: Record<InvestmentAction, string> = {
  buy: 'Buy',
  sell: 'Sell',
  intraday: 'Intraday',
  split: 'Split',
  deposit: 'Deposit',
  withdrawal: 'Withdrawal',
  dividend: 'Dividend',
  interest: 'Interest',
  fee: 'Fee',
};

export type GroupKey = 'mf' | 'stock' | 'gold' | 'fixed' | 'nps' | 'other';

/** Display groups in order. `nameSub` and `unitWord` label the holdings table. */
export const GROUPS: {
  key: GroupKey;
  title: string;
  types: AssetType[];
  nameSub: string;
  unitWord: string;
}[] = [
  {
    key: 'mf',
    title: 'Mutual funds',
    types: ['mutual_fund'],
    nameSub: 'Folio no.',
    unitWord: 'units',
  },
  {
    key: 'stock',
    title: 'Stocks & ETFs',
    types: ['stock', 'etf'],
    nameSub: 'Demat account',
    unitWord: 'shares',
  },
  { key: 'gold', title: 'Gold', types: ['gold'], nameSub: 'Held in', unitWord: 'units' },
  {
    key: 'fixed',
    title: 'Fixed income',
    types: ['fixed_deposit', 'bond', 'ppf', 'epf'],
    nameSub: 'Details',
    unitWord: 'units',
  },
  { key: 'nps', title: 'NPS', types: ['nps'], nameSub: 'Account', unitWord: 'units' },
  { key: 'other', title: 'Other & F&O', types: ['fno', 'other'], nameSub: 'Details', unitWord: 'units' },
];

export function groupOf(type: AssetType): GroupKey {
  return GROUPS.find((g) => g.types.includes(type))?.key ?? 'other';
}

export function defaultValuation(type: AssetType): Asset['valuation'] {
  if (['mutual_fund', 'stock', 'etf', 'gold', 'fno'].includes(type)) return 'units';
  return type === 'fixed_deposit' ? 'fd' : 'manual';
}

export function defaultAssetClass(type: AssetType): Asset['assetClass'] {
  if (['mutual_fund', 'stock', 'etf'].includes(type)) return 'equity';
  if (type === 'gold') return 'gold';
  return type === 'other' || type === 'fno' ? 'other' : 'debt';
}

/** The actions an investment of this kind can record, in the drawer's order. */
export function actionsFor(type: AssetType): InvestmentAction[] {
  if (type === 'stock' || type === 'etf') {
    return ['buy', 'sell', 'intraday', 'dividend', 'split', 'fee'];
  }
  if (type === 'fno') return ['buy', 'sell', 'intraday', 'fee'];
  if (type === 'mutual_fund') return ['buy', 'sell', 'dividend', 'fee'];
  if (type === 'gold') return ['buy', 'sell', 'fee'];
  return ['deposit', 'withdrawal', 'interest', 'fee'];
}

/** 'Folio 12347731' → 'Folio ••7731'. Only runs of 5+ characters that contain a digit are masked. */
export function maskRef(ref: string | null): string {
  const value = ref?.trim() ?? '';
  if (['-', 'n/a', 'na', 'not available', 'not provided'].includes(value.toLowerCase())) return '';
  return value.replace(/\b(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{5,}\b/g, (m) => `••${m.slice(-4)}`);
}
