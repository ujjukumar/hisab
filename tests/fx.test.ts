import { describe, expect, it } from 'vitest';
import { accountBalance } from '../lib/domain/balances';
import {
  createFxLookup,
  fxForDate,
  impliedFxRate,
  paiseToUsdCents,
  poolRate,
  usdCentsToPaise,
  usdPoolRate,
  type PoolAccount,
  type PoolFlow,
} from '../lib/domain/fx';

const inr: PoolAccount = { id: 1, currency: 'INR', openingBalance: 0, openingDate: '2026-11-09' };
const usa: PoolAccount = { id: 14, currency: 'USD', openingBalance: 0, openingDate: '2026-11-09' };

const flow = (p: Partial<PoolFlow> & Pick<PoolFlow, 'id' | 'date' | 'type' | 'amount'>): PoolFlow => ({
  toAmount: null,
  fxRate: null,
  accountId: null,
  toAccountId: null,
  ...p,
});

describe('fx conversions', () => {
  it('converts cents and paise at the same rate', () => {
    expect(usdCentsToPaise(100, '93.246169')).toBe(9325);
    expect(paiseToUsdCents(9325, '93.246169')).toBe(100);
    expect(impliedFxRate('INR', 37871045, 400000)).toBe('94.677613');
    expect(impliedFxRate('USD', 400000, 37871045)).toBe('94.677613');
  });

  it('uses the latest earlier rate, else the earliest', () => {
    const rates = new Map([
      ['2026-12-21', '92.303'],
      ['2026-11-11', '94.6'],
    ] as const);
    expect(fxForDate(rates, '2026-12-25')).toBe('92.303');
    expect(fxForDate(rates, '2026-11-01')).toBe('94.6');
    expect(fxForDate(new Map(), '2026-11-01')).toBeNull();

    const lookup = createFxLookup(rates);
    const strict = createFxLookup(rates, false);
    expect(lookup('2026-12-25')).toBe('92.303');
    expect(lookup('2026-11-11')).toBe('94.6');
    expect(lookup('2026-11-01')).toBe('94.6');
    expect(strict('2026-11-01')).toBeNull();
    expect(createFxLookup(new Map())('2026-11-01')).toBeNull();
  });
});

describe('usd cost pool', () => {
  const flows: PoolFlow[] = [
    flow({ id: 1, date: '2026-11-11', type: 'transfer', amount: 37871045, toAmount: 400000, accountId: 1, toAccountId: 14 }),
    flow({ id: 2, date: '2026-11-23', type: 'transfer', amount: 132643, accountId: 14 }),
    flow({ id: 4, date: '2026-11-25', type: 'transfer', amount: 65611, accountId: 14 }),
    flow({ id: 5, date: '2026-12-04', type: 'transfer', amount: 67182, accountId: 14 }),
    flow({ id: 6, date: '2026-12-09', type: 'transfer', amount: 65991, accountId: 14 }),
    flow({ id: 7, date: '2026-12-10', type: 'transfer', amount: 65030, accountId: 14 }),
    flow({ id: 3, date: '2026-12-17', type: 'transfer', amount: 58740010, toAmount: 630000, accountId: 1, toAccountId: 14 }),
  ];

  it('averages transfers in and keeps the average when money leaves', () => {
    expect(usdPoolRate(usa, [inr, usa], flows)).toBe('93.246162');
  });

  it('falls back when the pool is empty', () => {
    expect(usdPoolRate(usa, [inr, usa], [], '92.303')).toBe('92.303');
    expect(poolRate({ usdCents: 0, inrPaise: 500 })).toBeNull();
  });
});

describe('cross-currency balances', () => {
  it('credits the destination with toAmount, not the source amount', () => {
    const flows = [
      flow({ id: 1, date: '2026-11-11', type: 'transfer', amount: 37871045, toAmount: 400000, accountId: 1, toAccountId: 14 }),
    ];
    expect(accountBalance(usa, flows, '2026-11-11')).toBe(400000);
    expect(accountBalance(inr, flows, '2026-11-11')).toBe(-37871045);
  });
});
