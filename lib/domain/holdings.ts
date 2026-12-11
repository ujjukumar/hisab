import { Decimal } from 'decimal.js';
import type { InvestmentAction, transactions } from '@/lib/db/schema';
import type { IsoDate } from './dates';
import type { Paise } from './money';
import type { CashFlow } from './xirr';

type TransactionInsert = typeof transactions.$inferInsert;

export type HoldingTxn = {
  id: number;
  date: IsoDate;
  action: InvestmentAction;
  units: string | null;
  price: string | null;
  amount: Paise | null;
  fees: Paise;
  splitFrom: number | null;
  splitTo: number | null;
};

export type Holding = {
  units: Decimal;
  /** Paise. For units assets the average-cost basis; for manual and FD assets the net amount invested. */
  cost: Paise;
  realised: Paise;
  /** Dividends and interest paid out. */
  income: Paise;
  /** Buys, deposits, every fee and intraday losses. */
  outflows: Paise;
  /** Sale and withdrawal proceeds after fees, and intraday profits. */
  inflows: Paise;
  /** Price of the last buy above zero, the fallback when no price has been entered. */
  lastBuyPrice: string | null;
  firstDate: IsoDate | null;
  /** Units held after each transaction, by transaction id. */
  unitsAfter: Map<number, Decimal>;
  /** Cash flows for XIRR, without the final value. */
  flows: CashFlow[];
};

const units = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 4 });

export class OversellError extends Error {
  txnId: number;
  constructor(held: Decimal, txnId: number) {
    super(`You only hold ${units.format(held.toNumber())} units on that date.`);
    this.txnId = txnId;
  }
}

/** Date order, then id, the order every holding is worked out in. */
export function byDateThenId<T extends { date: IsoDate; id: number }>(a: T, b: T): number {
  return a.date < b.date ? -1 : a.date > b.date ? 1 : a.id - b.id;
}

export type HoldingState = {
  held: Decimal;
  cost: Decimal;
  realised: Decimal;
  income: number;
  outflows: number;
  inflows: number;
  lastBuyPrice: string | null;
  firstDate: IsoDate | null;
  unitsAfter: Map<number, Decimal>;
  flows: CashFlow[];
};

export function createHoldingState(): HoldingState {
  return {
    held: new Decimal(0),
    cost: new Decimal(0),
    realised: new Decimal(0),
    income: 0,
    outflows: 0,
    inflows: 0,
    lastBuyPrice: null,
    firstDate: null,
    unitsAfter: new Map<number, Decimal>(),
    flows: [],
  };
}

/** Advance a holding state by one transaction in date+id order (PLAN section 6). */
export function stepHolding(s: HoldingState, t: HoldingTxn): void {
  if (s.firstDate === null) s.firstDate = t.date;
  const amount = t.amount ?? 0;
  const u = new Decimal(t.units ?? 0);
  switch (t.action) {
    case 'buy':
    case 'deposit':
      s.held = t.action === 'buy' ? s.held.plus(u) : s.held;
      s.cost = s.cost.plus(amount + t.fees);
      s.outflows += amount + t.fees;
      s.flows.push({ date: t.date, amount: -(amount + t.fees) });
      if (t.action === 'buy' && t.price && new Decimal(t.price).gt(0)) s.lastBuyPrice = t.price;
      break;
    case 'sell': {
      if (u.gt(s.held)) throw new OversellError(s.held, t.id);
      const removed = s.held.isZero() ? new Decimal(0) : s.cost.div(s.held).times(u);
      s.realised = s.realised.plus(amount - t.fees).minus(removed);
      s.held = s.held.minus(u);
      s.cost = s.held.isZero() ? new Decimal(0) : s.cost.minus(removed);
      s.inflows += amount - t.fees;
      s.flows.push({ date: t.date, amount: amount - t.fees });
      break;
    }
    case 'withdrawal': {
      // Taking out more than was put in is growth, which counts as a realised gain.
      const excess = Decimal.max(0, new Decimal(amount).minus(s.cost));
      s.realised = s.realised.plus(excess).minus(t.fees);
      s.cost = Decimal.max(0, s.cost.minus(amount));
      s.inflows += amount - t.fees;
      s.flows.push({ date: t.date, amount: amount - t.fees });
      break;
    }
    case 'split':
      if (t.splitFrom && t.splitTo) s.held = s.held.times(t.splitTo).div(t.splitFrom);
      break;
    case 'intraday': {
      // Bought and sold the same day: only the result counts, units and cost stay as they were.
      const net = amount - t.fees;
      s.realised = s.realised.plus(net);
      if (net < 0) s.outflows -= net;
      else s.inflows += net;
      if (net !== 0) s.flows.push({ date: t.date, amount: net });
      break;
    }
    case 'dividend':
    case 'interest':
      s.income += amount;
      s.flows.push({ date: t.date, amount });
      break;
    case 'fee':
      s.cost = s.cost.plus(amount);
      s.outflows += amount;
      s.flows.push({ date: t.date, amount: -amount });
      break;
  }
  s.unitsAfter.set(t.id, s.held);
}

export function snapshotHolding(s: HoldingState): Holding {
  return {
    units: s.held,
    cost: s.cost.round().toNumber(),
    realised: s.realised.round().toNumber(),
    income: s.income,
    outflows: s.outflows,
    inflows: s.inflows,
    lastBuyPrice: s.lastBuyPrice,
    firstDate: s.firstDate,
    unitsAfter: s.unitsAfter,
    flows: s.flows,
  };
}

/**
 * Replay an asset's transactions with average cost (PLAN section 6).
 * Throws OversellError when a sale is larger than the units held on its date.
 */
export function computeHolding(txns: HoldingTxn[]): Holding {
  const s = createHoldingState();
  for (const t of [...txns].sort(byDateThenId)) stepHolding(s, t);
  return snapshotHolding(s);
}

/** Sold means no units left, or for manual and FD assets nothing left invested. */
export function isSold(h: Holding, valuation: 'units' | 'manual' | 'fd'): boolean {
  return valuation === 'units' ? h.units.lte(0) : h.cost <= 0;
}

/**
 * The money a transaction moved, which is also its linked Money row's amount: paid for
 * buys, deposits and fees (with fees); received for sells and withdrawals (after fees),
 * dividends and interest. An intraday trade's result after fees, negative for a loss.
 * Null for splits.
 */
export function moneyMoved(t: Pick<HoldingTxn, 'action' | 'amount' | 'fees'>): Paise | null {
  const amount = t.amount ?? 0;
  if (t.action === 'split') return null;
  if (t.action === 'buy' || t.action === 'deposit') return amount + t.fees;
  if (t.action === 'sell' || t.action === 'withdrawal' || t.action === 'intraday') {
    return amount - t.fees;
  }
  return amount;
}

/** The Money row linked to an investment transaction (PLAN section 5): paid from, received in, or income. */
export function linkedMoneyRow(
  t: Pick<HoldingTxn, 'action' | 'amount' | 'fees'>,
  accountId: number,
  categoryId: number | null,
): Pick<TransactionInsert, 'type' | 'amount' | 'accountId' | 'toAccountId' | 'categoryId'> {
  const amount = moneyMoved(t) ?? 0;
  if (t.action === 'dividend' || t.action === 'interest') {
    return { type: 'income', amount, accountId, toAccountId: null, categoryId };
  }
  if (t.action === 'intraday') {
    return amount < 0
      ? { type: 'transfer', amount: -amount, accountId, toAccountId: null, categoryId: null }
      : { type: 'transfer', amount, accountId: null, toAccountId: accountId, categoryId: null };
  }
  const paid = t.action === 'buy' || t.action === 'deposit' || t.action === 'fee';
  return paid
    ? { type: 'transfer', amount, accountId, toAccountId: null, categoryId: null }
    : { type: 'transfer', amount, accountId: null, toAccountId: accountId, categoryId: null };
}

/**
 * Money put into investments less money taken out: buys and deposits minus sells and
 * withdrawals. An intraday loss counts as money put in, a profit as money taken out.
 */
export function netInvested(txns: Pick<HoldingTxn, 'action' | 'amount' | 'fees'>[]): Paise {
  let net = 0;
  for (const t of txns) {
    if (t.action === 'buy' || t.action === 'deposit') net += moneyMoved(t)!;
    if (t.action === 'sell' || t.action === 'withdrawal' || t.action === 'intraday') {
      net -= moneyMoved(t)!;
    }
  }
  return net;
}

/** units × price in paise, rounded. Buy and sell amounts are stored this way. */
export function unitsAmount(u: string | Decimal, price: string | Decimal): Paise {
  return new Decimal(u).times(price).times(100).round().toNumber();
}

/** An intraday trade's stored amount: sale value − purchase value, each rounded like a trade. */
export function intradayAmount(u: string, buyPrice: string, sellPrice: string): Paise {
  return unitsAmount(u, sellPrice) - unitsAmount(u, buyPrice);
}
