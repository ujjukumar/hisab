import type { Asset } from '@/lib/db/schema';
import { groupOf, type GroupKey } from './assets';
import type { IsoDate } from './dates';
import {
  byDateThenId,
  computeHolding,
  createHoldingState,
  isSold,
  stepHolding,
  unitsAmount,
  type Holding,
  type HoldingState,
  type HoldingTxn,
} from './holdings';
import type { Paise } from './money';
import { fdValue, valueOn, type Price, type Valued } from './valuation';
import { annualReturn, type CashFlow, type Return } from './xirr';

/** Everything the portfolio is worked out from, as loaded from the database. */
export type PortfolioData = {
  assets: Asset[];
  txns: (HoldingTxn & { assetId: number })[];
  prices: (Price & { assetId: number })[];
  valuations: { assetId: number; date: IsoDate; value: Paise }[];
};

export type HoldingRow = Valued & {
  asset: Asset;
  group: GroupKey;
  holding: Holding;
  sold: boolean;
  /** Value − cost while held; the realised gain once sold. */
  totalReturn: Paise;
  ret: Return;
  /** Cash flows including the current value, dated `date`. */
  flows: CashFlow[];
};

export function groupByAsset<T extends { assetId: number }>(
  rows: readonly T[],
  filter?: (row: T) => boolean,
): Map<number, T[]> {
  const map = new Map<number, T[]>();
  for (const row of rows) {
    if (filter && !filter(row)) continue;
    const list = map.get(row.assetId);
    if (list) list.push(row);
    else map.set(row.assetId, [row]);
  }
  return map;
}

/** Every asset's holding and value on `date`. Transactions after `date` are left out. */
export function buildPortfolio(data: PortfolioData, date: IsoDate): HoldingRow[] {
  const txns = groupByAsset(data.txns, (t) => t.date <= date);
  const prices = groupByAsset(data.prices);
  const valuations = groupByAsset(data.valuations);
  return data.assets.map((asset) => {
    const own = txns.get(asset.id) ?? [];
    const holding = computeHolding(own);
    const valued = valueOn(
      asset,
      holding,
      own,
      { prices: prices.get(asset.id) ?? [], valuations: valuations.get(asset.id) ?? [] },
      date,
    );
    const sold = isSold(holding, asset.valuation);
    const flows = [...holding.flows, { date, amount: valued.value }];
    return {
      ...valued,
      asset,
      group: groupOf(asset.type),
      holding,
      sold,
      totalReturn: sold ? holding.realised : valued.value - holding.cost,
      ret: annualReturn(flows, date),
      flows,
    };
  });
}

export type PortfolioCursor = {
  asset: Asset;
  group: GroupKey;
  state: HoldingState;
  txns: (HoldingTxn & { assetId: number })[];
  prices: (Price & { assetId: number })[];
  valuations: { assetId: number; date: IsoDate; value: Paise }[];
  ti: number;
  pi: number;
  vi: number;
  cost: Paise;
  sold: boolean;
  realised: Paise;
  value: Paise;
  lastTi: number;
  lastPi: number;
  lastVi: number;
  manualDelta: Paise;
  manualBaseDate: IsoDate | null;
};

/** Build reusable per-asset cursors sorted once, so multi-date sweeps run in O(D·A + T log T + P log P). */
export function createPortfolioCursors(data: PortfolioData): PortfolioCursor[] {
  const txnsByAsset = groupByAsset(data.txns);
  const pricesByAsset = groupByAsset(data.prices);
  const valsByAsset = groupByAsset(data.valuations);
  const sortIfNeeded = <T extends { date: IsoDate }>(list: T[] | undefined): T[] => {
    if (!list || list.length <= 1) return list ?? [];
    for (let i = 1; i < list.length; i++) {
      if (list[i]!.date < list[i - 1]!.date) {
        return [...list].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
      }
    }
    return list;
  };

  return data.assets.map((asset) => {
    const rawTxns = txnsByAsset.get(asset.id);
    const txns = rawTxns && rawTxns.length > 1 ? [...rawTxns].sort(byDateThenId) : (rawTxns ?? []);
    const prices = sortIfNeeded(pricesByAsset.get(asset.id));
    const valuations = sortIfNeeded(valsByAsset.get(asset.id));
    return {
      asset,
      group: groupOf(asset.type),
      state: createHoldingState(),
      txns,
      prices,
      valuations,
      ti: 0,
      pi: 0,
      vi: 0,
      cost: 0,
      sold: true,
      realised: 0,
      value: 0,
      lastTi: -1,
      lastPi: -1,
      lastVi: -1,
      manualDelta: 0,
      manualBaseDate: null,
    };
  });
}

/** Advance a single cursor monotonically to `date` and refresh its cached value/cost/sold state. */
export function advanceCursor(
  c: PortfolioCursor,
  date: IsoDate,
  onFlow?: (amount: Paise) => void,
): void {
  const state = c.state;
  const txnsChanged = c.ti < c.txns.length && c.txns[c.ti]!.date <= date;
  while (c.ti < c.txns.length && c.txns[c.ti]!.date <= date) {
    const txn = c.txns[c.ti++]!;
    const prevFlows = onFlow ? state.flows.length : 0;
    stepHolding(state, txn);
    if (onFlow) {
      for (let f = prevFlows; f < state.flows.length; f++) onFlow(state.flows[f]!.amount);
    }
    if (
      c.asset.valuation === 'manual' &&
      c.manualBaseDate !== null &&
      txn.date > c.manualBaseDate
    ) {
      if (txn.action === 'deposit') c.manualDelta += txn.amount ?? 0;
      else if (txn.action === 'withdrawal') c.manualDelta -= txn.amount ?? 0;
    }
  }
  while (c.pi < c.prices.length && c.prices[c.pi]!.date <= date) c.pi++;
  const prevVi = c.vi;
  while (c.vi < c.valuations.length && c.valuations[c.vi]!.date <= date) c.vi++;

  if (txnsChanged || c.lastTi === -1) {
    c.cost = state.cost.round().toNumber();
    c.realised = state.realised.round().toNumber();
    c.sold = c.asset.valuation === 'units' ? state.held.lte(0) : c.cost <= 0;
  }

  if (c.asset.valuation === 'units') {
    if (c.ti !== c.lastTi || c.pi !== c.lastPi) {
      if (state.held.lte(0)) {
        c.value = 0;
      } else {
        const px = c.pi > 0 ? c.prices[c.pi - 1]!.price : (state.lastBuyPrice ?? '0');
        c.value = unitsAmount(state.held, px);
      }
    }
  } else if (c.asset.valuation === 'fd') {
    if (c.cost <= 0) {
      c.value = 0;
    } else {
      const start = c.asset.startDate ?? c.txns[0]?.date ?? date;
      c.value = fdValue({
        principal: c.cost,
        rate: c.asset.interestRate ?? '0',
        compounding: c.asset.compounding,
        start,
        maturity: c.asset.maturityDate,
        date,
      });
    }
  } else if (c.cost <= 0) {
    c.value = 0;
  } else {
    if (c.vi !== prevVi) {
      if (c.vi === 0) {
        c.manualBaseDate = null;
        c.manualDelta = 0;
      } else {
        const base = c.valuations[c.vi - 1]!.date;
        c.manualBaseDate = base;
        let delta = 0;
        for (let i = c.ti - 1; i >= 0 && c.txns[i]!.date > base; i--) {
          const txn = c.txns[i]!;
          if (txn.action === 'deposit') delta += txn.amount ?? 0;
          else if (txn.action === 'withdrawal') delta -= txn.amount ?? 0;
        }
        c.manualDelta = delta;
      }
    }
    if (c.ti !== c.lastTi || c.vi !== c.lastVi) {
      c.value = c.vi === 0 ? c.cost : c.valuations[c.vi - 1]!.value + c.manualDelta;
    }
  }

  c.lastTi = c.ti;
  c.lastPi = c.pi;
  c.lastVi = c.vi;
}

export type Totals = {
  value: Paise;
  /** Cost of what is still held. */
  invested: Paise;
  totalReturn: Paise;
  /** Value + everything paid out − everything paid in (PLAN section 6, All-time returns). */
  allTime: Paise;
  /** Change since the previous price, over holdings that have two prices. */
  change: { amount: Paise; percent: number; since: IsoDate } | null;
  ret: Return;
};

/** Sums for a set of holdings: a group's totals row, or the whole portfolio for the strip. */
export function totals(rows: HoldingRow[], date: IsoDate): Totals {
  let value = 0;
  let invested = 0;
  let totalReturn = 0;
  let allTime = 0;
  let change = 0;
  let previous = 0;
  let since: IsoDate | null = null;
  for (const r of rows) {
    value += r.value;
    invested += r.sold ? 0 : r.holding.cost;
    totalReturn += r.totalReturn;
    allTime += r.value + r.holding.inflows + r.holding.income - r.holding.outflows;
    if (r.sinceLast) {
      change += r.sinceLast.change;
      previous += r.sinceLast.previousValue;
      if (!since || r.sinceLast.since < since) since = r.sinceLast.since;
    }
  }
  return {
    value,
    invested,
    totalReturn,
    allTime,
    change: since
      ? { amount: change, percent: previous ? (change / previous) * 100 : 0, since }
      : null,
    ret: annualReturn(
      rows.flatMap((r) => r.flows),
      date,
    ),
  };
}
