import { describe, expect, it } from 'vitest';
import { GROUPS, type GroupKey } from '@/lib/domain/assets';
import { buildPortfolio, type PortfolioData } from '@/lib/domain/portfolio';
import { investedChanges, returnDates, returnSeries } from '@/lib/domain/returns';

function referenceReturnSeries(data: PortfolioData, to: string, from: string | null) {
  const first = data.txns.reduce<string | null>(
    (earliest, txn) => (earliest === null || txn.date < earliest ? txn.date : earliest),
    null,
  );
  if (!first || first > to) return [];
  const atStart = from ? buildPortfolio(data, from) : [];
  const startValues = new Map(atStart.map((row) => [row.asset.id, row.value]));
  const startBooked = new Map(atStart.map((row) => [row.asset.id, row.holding.realised]));
  const startIncome = new Map(atStart.map((row) => [row.asset.id, row.holding.income]));

  return returnDates(first, to, from).map((date) => {
    const groups: Partial<Record<GroupKey, { gain: number; paidIn: number; start: number }>> = {};
    let value = 0;
    let invested = 0;
    let added = 0;
    let booked = 0;
    let income = 0;
    for (const row of buildPortfolio(data, date)) {
      booked += row.holding.realised - (startBooked.get(row.asset.id) ?? 0);
      income += row.holding.income - (startIncome.get(row.asset.id) ?? 0);
      const startValue = startValues.get(row.asset.id) ?? 0;
      const flows = row.holding.flows.filter((flow) => !from || flow.date > from);
      const paidIn = flows.reduce((sum, flow) => sum + Math.max(0, -flow.amount), 0);
      const net = flows.reduce((sum, flow) => sum + flow.amount, 0);
      const gain = row.value - startValue + net;
      added -= net;
      const total = groups[row.group] ?? { gain: 0, paidIn: 0, start: 0 };
      total.gain += gain;
      total.paidIn += paidIn;
      total.start += startValue;
      groups[row.group] = total;
      value += row.value;
      if (!row.sold) invested += row.holding.cost;
    }
    const active = GROUPS.flatMap(({ key }) => (groups[key] ? [groups[key]] : []));
    const total = active.reduce(
      (sum, group) => ({
        gain: sum.gain + group.gain,
        paidIn: sum.paidIn + group.paidIn,
        start: sum.start + group.start,
      }),
      { gain: 0, paidIn: 0, start: 0 },
    );
    const percent = (group: typeof total) =>
      group.start + group.paidIn > 0 ? group.gain / (group.start + group.paidIn) : null;
    return {
      date,
      portfolio: percent(total),
      capital: total.start + total.paidIn,
      value,
      invested,
      gain: total.gain,
      added,
      booked,
      income,
      groups: Object.fromEntries(
        GROUPS.flatMap(({ key }) => (groups[key] ? [[key, percent(groups[key])]] : [])),
      ),
    };
  });
}

describe('returnSeries incremental sweep parity', () => {
  it('matches buildPortfolio-per-date across buys, sells, splits, FDs, manual valuations and missing prices', () => {
    const data: PortfolioData = {
      assets: [
        {
          id: 1,
          profileId: 1,
          name: 'Equity Fund',
          type: 'mutual_fund',
          assetClass: 'equity',
          taxCategory: null,
          valuation: 'units',
          symbol: null,
          currency: 'INR',
          accountRef: null,
          interestRate: null,
          compounding: null,
          startDate: null,
          maturityDate: null,
          navStartDate: null,
          note: null,
          archived: 0,
          createdAt: '',
          updatedAt: '',
        },
        {
          id: 2,
          profileId: 1,
          name: 'Split Stock',
          type: 'stock',
          assetClass: 'equity',
          taxCategory: null,
          valuation: 'units',
          symbol: null,
          currency: 'INR',
          accountRef: null,
          interestRate: null,
          compounding: null,
          startDate: null,
          maturityDate: null,
          navStartDate: null,
          note: null,
          archived: 0,
          createdAt: '',
          updatedAt: '',
        },
        {
          id: 3,
          profileId: 1,
          name: 'Bank FD',
          type: 'fixed_deposit',
          assetClass: 'debt',
          taxCategory: null,
          valuation: 'fd',
          symbol: null,
          currency: 'INR',
          accountRef: null,
          interestRate: '7.10',
          compounding: 'quarterly',
          startDate: '2024-01-10',
          maturityDate: null,
          navStartDate: null,
          note: null,
          archived: 0,
          createdAt: '',
          updatedAt: '',
        },
        {
          id: 4,
          profileId: 1,
          name: 'PPF Account',
          type: 'ppf',
          assetClass: 'debt',
          taxCategory: null,
          valuation: 'manual',
          symbol: null,
          currency: 'INR',
          accountRef: null,
          interestRate: null,
          compounding: null,
          startDate: '2024-01-01',
          maturityDate: null,
          navStartDate: null,
          note: null,
          archived: 0,
          createdAt: '',
          updatedAt: '',
        },
      ],
      txns: [
        { id: 1, assetId: 1, date: '2024-01-05', action: 'buy', units: '100', price: '50', amount: 500000, fees: 2000, splitFrom: null, splitTo: null },
        { id: 2, assetId: 1, date: '2024-06-15', action: 'buy', units: '50', price: '62', amount: 310000, fees: 1000, splitFrom: null, splitTo: null },
        { id: 3, assetId: 1, date: '2025-02-10', action: 'sell', units: '60', price: '70', amount: 420000, fees: 1500, splitFrom: null, splitTo: null },
        { id: 4, assetId: 2, date: '2024-02-01', action: 'buy', units: '10', price: '500', amount: 500000, fees: 0, splitFrom: null, splitTo: null },
        { id: 5, assetId: 2, date: '2024-09-01', action: 'split', units: null, price: null, amount: null, fees: 0, splitFrom: 1, splitTo: 5 },
        { id: 6, assetId: 2, date: '2025-05-01', action: 'dividend', units: null, price: null, amount: 2500, fees: 0, splitFrom: null, splitTo: null },
        { id: 7, assetId: 3, date: '2024-01-10', action: 'deposit', units: null, price: null, amount: 10000000, fees: 0, splitFrom: null, splitTo: null },
        { id: 8, assetId: 4, date: '2024-03-20', action: 'deposit', units: null, price: null, amount: 1500000, fees: 0, splitFrom: null, splitTo: null },
        { id: 9, assetId: 4, date: '2025-04-05', action: 'deposit', units: null, price: null, amount: 1500000, fees: 0, splitFrom: null, splitTo: null },
      ],
      prices: [
        { assetId: 1, date: '2024-03-01', price: '55' },
        { assetId: 1, date: '2025-01-01', price: '68' },
        { assetId: 1, date: '2025-12-01', price: '74' },
        { assetId: 2, date: '2024-08-01', price: '540' },
        { assetId: 2, date: '2024-09-01', price: '110' },
        { assetId: 2, date: '2025-12-01', price: '130' },
      ],
      valuations: [
        { assetId: 4, date: '2025-03-31', value: 1610000 },
        { assetId: 4, date: '2026-03-31', value: 3320000 },
      ],
    };

    expect(returnSeries(data, '2026-04-01', null)).toEqual(referenceReturnSeries(data, '2026-04-01', null));
    expect(returnSeries(data, '2026-04-01', '2024-07-01')).toEqual(
      referenceReturnSeries(data, '2026-04-01', '2024-07-01'),
    );

    const points = returnSeries(data, '2026-04-01', null);
    const reasons = investedChanges(data, points.map((point) => point.date));
    expect(points.length).toBeGreaterThan(700);
    expect(reasons).toHaveLength(points.length);
    expect(reasons[0]).toEqual([]);
    for (let index = 1; index < points.length; index++) {
      expect(reasons[index]!.reduce((sum, change) => sum + change.amount, 0))
        .toBe(points[index]!.invested - points[index - 1]!.invested);
    }
    const on = (date: string) => reasons[points.findIndex((point) => point.date === date)]!;
    expect(on('2024-06-15')).toEqual([{ asset: 'Equity Fund', action: 'buy', amount: 311000 }]);
    expect(on('2025-02-10')).toEqual([{ asset: 'Equity Fund', action: 'sell', amount: -325200 }]);
    expect(on('2025-04-05')).toEqual([{ asset: 'PPF Account', action: 'deposit', amount: 1500000 }]);
    expect(on('2024-09-01')).toEqual([]);
  });
});
