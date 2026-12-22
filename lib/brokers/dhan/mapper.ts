import 'server-only';
import { Decimal } from 'decimal.js';
import type { InvestmentTransaction } from '@/lib/db/schema';
import type { IsoDate } from '@/lib/domain/dates';
import type { Paise } from '@/lib/domain/money';
import type { DhanTrade } from './client';
import { isUsExchangeSegment } from './usTrades';

export type SyncMode = 'eod' | 'live';

export type MappedInvestmentTxn = {
  assetKeyTrade: DhanTrade;
  date: IsoDate;
  action: 'buy' | 'sell' | 'intraday';
  units: string;
  price: string;
  sellPrice: string | null;
  amount: Paise;
  fees: Paise;
  note: string;
  source: 'dhan';
  externalId: string;
  syncStatus: 'provisional' | 'settled';
  productType: string;
  exchangeSegment: string;
  /** Native USD fields for US trades; null for Indian trades. fxRate here is the market rate. */
  fxRate?: string | null;
  usdPrice?: string | null;
  usdAmount?: number | null;
  usdFees?: number | null;
};

export type MapResult = {
  rows: MappedInvestmentTxn[];
  warnings: string[];
  skippedCount: number;
};

type OrderAgg = {
  orderId: string;
  sampleTrade: DhanTrade;
  date: IsoDate;
  side: 'BUY' | 'SELL';
  qty: Decimal;
  valueRupees: Decimal;
  avgPrice: Decimal;
  feesPaise: Paise;
  productType: string;
  exchangeSegment: string;
  usdValue: Decimal;
  usdFeesRaw: Decimal;
};

function toPaise(rupees: Decimal): Paise {
  return rupees.times(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
}

function tradeDisplaySymbol(t: DhanTrade): string {
  return (t.customSymbol || t.tradingSymbol || t.securityId).trim();
}

function isFnoSegment(segment: string): boolean {
  return segment.toUpperCase().includes('FNO');
}

function orderExternalId(clientId: string, trade: DhanTrade, orderId: string): string {
  return `${clientId}:${isUsExchangeSegment(trade.exchangeSegment) ? 'us:' : ''}order:${orderId}`;
}

/**
 * Sum statutory charges across fills of an order/group in integer paise.
 * Isolated here so if flat brokerage is ever duplicated across fills, only this helper changes.
 */
export function sumOrderChargesPaise(fills: readonly DhanTrade[], mode: SyncMode): Paise {
  if (mode === 'live') return 0;
  let total = new Decimal(0);
  for (const f of fills) {
    total = total
      .plus(f.brokerageCharges ?? 0)
      .plus(f.stt ?? 0)
      .plus(f.sebiTax ?? 0)
      .plus(f.serviceTax ?? 0)
      .plus(f.exchangeTransactionCharges ?? 0)
      .plus(f.stampDuty ?? 0);
  }
  return toPaise(total);
}

function aggregateByOrder(fills: readonly DhanTrade[], mode: SyncMode): OrderAgg[] {
  const byOrder = new Map<string, DhanTrade[]>();
  for (const f of fills) {
    const list = byOrder.get(f.orderId) ?? [];
    list.push(f);
    byOrder.set(f.orderId, list);
  }

  const out: OrderAgg[] = [];
  for (const [orderId, group] of byOrder) {
    const sample = group[0]!;
    const date = sample.istDate;
    if (!date) continue;

    let qty = new Decimal(0);
    let valueRupees = new Decimal(0);
    let usdValue = new Decimal(0);
    let usdFeesRaw = new Decimal(0);
    for (const f of group) {
      const q = new Decimal(f.tradedQuantity);
      const p = new Decimal(f.tradedPrice);
      qty = qty.plus(q);
      valueRupees = valueRupees.plus(q.times(p));
      if (f.usdPrice != null) usdValue = usdValue.plus(q.times(f.usdPrice));
      if (f.usdPrice != null) usdFeesRaw = usdFeesRaw.plus(f.usdFees ?? 0);
    }
    if (qty.lte(0)) continue;

    const avgPrice = valueRupees.div(qty).toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
    const side = sample.transactionType.toUpperCase() === 'SELL' ? 'SELL' : 'BUY';

    out.push({
      orderId,
      sampleTrade: sample,
      date,
      side,
      qty,
      valueRupees,
      avgPrice,
      feesPaise: sumOrderChargesPaise(group, mode),
      productType: sample.productType.toUpperCase(),
      exchangeSegment: sample.exchangeSegment.toUpperCase(),
      usdValue,
      usdFeesRaw,
    });
  }

  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.orderId.localeCompare(b.orderId)));
}

function buildIntradayRow(
  clientId: string,
  externalId: string,
  date: IsoDate,
  buys: readonly DhanTrade[],
  sells: readonly DhanTrade[],
  mode: SyncMode,
  note: string,
): MappedInvestmentTxn {
  let buyQty = new Decimal(0);
  let buyVal = new Decimal(0);
  for (const b of buys) {
    const q = new Decimal(b.tradedQuantity);
    buyQty = buyQty.plus(q);
    buyVal = buyVal.plus(q.times(b.tradedPrice));
  }
  let sellQty = new Decimal(0);
  let sellVal = new Decimal(0);
  for (const s of sells) {
    const q = new Decimal(s.tradedQuantity);
    sellQty = sellQty.plus(q);
    sellVal = sellVal.plus(q.times(s.tradedPrice));
  }

  const avgBuy = buyVal.div(buyQty).toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
  const avgSell = sellVal.div(sellQty).toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
  const sample = buys[0] ?? sells[0]!;

  return {
    assetKeyTrade: sample,
    date,
    action: 'intraday',
    units: buyQty.toFixed(),
    price: avgBuy.toFixed(),
    sellPrice: avgSell.toFixed(),
    amount: toPaise(sellVal.minus(buyVal)),
    fees: sumOrderChargesPaise([...buys, ...sells], mode),
    note,
    source: 'dhan',
    externalId,
    syncStatus: mode === 'eod' ? 'settled' : 'provisional',
    productType: sample.productType.toUpperCase(),
    exchangeSegment: sample.exchangeSegment.toUpperCase(),
  };
}

/**
 * Map raw Dhan fills into Hisaab `investment_transactions` rows:
 * - `INTRADAY` -> grouped by (istDate, securityId) into `action: 'intraday'`
 * - Positional F&O -> same-day round-trip to `intraday`, overnight long to `buy`/`sell`,
 *   overnight short-first paired on cover date into `intraday`
 * - `CNC`/`MTF` equity & ETF -> 1 aggregated row per `orderId`
 */
export function mapDhanTrades(
  clientId: string,
  trades: readonly DhanTrade[],
  mode: SyncMode,
  existingHeldBySymbol: ReadonlyMap<string, Decimal> = new Map(),
): MapResult {
  const rows: MappedInvestmentTxn[] = [];
  const warnings: string[] = [];
  let skippedCount = 0;

  const intradayFills: DhanTrade[] = [];
  const fnoPositionalFills: DhanTrade[] = [];
  const deliveryFills: DhanTrade[] = [];

  for (const t of trades) {
    if (!t.istDate || t.tradedQuantity <= 0) {
      skippedCount++;
      continue;
    }
    if (t.productType.toUpperCase() === 'INTRADAY') {
      intradayFills.push(t);
    } else if (isFnoSegment(t.exchangeSegment)) {
      fnoPositionalFills.push(t);
    } else {
      deliveryFills.push(t);
    }
  }

  // Case B: Intraday (equity or F&O) grouped by (istDate, securityId)
  const intradayGroups = new Map<string, DhanTrade[]>();
  for (const t of intradayFills) {
    const key = `${t.istDate}:${t.securityId}`;
    const list = intradayGroups.get(key) ?? [];
    list.push(t);
    intradayGroups.set(key, list);
  }
  for (const group of intradayGroups.values()) {
    const sample = group[0]!;
    const date = sample.istDate!;
    const buys = group.filter((t) => t.transactionType.toUpperCase() === 'BUY');
    const sells = group.filter((t) => t.transactionType.toUpperCase() === 'SELL');
    const buyQty = buys.reduce((s, t) => s.plus(t.tradedQuantity), new Decimal(0));
    const sellQty = sells.reduce((s, t) => s.plus(t.tradedQuantity), new Decimal(0));

    if (buyQty.gt(0) && buyQty.eq(sellQty)) {
      const orderIds = [...new Set(group.map((g) => g.orderId))].join(', ');
      rows.push(
        buildIntradayRow(
          clientId,
          `${clientId}:intraday:${date}:${sample.securityId}`,
          date,
          buys,
          sells,
          mode,
          `Dhan intraday (${orderIds})`,
        ),
      );
    } else {
      skippedCount += group.length;
      warnings.push(
        `Skipped open intraday position for ${tradeDisplaySymbol(sample)} on ${date} (buy ${buyQty.toFixed()} vs sell ${sellQty.toFixed()}).`,
      );
    }
  }

  // Case C: Positional F&O grouped by securityId
  const fnoBySec = new Map<string, DhanTrade[]>();
  for (const t of fnoPositionalFills) {
    const list = fnoBySec.get(t.securityId) ?? [];
    list.push(t);
    fnoBySec.set(t.securityId, list);
  }
  for (const [secId, secFills] of fnoBySec) {
    const sample = secFills[0]!;
    const symKey = tradeDisplaySymbol(sample).toUpperCase();
    let held = existingHeldBySymbol.get(symKey) ?? new Decimal(0);

    // Group by istDate to detect same-day F&O round-trips with 0 prior held
    const byDate = new Map<IsoDate, DhanTrade[]>();
    for (const f of secFills) {
      const list = byDate.get(f.istDate!) ?? [];
      list.push(f);
      byDate.set(f.istDate!, list);
    }

    const sortedDates = [...byDate.keys()].sort();
    let openShort: {
      qty: Decimal;
      fills: DhanTrade[];
      openDate: IsoDate;
    } | null = null;

    for (const date of sortedDates) {
      const dayFills = byDate.get(date)!;
      const dayBuys = dayFills.filter((t) => t.transactionType.toUpperCase() === 'BUY');
      const daySells = dayFills.filter((t) => t.transactionType.toUpperCase() === 'SELL');
      const buyQty = dayBuys.reduce((s, t) => s.plus(t.tradedQuantity), new Decimal(0));
      const sellQty = daySells.reduce((s, t) => s.plus(t.tradedQuantity), new Decimal(0));

      if (held.eq(0) && !openShort && buyQty.gt(0) && buyQty.eq(sellQty)) {
        const orderIds = [...new Set(dayFills.map((f) => f.orderId))].join(', ');
        rows.push(
          buildIntradayRow(
            clientId,
            `${clientId}:fno-day:${date}:${secId}`,
            date,
            dayBuys,
            daySells,
            mode,
            `Dhan F&O day round-trip (${orderIds})`,
          ),
        );
        continue;
      }

      const orders = aggregateByOrder(dayFills, mode);
      for (const ord of orders) {
        if (ord.side === 'BUY') {
          if (openShort && ord.qty.eq(openShort.qty)) {
            const coverFills = dayFills.filter((f) => f.orderId === ord.orderId);
            const allFills = [...openShort.fills, ...coverFills];
            const orderIds = [...new Set(allFills.map((f) => f.orderId))].join(', ');
            rows.push(
              buildIntradayRow(
                clientId,
                `${clientId}:fno-short:${date}:${secId}`,
                date,
                coverFills,
                openShort.fills,
                mode,
                `Dhan short F&O (${openShort.openDate} -> ${date}, ${orderIds})`,
              ),
            );
            openShort = null;
          } else {
            held = held.plus(ord.qty);
            rows.push({
              assetKeyTrade: ord.sampleTrade,
              date: ord.date,
              action: 'buy',
              units: ord.qty.toFixed(),
              price: ord.avgPrice.toFixed(),
              sellPrice: null,
              amount: toPaise(ord.valueRupees),
              fees: ord.feesPaise,
              note: `Dhan order ${ord.orderId}`,
              source: 'dhan',
              externalId: orderExternalId(clientId, ord.sampleTrade, ord.orderId),
              syncStatus: mode === 'eod' ? 'settled' : 'provisional',
              productType: ord.productType,
              exchangeSegment: ord.exchangeSegment,
            });
          }
        } else {
          // SELL
          if (held.gte(ord.qty)) {
            held = held.minus(ord.qty);
            rows.push({
              assetKeyTrade: ord.sampleTrade,
              date: ord.date,
              action: 'sell',
              units: ord.qty.toFixed(),
              price: ord.avgPrice.toFixed(),
              sellPrice: null,
              amount: toPaise(ord.valueRupees),
              fees: ord.feesPaise,
              note: `Dhan order ${ord.orderId}`,
              source: 'dhan',
              externalId: orderExternalId(clientId, ord.sampleTrade, ord.orderId),
              syncStatus: mode === 'eod' ? 'settled' : 'provisional',
              productType: ord.productType,
              exchangeSegment: ord.exchangeSegment,
            });
          } else {
            // Short-first F&O open leg: defer until covered
            const sellFills = dayFills.filter((f) => f.orderId === ord.orderId);
            if (!openShort) {
              openShort = { qty: ord.qty, fills: sellFills, openDate: ord.date };
            } else {
              openShort.qty = openShort.qty.plus(ord.qty);
              openShort.fills.push(...sellFills);
            }
          }
        }
      }
    }

    if (openShort) {
      skippedCount += openShort.fills.length;
      warnings.push(
        `Open overnight short F&O ${tradeDisplaySymbol(sample)} (qty ${openShort.qty.toFixed()}) deferred until closed.`,
      );
    }
  }

  // Case A: Delivery Equity/ETF (CNC / MTF) -> pair same-day buy+sell into `intraday`,
  // and emit unpaired orders 1 row per `orderId`.
  const deliveryOrders = aggregateByOrder(deliveryFills, mode);
  const deliveryByDaySec = new Map<string, OrderAgg[]>();
  for (const ord of deliveryOrders) {
    const key = `${ord.date}:${ord.sampleTrade.securityId}`;
    const list = deliveryByDaySec.get(key) ?? [];
    list.push(ord);
    deliveryByDaySec.set(key, list);
  }
  for (const dayOrders of deliveryByDaySec.values()) {
    rows.push(...mapDeliveryDayOrders(clientId, dayOrders, mode));
  }

  return { rows, warnings, skippedCount };
}

type OrderSlice = {
  ord: OrderAgg;
  qty: Decimal;
  valueRupees: Decimal;
  feesPaise: Paise;
  usdValue: Decimal;
  usdFeesRaw: Decimal;
};

function orderToSlice(ord: OrderAgg, takeQty?: Decimal): OrderSlice {
  if (!takeQty || takeQty.eq(ord.qty)) {
    return {
      ord,
      qty: ord.qty,
      valueRupees: ord.valueRupees,
      feesPaise: ord.feesPaise,
      usdValue: ord.usdValue,
      usdFeesRaw: ord.usdFeesRaw,
    };
  }
  const ratio = takeQty.div(ord.qty);
  return {
    ord,
    qty: takeQty,
    valueRupees: ord.valueRupees.times(ratio),
    feesPaise: Math.round(ord.feesPaise * ratio.toNumber()),
    usdValue: ord.usdValue.times(ratio),
    usdFeesRaw: ord.usdFeesRaw.times(ratio),
  };
}

function deliveryNote(s: OrderSlice): string {
  const t = s.ord.sampleTrade;
  if (!isUsExchangeSegment(t.exchangeSegment) || !t.fxRate) {
    return `Dhan ${s.ord.productType} order ${s.ord.orderId}`;
  }
  const fx = new Decimal(t.fxRate);
  const valueUsd = s.valueRupees.div(fx);
  const feesUsd = new Decimal(s.feesPaise).div(100).div(fx);
  const netUsd = s.ord.side === 'BUY' ? valueUsd.plus(feesUsd) : valueUsd.minus(feesUsd);
  const avgUsd = s.valueRupees.div(s.qty).div(fx);
  return `Dhan US order ${s.ord.orderId}. $${avgUsd
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    .toFixed(2)}/unit, $${netUsd
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    .toFixed(2)} net at ${t.fxRate}`;
}

const toCents = (usd: Decimal): number =>
  usd.times(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();

function toDeliveryRow(clientId: string, s: OrderSlice, mode: SyncMode): MappedInvestmentTxn {
  const avgPrice = s.valueRupees.div(s.qty).toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
  const isUs = isUsExchangeSegment(s.ord.exchangeSegment) && s.ord.sampleTrade.usdPrice != null;
  return {
    assetKeyTrade: s.ord.sampleTrade,
    date: s.ord.date,
    action: s.ord.side === 'BUY' ? 'buy' : 'sell',
    units: s.qty.toFixed(),
    price: avgPrice.toFixed(),
    sellPrice: null,
    amount: toPaise(s.valueRupees),
    fees: s.feesPaise,
    note: deliveryNote(s),
    source: 'dhan',
    externalId: orderExternalId(clientId, s.ord.sampleTrade, s.ord.orderId),
    syncStatus: mode === 'eod' ? 'settled' : 'provisional',
    productType: s.ord.productType,
    exchangeSegment: s.ord.exchangeSegment,
    fxRate: isUs ? (s.ord.sampleTrade.fxRate ?? null) : null,
    usdPrice: isUs
      ? s.usdValue.div(s.qty).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed()
      : null,
    usdAmount: isUs ? toCents(s.usdValue) : null,
    usdFees: isUs ? (mode === 'live' ? 0 : toCents(s.usdFeesRaw)) : null,
  };
}

function mapDeliveryDayOrders(
  clientId: string,
  dayOrders: readonly OrderAgg[],
  mode: SyncMode,
): MappedInvestmentTxn[] {
  const buys = dayOrders.filter((o) => o.side === 'BUY').map((o) => orderToSlice(o));
  const sells = dayOrders.filter((o) => o.side === 'SELL').map((o) => orderToSlice(o));

  if (buys.length === 0 || sells.length === 0) {
    return dayOrders.map((o) => toDeliveryRow(clientId, orderToSlice(o), mode));
  }

  const pairedBuys: OrderSlice[] = [];
  const pairedSells: OrderSlice[] = [];
  const usedBuyIdx = new Set<number>();
  const usedSellIdx = new Set<number>();

  // First pair exact-quantity opposite-side orders so unrelated delivery orders keep their original orderId/price/fees.
  for (let bi = 0; bi < buys.length; bi++) {
    const b = buys[bi]!;
    const si = sells.findIndex((s, idx) => !usedSellIdx.has(idx) && s.qty.eq(b.qty));
    if (si !== -1) {
      usedBuyIdx.add(bi);
      usedSellIdx.add(si);
      pairedBuys.push(b);
      pairedSells.push(sells[si]!);
    }
  }

  let remBuys = buys.filter((_, i) => !usedBuyIdx.has(i));
  let remSells = sells.filter((_, i) => !usedSellIdx.has(i));

  // Pair any remaining overlapping buy/sell quantities FIFO.
  const remBuyQty = remBuys.reduce((s, x) => s.plus(x.qty), new Decimal(0));
  const remSellQty = remSells.reduce((s, x) => s.plus(x.qty), new Decimal(0));
  const toPair = Decimal.min(remBuyQty, remSellQty);

  const consumeFrom = (list: OrderSlice[], targetQty: Decimal, outPaired: OrderSlice[]): OrderSlice[] => {
    let rem = targetQty;
    const leftover: OrderSlice[] = [];
    for (const s of list) {
      if (rem.lte(0)) {
        leftover.push(s);
        continue;
      }
      if (s.qty.lte(rem)) {
        outPaired.push(s);
        rem = rem.minus(s.qty);
      } else {
        const pairedSlice = orderToSlice(s.ord, rem);
        outPaired.push(pairedSlice);
        leftover.push({
          ord: s.ord,
          qty: s.qty.minus(rem),
          valueRupees: s.valueRupees.minus(pairedSlice.valueRupees),
          feesPaise: s.feesPaise - pairedSlice.feesPaise,
          usdValue: s.usdValue.minus(pairedSlice.usdValue),
          usdFeesRaw: s.usdFeesRaw.minus(pairedSlice.usdFeesRaw),
        });
        rem = new Decimal(0);
      }
    }
    return leftover;
  };

  if (toPair.gt(0)) {
    remBuys = consumeFrom(remBuys, toPair, pairedBuys);
    remSells = consumeFrom(remSells, toPair, pairedSells);
  }

  const out: MappedInvestmentTxn[] = [];
  if (pairedBuys.length > 0 && pairedSells.length > 0) {
    const sample = pairedBuys[0]!.ord.sampleTrade;
    const date = pairedBuys[0]!.ord.date;
    const secId = sample.securityId;
    const buyQty = pairedBuys.reduce((s, x) => s.plus(x.qty), new Decimal(0));
    const buyVal = pairedBuys.reduce((s, x) => s.plus(x.valueRupees), new Decimal(0));
    const sellQty = pairedSells.reduce((s, x) => s.plus(x.qty), new Decimal(0));
    const sellVal = pairedSells.reduce((s, x) => s.plus(x.valueRupees), new Decimal(0));
    const totalFees = [...pairedBuys, ...pairedSells].reduce((s, x) => s + x.feesPaise, 0);
    const orderIds = [...new Set([...pairedBuys, ...pairedSells].map((x) => x.ord.orderId))].join(', ');

    out.push({
      assetKeyTrade: sample,
      date,
      action: 'intraday',
      units: buyQty.toFixed(),
      price: buyVal.div(buyQty).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed(),
      sellPrice: sellVal.div(sellQty).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed(),
      amount: toPaise(sellVal.minus(buyVal)),
      fees: totalFees,
      note: `Dhan same-day intraday (${orderIds})`,
      source: 'dhan',
      externalId: `${clientId}:${
        isUsExchangeSegment(sample.exchangeSegment) ? 'us:' : ''
      }cnc-intraday:${date}:${secId}`,
      syncStatus: mode === 'eod' ? 'settled' : 'provisional',
      productType: pairedBuys[0]!.ord.productType,
      exchangeSegment: pairedBuys[0]!.ord.exchangeSegment,
    });
  }

  for (const b of remBuys) out.push(toDeliveryRow(clientId, b, mode));
  for (const s of remSells) out.push(toDeliveryRow(clientId, s, mode));
  return out;
}

/**
 * Compute running held units for an asset's existing non-provisional transactions
 * so incoming `sell` orders can be validated against OversellError before committing.
 */
export function computeExistingHeldUnits(
  txns: readonly Pick<InvestmentTransaction, 'action' | 'units' | 'splitFrom' | 'splitTo' | 'externalId'>[],
  incomingExternalIds: ReadonlySet<string>,
): Decimal {
  let held = new Decimal(0);
  for (const t of txns) {
    if (t.externalId && incomingExternalIds.has(t.externalId)) continue;
    const u = new Decimal(t.units ?? 0);
    if (t.action === 'buy') held = held.plus(u);
    else if (t.action === 'sell') held = held.minus(u);
    else if (t.action === 'split' && t.splitFrom && t.splitTo) {
      held = held.times(t.splitTo).div(t.splitFrom);
    }
  }
  return held;
}
