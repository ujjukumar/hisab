import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { parseUsScripMasterCsv, type DhanUsInstrument } from '../lib/brokers/dhan/instruments';
import { mapDhanTrades } from '../lib/brokers/dhan/mapper';
import { normalizeUsTrades } from '../lib/brokers/dhan/usTrades';
import type { DhanGlobalTrade } from '../lib/brokers/dhan/client';

const csv = [
  'EXCHANGE,SEGMENT,SCRIP_CODE,ISIN_CODE,SYMBOL,SYMBOL_NAME,EXCH_SYMBOL,CUSTOM_SYMBOL,TRADING_SYMBOL,FRACTION,CUSTOM_EXCH,INSTRUMENT_NAME',
  'INX,E,10000001,US0000000001,TESTX,TEST ETF INC,TESTX,Test ETF,Test ETF,true,NASDAQ,EQUITY',
  'INX,E,10000002,US0000000002,OTHR,OTHER CORP,OTHR,Other Corp,Other Corp,false,NYSE,EQUITY',
].join('\n');

function usTrade(overrides: Partial<DhanGlobalTrade>): DhanGlobalTrade {
  return {
    orderId: 'O1',
    transactionType: 'BUY',
    exchangeSegment: 'INX_EQ',
    productType: 'CNC',
    tradingSymbol: 'Test ETF',
    securityId: '10000001',
    tradedQuantity: 2.5,
    tradedPrice: 100,
    tradeDate: '2026-12-21',
    brokerage: 0.25,
    otherCharges: 0.05,
    ...overrides,
  };
}

const instruments = new Map<string, DhanUsInstrument>(
  parseUsScripMasterCsv(csv).map((item) => [item.securityId, item]),
);
const fxRates = new Map([
  ['2026-12-18', '92.2951'],
  ['2026-12-21', '92.303'],
]);

describe('Dhan US (Global Stocks) trades', () => {
  it('parses the US scrip master into security ID → ticker and display name', () => {
    expect(instruments.get('10000001')).toEqual({
      securityId: '10000001',
      symbol: 'TESTX',
      name: 'Test ETF',
      exchange: 'NASDAQ',
    });
  });

  it('converts a USD buy to rupees at the trade-date rate and maps it once', () => {
    const { trades, warnings } = normalizeUsTrades([usTrade({})], instruments, fxRates);
    expect(warnings).toEqual([]);
    expect(trades).toHaveLength(1);
    expect(trades[0]?.tradingSymbol).toBe('TESTX');
    expect(trades[0]?.customSymbol).toBe('TESTX');
    expect(trades[0]?.displayName).toBe('Test ETF');
    expect(trades[0]?.istDate).toBe('2026-12-21');
    expect(trades[0]?.fxRate).toBe('92.303');
    expect(trades[0]?.tradedPrice).toBe(9230.3);
    expect(trades[0]?.brokerageCharges).toBe(27.6909);

    const mapped = mapDhanTrades('sample', trades, 'eod');
    expect(mapped.warnings).toEqual([]);
    expect(mapped.rows).toHaveLength(1);
    const row = mapped.rows[0]!;
    expect(row).toMatchObject({
      date: '2026-12-21',
      action: 'buy',
      units: '2.5',
      price: '9230.3',
      amount: 2307575,
      fees: 2769,
      source: 'dhan',
      externalId: 'sample:us:order:O1',
      exchangeSegment: 'INX_EQ',
      syncStatus: 'settled',
      note: 'Dhan US order O1. $100.00/unit, $250.30 net at 92.303',
    });
  });

  it('uses the previous rate on a day without one and subtracts fees from a sale net', () => {
    const { trades, warnings } = normalizeUsTrades(
      [
        usTrade({
          orderId: 'O2',
          transactionType: 'SELL',
          tradedQuantity: 1,
          tradedPrice: 110,
          tradeDate: '2026-12-20',
          brokerage: 0.2,
          otherCharges: 0,
        }),
      ],
      instruments,
      fxRates,
    );
    expect(warnings).toEqual([]);
    const row = mapDhanTrades('sample', trades, 'eod').rows[0]!;
    expect(row.action).toBe('sell');
    expect(row.note).toBe('Dhan US order O2. $110.00/unit, $109.80 net at 92.2951');
  });

  it('skips an unknown security or missing rate with a warning', () => {
    const result = normalizeUsTrades(
      [
        usTrade({ orderId: 'O3', securityId: '999' }),
        usTrade({ orderId: 'O4', tradeDate: '2026-12-01' }),
      ],
      instruments,
      fxRates,
    );
    expect(result.trades).toEqual([]);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toContain('unknown security ID 999');
    expect(result.warnings[1]).toContain('no USD/INR rate for 2026-12-01');
  });
});
