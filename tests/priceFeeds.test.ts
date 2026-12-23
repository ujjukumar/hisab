import { describe, expect, it } from 'vitest';
import type { Asset } from '@/lib/db/schema';
import {
  feedAssets,
  fxOnOrBefore,
  hasPriceFeed,
  toInrPrice,
  usdPrice,
} from '@/lib/domain/priceFeeds';

function asset(overrides: Partial<Asset> & Pick<Asset, 'type' | 'valuation' | 'symbol'>): Asset {
  return {
    id: 1,
    profileId: 1,
    name: 'Test Asset',
    assetClass: 'equity',
    taxCategory: null,
    currency: 'INR',
    navStartDate: null,
    accountRef: null,
    interestRate: null,
    compounding: null,
    startDate: null,
    maturityDate: null,
    note: null,
    archived: 0,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

describe('hasPriceFeed and feedAssets', () => {
  it('recognises feed-backed ISIN holdings and rejects non-feed assets', () => {
    const mf = asset({ id: 1, type: 'mutual_fund', valuation: 'units', symbol: ' inf109k01z48 ', navStartDate: '2025-01-01' });
    const stock = asset({ id: 2, type: 'stock', valuation: 'units', symbol: 'INE721I01024' });
    const etf = asset({ id: 3, type: 'etf', valuation: 'units', symbol: 'INF769K01IC9' });
    const nvda = asset({ id: 4, type: 'stock', valuation: 'units', symbol: 'NVDA' });
    const voo = asset({ id: 5, type: 'etf', valuation: 'units', symbol: 'VOO' });
    const empty = asset({ id: 6, type: 'stock', valuation: 'units', symbol: null });
    const gold = asset({ id: 7, type: 'gold', valuation: 'units', symbol: 'INE000000001' });
    const bond = asset({ id: 8, type: 'bond', valuation: 'units', symbol: 'INE000000002' });
    const other = asset({ id: 9, type: 'other', valuation: 'units', symbol: 'INE000000003' });
    const epf = asset({ id: 10, type: 'epf', valuation: 'manual', symbol: null });
    const fd = asset({ id: 11, type: 'fixed_deposit', valuation: 'fd', symbol: null });

    expect(hasPriceFeed(mf)).toBe(true);
    expect(hasPriceFeed(stock)).toBe(true);
    expect(hasPriceFeed(etf)).toBe(true);
    expect(hasPriceFeed(nvda)).toBe(false);
    expect(hasPriceFeed(voo)).toBe(false);
    expect(hasPriceFeed(empty)).toBe(false);
    expect(hasPriceFeed(gold)).toBe(false);
    expect(hasPriceFeed(bond)).toBe(false);
    expect(hasPriceFeed(other)).toBe(false);
    expect(hasPriceFeed(epf)).toBe(false);
    expect(hasPriceFeed(fd)).toBe(false);

    expect(feedAssets([mf, stock, etf, nvda, voo, empty, gold, bond, other, epf, fd])).toEqual([
      { id: 1, isin: 'INF109K01Z48', feed: 'amfi', navStartDate: '2025-01-01' },
      { id: 2, isin: 'INE721I01024', feed: 'nse' },
      { id: 3, isin: 'INF769K01IC9', feed: 'nse' },
    ]);
  });

  it('prices USD stocks and ETFs by ticker, and rejects USD funds', () => {
    const stock = asset({ id: 1, type: 'stock', valuation: 'units', symbol: ' nvda ', currency: 'USD' });
    const etf = asset({ id: 2, type: 'etf', valuation: 'units', symbol: 'VOO', currency: 'USD' });
    const fund = asset({ id: 3, type: 'mutual_fund', valuation: 'units', symbol: 'INF109K01Z48', currency: 'USD' });
    const empty = asset({ id: 4, type: 'stock', valuation: 'units', symbol: null, currency: 'USD' });
    const gold = asset({ id: 5, type: 'gold', valuation: 'units', symbol: 'GOLD', currency: 'USD' });

    expect(hasPriceFeed(stock)).toBe(true);
    expect(hasPriceFeed(etf)).toBe(true);
    expect(hasPriceFeed(fund)).toBe(false);
    expect(hasPriceFeed(empty)).toBe(false);
    expect(hasPriceFeed(gold)).toBe(false);
    expect(feedAssets([stock, etf, fund, empty, gold])).toEqual([
      { id: 1, isin: 'NVDA', feed: 'us' },
      { id: 2, isin: 'VOO', feed: 'us' },
    ]);
  });

  it('converts a USD close to rupees with the day rate and back', () => {
    expect(toInrPrice('141.44', '92.3810')).toBe('13066.37');
    expect(usdPrice('13066.37', '92.3810')).toBe('141.44');
    expect(usdPrice('13066.37', null)).toBeNull();
    expect(usdPrice('13066.37', '0')).toBeNull();
  });

  it('uses the latest rate on or before a date', () => {
    const rates = new Map([
      ['2026-12-17', '92.0952'],
      ['2026-12-18', '92.2951'],
      ['2026-12-21', '92.3030'],
    ]);
    expect(fxOnOrBefore(rates, '2026-12-21')).toBe('92.3030');
    expect(fxOnOrBefore(rates, '2026-12-20')).toBe('92.2951');
    expect(fxOnOrBefore(rates, '2026-12-16')).toBeNull();
  });
});
