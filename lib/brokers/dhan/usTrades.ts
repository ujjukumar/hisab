import { Decimal } from 'decimal.js';
import { isValidDate, type IsoDate } from '@/lib/domain/dates';
import { fxOnOrBefore } from '@/lib/domain/priceFeeds';
import type { DhanGlobalTrade, DhanTrade } from './client';
import type { DhanUsInstrument } from './instruments';

export function isUsExchangeSegment(segment: string): boolean {
  return segment.trim().toUpperCase().startsWith('INX');
}

/**
 * Turn Dhan Global Stocks (US) trades into the Indian trade shape the mapper expects,
 * converting USD prices and charges to rupees at the trade date's USD/INR rate.
 * Trades whose security or rate is unknown are skipped with a warning.
 */
export function normalizeUsTrades(
  trades: readonly DhanGlobalTrade[],
  instruments: ReadonlyMap<string, DhanUsInstrument>,
  fxRates: ReadonlyMap<IsoDate, string>,
): { trades: DhanTrade[]; warnings: string[] } {
  const out: DhanTrade[] = [];
  const warnings: string[] = [];

  for (const t of trades) {
    const date = (t.tradeDate ?? '').trim();
    if (!isValidDate(date)) {
      warnings.push(`Skipped US trade ${t.orderId}: no trade date.`);
      continue;
    }
    const instrument = instruments.get(t.securityId);
    if (!instrument) {
      warnings.push(`Skipped US trade ${t.orderId}: unknown security ID ${t.securityId}.`);
      continue;
    }
    const fx = fxOnOrBefore(fxRates, date);
    if (!fx) {
      warnings.push(`Skipped US trade ${t.orderId}: no USD/INR rate for ${date}.`);
      continue;
    }
    const qty = Number(t.tradedQuantity);
    const usdPrice = Number(t.tradedPrice);
    if (!Number.isFinite(qty) || qty <= 0 || !Number.isFinite(usdPrice) || usdPrice <= 0) {
      warnings.push(`Skipped US trade ${t.orderId}: invalid quantity or price.`);
      continue;
    }

    const fxDec = new Decimal(fx);
    const inrPrice = new Decimal(usdPrice).times(fxDec).toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
    const rawFees =
      Math.max(0, Number(t.brokerage) || 0) + Math.max(0, Number(t.otherCharges) || 0);
    const feesInr = new Decimal(rawFees).times(fxDec).toDecimalPlaces(6, Decimal.ROUND_HALF_UP);

    out.push({
      orderId: t.orderId,
      transactionType: t.transactionType.toUpperCase(),
      exchangeSegment: 'INX_EQ',
      productType: 'CNC',
      tradingSymbol: instrument.symbol,
      customSymbol: instrument.symbol,
      securityId: t.securityId,
      isin: null,
      tradedQuantity: qty,
      tradedPrice: inrPrice.toNumber(),
      brokerageCharges: feesInr.toNumber(),
      stt: 0,
      sebiTax: 0,
      serviceTax: 0,
      exchangeTransactionCharges: 0,
      stampDuty: 0,
      istDate: date,
      fxRate: fx,
      usdPrice,
      usdFees: rawFees,
      displayName: instrument.name,
    });
  }

  return { trades: out, warnings };
}
