import { describe, expect, it } from 'vitest';
import {
  classifyDisposal,
  computeCapitalGains,
  EXEMPTION_112A_NEW,
  EXEMPTION_112A_OLD,
  inferAssetTaxCategory,
  type CapitalGainAsset,
  type CapitalGainTxn,
} from '@/lib/domain/capitalGains';
import { intradayAmount, unitsAmount } from '@/lib/domain/holdings';

let nextTxnId = 1;

function makeAsset(overrides: Partial<CapitalGainAsset> & { id: number; name: string }): CapitalGainAsset {
  return {
    type: 'stock',
    assetClass: 'equity',
    symbol: `INE00000000${overrides.id}`,
    currency: 'INR',
    accountRef: 'Zerodha',
    taxCategory: null,
    ...overrides,
  };
}

function trade(
  assetId: number,
  date: string,
  action: 'buy' | 'sell',
  units: string,
  price: string,
  feesRupees = 0,
  extra: Partial<CapitalGainTxn> = {},
): CapitalGainTxn {
  return {
    id: nextTxnId++,
    assetId,
    date,
    action,
    units,
    price,
    sellPrice: null,
    amount: unitsAmount(units, price),
    fees: Math.round(feesRupees * 100),
    splitFrom: null,
    splitTo: null,
    ...extra,
  };
}

function intradayTxn(
  assetId: number,
  date: string,
  units: string,
  buyPrice: string,
  sellPrice: string,
  feesRupees = 0,
  extra: Partial<CapitalGainTxn> = {},
): CapitalGainTxn {
  return {
    id: nextTxnId++,
    assetId,
    date,
    action: 'intraday',
    units,
    price: buyPrice,
    sellPrice,
    amount: intradayAmount(units, buyPrice, sellPrice),
    fees: Math.round(feesRupees * 100),
    splitFrom: null,
    splitTo: null,
    ...extra,
  };
}

describe('computeCapitalGains — FIFO lot matching', () => {
  it('matches sells against oldest lots first (unlike weighted average)', () => {
    const a = makeAsset({ id: 1, name: 'Acme Ltd' });
    const txns = [
      trade(1, '2024-01-10', 'buy', '10', '100', 10), // ₹1,000 + ₹10 fee
      trade(1, '2025-02-10', 'buy', '10', '200', 10), // ₹2,000 + ₹10 fee
      trade(1, '2025-04-15', 'sell', '15', '250', 30), // 10 from lot 1 (LTCG), 5 from lot 2 (STCG)
    ];

    const r = computeCapitalGains([a], txns, { from: '2025-04-01', to: '2026-03-31' });
    expect(r.realized).toHaveLength(2);

    const ltcg = r.realized.find((x) => x.gainType === 'ltcg')!;
    const stcg = r.realized.find((x) => x.gainType === 'stcg')!;

    // Lot 1: 10 units bought ₹1,000 + ₹10 fee, sold ₹2,500 − ₹20 fee share = ₹1,470 gain.
    expect(ltcg.buyDate).toBe('2024-01-10');
    expect(ltcg.units).toBe('10');
    expect(ltcg.buyValue).toBe(100000);
    expect(ltcg.sellValue).toBe(250000);
    expect(ltcg.fees).toBe(3000); // ₹10 buy + ₹20 sell
    expect(ltcg.gain).toBe(147000);

    // Lot 2: 5 units bought ₹1,000 + ₹5 fee, sold ₹1,250 − ₹10 fee = ₹235 gain.
    expect(stcg.buyDate).toBe('2025-02-10');
    expect(stcg.units).toBe('5');
    expect(stcg.buyValue).toBe(100000);
    expect(stcg.sellValue).toBe(125000);
    expect(stcg.fees).toBe(1500);
    expect(stcg.gain).toBe(23500);

    // Remaining open lot: 5 units from lot 2 at ₹1,000 + ₹5 fee.
    expect(r.openLots).toHaveLength(1);
    expect(r.openLots[0]!.units).toBe('5');
    expect(r.openLots[0]!.costValue).toBe(100000);
    expect(r.openLots[0]!.fees).toBe(500);
    expect(r.openLots[0]!.acquiredDate).toBe('2025-02-10');
  });

  it('conserves every paisa across fractional multi-lot splits', () => {
    const a = makeAsset({ id: 1, name: 'Split Fee Co' });
    const txns = [
      trade(1, '2025-01-01', 'buy', '3', '100', 0.01), // 1 paisa buy fee
      trade(1, '2025-02-01', 'sell', '1', '110', 0),
      trade(1, '2025-03-01', 'sell', '1', '110', 0),
      trade(1, '2025-04-01', 'sell', '1', '110', 0),
    ];

    const r = computeCapitalGains([a], txns);
    const totalFees = r.realized.reduce((s, x) => s + x.fees, 0);
    expect(totalFees).toBe(1);
    expect(r.openLots).toHaveLength(0);
    const totalGain = r.realized.reduce((s, x) => s + x.gain, 0);
    expect(totalGain).toBe(3000 - 1);
  });

  it('preserves original acquisition dates and cost across stock splits', () => {
    const a = makeAsset({ id: 1, name: 'SplitCo' });
    const txns: CapitalGainTxn[] = [
      trade(1, '2024-01-01', 'buy', '10', '500', 0),
      {
        id: nextTxnId++,
        assetId: 1,
        date: '2025-01-15',
        action: 'split',
        units: null,
        price: null,
        sellPrice: null,
        amount: null,
        fees: 0,
        splitFrom: 1,
        splitTo: 5,
      },
      trade(1, '2025-02-01', 'sell', '25', '120', 0), // 25 of 50 split shares -> half cost ₹2,500, proceeds ₹3,000, LTCG!
    ];

    const r = computeCapitalGains([a], txns);
    expect(r.realized).toHaveLength(1);
    expect(r.realized[0]!.gainType).toBe('ltcg');
    expect(r.realized[0]!.buyDate).toBe('2024-01-01');
    expect(r.realized[0]!.buyValue).toBe(250000);
    expect(r.realized[0]!.sellValue).toBe(300000);
    expect(r.realized[0]!.gain).toBe(50000);
    expect(r.openLots[0]!.units).toBe('25');
    expect(r.openLots[0]!.acquiredDate).toBe('2024-01-01');
    expect(r.openLots[0]!.costValue).toBe(250000);
  });

  it('handles bonus units at zero cost as their own FIFO lot', () => {
    const a = makeAsset({ id: 1, name: 'BonusCo' });
    const txns = [
      trade(1, '2023-01-01', 'buy', '10', '100', 0),
      trade(1, '2024-06-01', 'buy', '10', '0', 0), // bonus
      trade(1, '2025-01-01', 'sell', '15', '120', 0), // 10 LTCG @ ₹100 + 5 STCG @ ₹0
    ];

    const r = computeCapitalGains([a], txns);
    const ltcg = r.realized.find((x) => x.gainType === 'ltcg')!;
    const stcg = r.realized.find((x) => x.gainType === 'stcg')!;
    expect(ltcg.buyValue).toBe(100000);
    expect(ltcg.gain).toBe(20000);
    expect(stcg.buyValue).toBe(0);
    expect(stcg.sellValue).toBe(60000);
    expect(stcg.gain).toBe(60000);
  });

  it('records unmatched sells as warnings instead of crashing', () => {
    const a = makeAsset({ id: 1, name: 'MissingBuy' });
    const r = computeCapitalGains([a], [trade(1, '2025-06-01', 'sell', '5', '100', 10)]);
    expect(r.realized).toHaveLength(0);
    expect(r.unmatchedSells).toHaveLength(1);
    expect(r.unmatchedSells[0]!.units).toBe('5');
    expect(r.unmatchedSells[0]!.proceeds).toBe(50000);
  });
});

describe('computeCapitalGains — same-day intraday pairing', () => {
  it('pairs same-day buy and sell for same symbol on same platform as intraday even with prior holdings', () => {
    const a = makeAsset({ id: 1, name: 'DayTradeCo', accountRef: 'Dhan' });
    const txns = [
      trade(1, '2024-01-01', 'buy', '100', '50', 0), // prior long-term holding
      trade(1, '2025-05-10', 'buy', '10', '100', 5),
      trade(1, '2025-05-10', 'sell', '10', '108', 7),
    ];

    const r = computeCapitalGains([a], txns);
    expect(r.realized).toHaveLength(1);
    expect(r.realized[0]!.gainType).toBe('intraday');
    expect(r.realized[0]!.matchKind).toBe('paired_intraday');
    expect(r.realized[0]!.gain).toBe(8000 - 1200); // ₹80 − ₹12 fees = ₹68
    expect(r.realized[0]!.turnover).toBe(8000);
    // Prior holding of 100 units is completely untouched!
    expect(r.openLots).toHaveLength(1);
    expect(r.openLots[0]!.units).toBe('100');
    expect(r.openLots[0]!.acquiredDate).toBe('2024-01-01');
  });

  it('pairs only min(buy, sell) on partial overlap and sends excess to FIFO or open lots', () => {
    const a = makeAsset({ id: 1, name: 'PartialCo' });
    const txns = [
      trade(1, '2024-01-01', 'buy', '20', '50', 0),
      trade(1, '2025-05-10', 'buy', '10', '100', 0),
      trade(1, '2025-05-10', 'sell', '15', '120', 0), // 10 intraday + 5 FIFO from 2024-01-01
    ];

    const r = computeCapitalGains([a], txns);
    const idr = r.realized.find((x) => x.gainType === 'intraday')!;
    const ltcg = r.realized.find((x) => x.gainType === 'ltcg')!;
    expect(idr.units).toBe('10');
    expect(idr.gain).toBe(20000);
    expect(ltcg.units).toBe('5');
    expect(ltcg.buyValue).toBe(25000);
    expect(ltcg.sellValue).toBe(60000);
    expect(ltcg.gain).toBe(35000);
    expect(r.openLots[0]!.units).toBe('15');
  });

  it('pairs excess buy cleanly into an open FIFO lot for future days', () => {
    const a = makeAsset({ id: 1, name: 'BuyExcessCo' });
    const txns = [
      trade(1, '2025-05-10', 'buy', '15', '100', 0),
      trade(1, '2025-05-10', 'sell', '10', '95', 0), // loss ₹50 intraday, 5 units open lot
    ];

    const r = computeCapitalGains([a], txns);
    expect(r.realized).toHaveLength(1);
    expect(r.realized[0]!.gainType).toBe('intraday');
    expect(r.realized[0]!.gain).toBe(-5000);
    expect(r.realized[0]!.turnover).toBe(5000); // |−50| = ₹50 turnover!
    expect(r.openLots).toHaveLength(1);
    expect(r.openLots[0]!.units).toBe('5');
    expect(r.openLots[0]!.acquiredDate).toBe('2025-05-10');
  });

  it('does NOT pair same-day buy and sell across different platforms', () => {
    const zerodha = makeAsset({ id: 1, name: 'Rel', symbol: 'INE002A01018', accountRef: 'Zerodha' });
    const dhan = makeAsset({ id: 2, name: 'Rel', symbol: 'INE002A01018', accountRef: 'Dhan' });
    const txns = [
      trade(1, '2024-01-01', 'buy', '10', '2000', 0), // Zerodha long-term holding
      trade(1, '2025-05-10', 'sell', '10', '3000', 0), // Sell on Zerodha
      trade(2, '2025-05-10', 'buy', '10', '3010', 0), // Buy on Dhan same day
    ];

    const r = computeCapitalGains([zerodha, dhan], txns);
    expect(r.realized).toHaveLength(1);
    expect(r.realized[0]!.gainType).toBe('ltcg');
    expect(r.realized[0]!.matchKind).toBe('fifo');
    expect(r.realized[0]!.platformLabel).toBe('Zerodha');
    expect(r.realized[0]!.gain).toBe(1000000);
    expect(r.openLots).toHaveLength(1);
    expect(r.openLots[0]!.platformLabel).toBe('Dhan');
  });

  it('separates explicit platform column trades even on the same asset row', () => {
    const a = makeAsset({ id: 1, name: 'DualBroker', symbol: 'INE111A01011', accountRef: null });
    const txns = [
      trade(1, '2024-01-01', 'buy', '10', '100', 0, { platform: 'Zerodha' }),
      trade(1, '2025-05-10', 'sell', '10', '150', 0, { platform: 'Zerodha' }),
      trade(1, '2025-05-10', 'buy', '10', '155', 0, { platform: 'Dhan' }),
    ];

    const r = computeCapitalGains([a], txns);
    expect(r.realized).toHaveLength(1);
    expect(r.realized[0]!.gainType).toBe('ltcg');
    expect(r.openLots).toHaveLength(1);
    expect(r.openLots[0]!.platformLabel).toBe('Dhan');
  });

  it('pairs same-day trades even when split across multiple buys & sells using FIFO by id', () => {
    const a = makeAsset({ id: 1, name: 'MultiIntraday' });
    const txns = [
      trade(1, '2025-05-10', 'buy', '5', '100', 0),
      trade(1, '2025-05-10', 'buy', '5', '120', 0),
      trade(1, '2025-05-10', 'sell', '8', '130', 0),
    ];

    const r = computeCapitalGains([a], txns);
    expect(r.realized).toHaveLength(2);
    // First 5 paired against buy @ 100 -> +150; next 3 paired against buy @ 120 -> +30.
    expect(r.realized.reduce((s, x) => s + x.gain, 0)).toBe(18000);
    expect(r.realized.every((x) => x.matchKind === 'paired_intraday')).toBe(true);
    // Leftover 2 units @ 120 go into open lots.
    expect(r.openLots).toHaveLength(1);
    expect(r.openLots[0]!.units).toBe('2');
    expect(r.openLots[0]!.costValue).toBe(24000);
  });

  it('never double-counts explicit action=intraday rows alongside same-day delivery trades', () => {
    const a = makeAsset({ id: 1, name: 'ExplicitIntraday' });
    const txns = [
      intradayTxn(1, '2025-05-10', '10', '100', '110', 10),
      trade(1, '2025-05-10', 'buy', '5', '105', 0),
    ];

    const r = computeCapitalGains([a], txns);
    expect(r.realized).toHaveLength(1);
    expect(r.realized[0]!.matchKind).toBe('recorded_intraday');
    expect(r.realized[0]!.gain).toBe(10000 - 1000);
    expect(r.openLots).toHaveLength(1);
    expect(r.openLots[0]!.units).toBe('5');
  });

  it('respects provisional filter toggle', () => {
    const a = makeAsset({ id: 1, name: 'ProvCo' });
    const txns = [
      trade(1, '2025-01-01', 'buy', '10', '100', 0),
      trade(1, '2025-05-10', 'sell', '10', '120', 0, { syncStatus: 'provisional' }),
    ];

    expect(computeCapitalGains([a], txns, { includeProvisional: true }).totals.provisionalCount).toBe(1);
    expect(computeCapitalGains([a], txns, { includeProvisional: false }).realized).toHaveLength(0);
  });
});

describe('classifyDisposal & Indian tax rules', () => {
  it('applies exact month boundary including leap years', () => {
    expect(classifyDisposal('equity_listed', '2024-01-10', '2025-01-10').gainType).toBe('stcg');
    expect(classifyDisposal('equity_listed', '2024-01-10', '2025-01-11').gainType).toBe('ltcg');
    // Leap day: 2024-02-29 + 12 months clamps to 2025-02-28.
    expect(classifyDisposal('equity_listed', '2024-02-29', '2025-02-28').gainType).toBe('stcg');
    expect(classifyDisposal('equity_listed', '2024-02-29', '2025-03-01').gainType).toBe('ltcg');
  });

  it('splits FY 2024-25 rates at 23 Jul 2024', () => {
    expect(classifyDisposal('equity_listed', '2024-01-01', '2024-07-22').bucket).toBe('equity_stcg_15');
    expect(classifyDisposal('equity_listed', '2024-01-01', '2024-07-23').bucket).toBe('equity_stcg_20');
    expect(classifyDisposal('equity_listed', '2022-01-01', '2024-07-22').bucket).toBe('equity_ltcg_10');
    expect(classifyDisposal('equity_listed', '2022-01-01', '2024-07-23').bucket).toBe('equity_ltcg_12_5');
  });

  it('treats debt MFs bought on/after 1 Apr 2023 as STCG at slab rate (Sec 50AA)', () => {
    expect(classifyDisposal('debt_mf', '2023-04-01', '2026-06-01')).toEqual({
      gainType: 'stcg',
      bucket: 'slab_stcg',
    });
    expect(classifyDisposal('debt_mf', '2023-03-31', '2026-06-01')).toEqual({
      gainType: 'ltcg',
      bucket: 'other_ltcg_12_5',
    });
  });

  it('classifies gold ETF (>12m), physical gold (>24m) and foreign equity (>24m)', () => {
    expect(classifyDisposal('gold_etf', '2025-01-01', '2026-01-02').bucket).toBe('other_ltcg_12_5');
    expect(classifyDisposal('gold_physical', '2025-01-01', '2026-01-02').bucket).toBe('slab_stcg');
    expect(classifyDisposal('gold_physical', '2024-01-01', '2026-01-02').bucket).toBe('other_ltcg_12_5');
    expect(classifyDisposal('foreign_equity', '2024-01-01', '2026-01-02').bucket).toBe('other_ltcg_12_5');
  });
});

describe('computeCapitalGains — loss set-off, 112A exemption and estimated tax', () => {
  it('applies STCL to STCG then LTCG, keeps LTCL within LTCG, and applies ₹1.25L exemption', () => {
    const eq = makeAsset({ id: 1, name: 'Eq' });
    const txns = [
      // Equity LTCG ₹2,00,000
      trade(1, '2023-01-01', 'buy', '100', '1000', 0),
      trade(1, '2025-05-01', 'sell', '100', '3000', 0),
      // Equity STCL ₹50,000
      trade(1, '2025-06-01', 'buy', '100', '1000', 0),
      trade(1, '2025-07-01', 'sell', '100', '500', 0),
      // Intraday loss ₹10,000 (must NOT reduce capital gains)
      intradayTxn(1, '2025-08-01', '100', '500', '400', 0),
    ];

    const r = computeCapitalGains([eq], txns, {
      from: '2025-04-01',
      to: '2026-03-31',
      slabRatePct: 30,
    });
    // LTCG ₹2,00,000 − STCL ₹50,000 = ₹1,50,000 − ₹1,25,000 exemption = ₹25,000 taxable @ 12.5% = ₹3,125 + 4% cess (₹125) = ₹3,250.
    expect(r.totals.exemptionLimit).toBe(EXEMPTION_112A_NEW);
    expect(r.totals.exemptionUsed).toBe(EXEMPTION_112A_NEW);
    expect(r.totals.exemptionRemaining).toBe(0);
    expect(r.totals.carryForwardStcl).toBe(0);
    expect(r.totals.carryForwardIntradayLoss).toBe(1000000);
    expect(r.totals.totalTaxBeforeCess).toBe(312500);
    expect(r.totals.cess).toBe(12500);
    expect(r.totals.totalEstimatedTax).toBe(325000);
  });

  it('uses ₹1,00,000 exemption for FY 2023-24', () => {
    const eq = makeAsset({ id: 1, name: 'EqOld' });
    const txns = [
      trade(1, '2021-01-01', 'buy', '10', '10000', 0),
      trade(1, '2024-02-01', 'sell', '10', '25000', 0), // ₹1,50,000 LTCG @ 10% above ₹1,00,000
    ];
    const r = computeCapitalGains([eq], txns, { from: '2023-04-01', to: '2024-03-31' });
    expect(r.totals.exemptionLimit).toBe(EXEMPTION_112A_OLD);
    expect(r.totals.exemptionUsed).toBe(EXEMPTION_112A_OLD);
    expect(r.totals.totalTaxBeforeCess).toBe(500000); // ₹5,000
  });

  it('does NOT allow LTCL to offset STCG', () => {
    const eq = makeAsset({ id: 1, name: 'Eq' });
    const txns = [
      trade(1, '2023-01-01', 'buy', '10', '2000', 0),
      trade(1, '2025-05-01', 'sell', '10', '1000', 0), // LTCL ₹10,000
      trade(1, '2025-06-01', 'buy', '10', '1000', 0),
      trade(1, '2025-07-01', 'sell', '10', '2000', 0), // STCG ₹10,000
    ];
    const r = computeCapitalGains([eq], txns, { from: '2025-04-01', to: '2026-03-31' });
    expect(r.totals.carryForwardLtcl).toBe(1000000);
    expect(r.totals.totalTaxBeforeCess).toBe(200000); // 20% of ₹10,000 STCG
  });

  it('excludes exempt assets (PPF, EPF, NPS, FD) and keeps F&O separate', () => {
    const ppf = makeAsset({ id: 1, name: 'PPF', type: 'ppf', assetClass: 'debt', symbol: null });
    const fno = makeAsset({ id: 2, name: 'NIFTY FUT', type: 'fno', assetClass: 'other', symbol: 'NIFTY25MAYFUT' });
    const txns = [
      trade(1, '2025-01-01', 'buy', '1', '1000', 0),
      trade(2, '2025-05-10', 'buy', '50', '24000', 20),
      trade(2, '2025-05-10', 'sell', '50', '24100', 20), // +₹5,000 gross − ₹40 fees = ₹4,960 F&O
    ];
    const r = computeCapitalGains([ppf, fno], txns, { slabRatePct: 30 });
    expect(r.realized).toHaveLength(1);
    expect(r.realized[0]!.gainType).toBe('fno');
    expect(r.totals.fno).toBe(496000);
    expect(r.totals.fnoTurnover).toBe(500000);
    expect(r.totals.stcg).toBe(0);
    expect(r.totals.ltcg).toBe(0);
  });
});

describe('non_equity_etf inference, Schedule CFL/BFLA and mixed platform checks', () => {
  it('infers international, silver and debt ETFs accurately instead of equity_listed', () => {
    expect(
      inferAssetTaxCategory({
        name: 'Sample Tech Overseas ETF',
        symbol: 'MAFANG',
        type: 'etf',
        assetClass: 'equity',
        currency: 'INR',
      }),
    ).toBe('non_equity_etf');
    expect(
      inferAssetTaxCategory({
        name: 'Sample Nasdaq 100 ETF',
        symbol: 'MON100',
        type: 'etf',
        assetClass: 'equity',
        currency: 'INR',
      }),
    ).toBe('non_equity_etf');
    expect(
      inferAssetTaxCategory({
        name: 'Sample Silver ETF',
        symbol: 'SILVERBEES',
        type: 'etf',
        assetClass: 'other',
        currency: 'INR',
      }),
    ).toBe('non_equity_etf');
    expect(
      inferAssetTaxCategory({
        name: 'Sample Silver ETF',
        symbol: 'SILVERIETF',
        type: 'etf',
        assetClass: 'gold',
        currency: 'INR',
      }),
    ).toBe('non_equity_etf');
    expect(
      inferAssetTaxCategory({
        name: 'Sample Liquid ETF',
        symbol: 'LIQUIDBEES',
        type: 'etf',
        assetClass: 'equity',
        currency: 'INR',
      }),
    ).toBe('debt_mf');
    expect(
      inferAssetTaxCategory({
        name: 'Sample Equity ETF',
        symbol: 'NIFTYBEES',
        type: 'etf',
        assetClass: 'equity',
        currency: 'INR',
      }),
    ).toBe('equity_listed');
    expect(
      inferAssetTaxCategory({
        name: 'Sample Gold FoF Direct',
        symbol: 'INF000000099',
        type: 'mutual_fund',
        assetClass: 'gold',
        currency: 'INR',
      }),
    ).toBe('gold_physical');
  });

  it('auto-chains prior-FY STCL into BFLA and preserves Sec 112A equity LTCG exemption', () => {
    const eqLoss = makeAsset({ id: 10, name: 'Domestic Eq Loss', symbol: 'DOM01' });
    const eqOld = makeAsset({ id: 11, name: 'Domestic Eq Old', symbol: 'DOM02' });
    const eqNew = makeAsset({ id: 12, name: 'Domestic Eq New', symbol: 'DOM03' });
    const intlShort = makeAsset({ id: 13, name: 'Global ETF Short', symbol: 'MAFANG', type: 'etf' });
    const intlLong = makeAsset({ id: 14, name: 'Global ETF Long', symbol: 'MON100', type: 'etf' });
    const txns = [
      // FY 2025-26: STCL ₹1,00,000 + Equity LTCG ₹10,000 -> CYLA nets to ₹90,000 STCL CF.
      trade(10, '2025-05-01', 'buy', '100', '2000', 0),
      trade(10, '2025-06-01', 'sell', '100', '1000', 0), // −₹1,00,000 STCL
      trade(11, '2023-01-01', 'buy', '10', '1000', 0),
      trade(11, '2025-07-01', 'sell', '10', '2000', 0), // +₹10,000 LTCG
      // FY 2026-27:
      // - Slab STCG (intlShort <=12m): ₹20,000
      // - Equity STCG (eqNew <=12m): ₹10,000
      // - Other LTCG non-112A (intlLong >12m): ₹80,000
      // - Equity LTCG 112A (eqNew >12m): ₹1,00,000 (MUST stay protected by ₹1.25L exemption!)
      trade(13, '2026-01-01', 'buy', '100', '100', 0),
      trade(13, '2026-06-01', 'sell', '100', '300', 0), // +₹20,000 slab_stcg
      trade(12, '2026-02-01', 'buy', '100', '100', 0),
      trade(12, '2026-06-01', 'sell', '100', '200', 0), // +₹10,000 equity_stcg_20
      trade(14, '2024-05-01', 'buy', '100', '200', 0),
      trade(14, '2026-08-01', 'sell', '100', '1000', 0), // +₹80,000 other_ltcg_12_5
      trade(11, '2024-05-01', 'buy', '100', '500', 0),
      trade(11, '2026-08-01', 'sell', '100', '1500', 0), // +₹1,00,000 equity_ltcg_12_5
    ];

    // With slab rate unset, slab_stcg is STILL shielded ahead of equity_stcg_20.
    // Auto BF STCL = ₹90,000:
    //   slab_stcg ₹20,000 -> ₹0 (₹70k left)
    //   equity_stcg_20 ₹10,000 -> ₹0 (₹60k left)
    //   other_ltcg_12_5 ₹80,000 -> ₹20,000 taxable @ 12.5% = ₹2,500 (+4% cess ₹100 = ₹2,600)
    //   equity_ltcg_12_5 ₹1,00,000 -> fully exempt under ₹1.25L (₹25k headroom left!)
    const r = computeCapitalGains([eqLoss, eqOld, eqNew, intlShort, intlLong], txns, {
      from: '2026-04-01',
      to: '2027-03-31',
    });
    expect(r.totals.autoBroughtForwardStcl).toBe(9000000);
    expect(r.totals.broughtForwardStcl).toBe(9000000);
    expect(r.totals.exemptionUsed).toBe(10000000);
    expect(r.totals.exemptionRemaining).toBe(2500000);
    expect(r.totals.carryForwardStcl).toBe(0);
    expect(r.totals.totalTaxBeforeCess).toBe(250000);
    expect(r.totals.cess).toBe(10000);
    expect(r.totals.totalEstimatedTax).toBe(260000);

    // Explicit override replaces auto BF STCL.
    const rOverride = computeCapitalGains([eqLoss, eqOld, eqNew, intlShort, intlLong], txns, {
      from: '2026-04-01',
      to: '2027-03-31',
      broughtForward: { stcl: 11000000 }, // ₹1,10,000 wipes out all non-exempt buckets
    });
    expect(rOverride.totals.broughtForwardStcl).toBe(11000000);
    expect(rOverride.totals.totalEstimatedTax).toBe(0);
    expect(rOverride.totals.exemptionUsed).toBe(10000000);
  });

  it('unifies single-Dhan + unlabeled manual rows, deduplicates Unassigned and ignores Not Available', () => {
    const nse = makeAsset({ id: 20, name: 'Mixed Single Dhan', symbol: 'NSE01', accountRef: null });
    const mf1 = makeAsset({ id: 21, name: 'Fund One', symbol: 'INF001', accountRef: 'Not Available' });
    const mf2 = makeAsset({ id: 22, name: 'Fund Two', symbol: 'INF002', accountRef: null });
    const txns = [
      trade(20, '2026-09-24', 'buy', '10', '100', 0, { source: null }),
      trade(20, '2026-12-17', 'sell', '10', '120', 0, { source: 'dhan', externalId: '123:order:1' }),
      trade(21, '2024-01-01', 'buy', '5', '100', 0),
      trade(21, '2026-01-01', 'sell', '5', '150', 0),
      trade(22, '2024-01-01', 'buy', '5', '100', 0),
      trade(22, '2026-01-01', 'sell', '5', '150', 0),
    ];
    const r = computeCapitalGains([nse, mf1, mf2], txns);
    expect(r.mixedPlatformAssets).toEqual([]);
    expect(r.unmatchedSells).toEqual([]);
    expect(r.platforms).toEqual([
      { key: 'dhan:123', label: 'Dhan' },
      { key: 'unassigned', label: 'Unassigned' },
    ]);
    const nseMatch = r.realized.find((x) => x.assetId === 20)!;
    expect(nseMatch.gain).toBe(20000);
    expect(nseMatch.platformLabel).toBe('Dhan');

    // Multiple Dhan accounts + unlabeled manual row still flags mixedPlatformAssets.
    const multiDhan = makeAsset({ id: 23, name: 'Multi Dhan Co', symbol: 'MD01', accountRef: null });
    const rMulti = computeCapitalGains(
      [multiDhan],
      [
        trade(23, '2026-01-01', 'buy', '10', '100', 0, { source: null }),
        trade(23, '2026-01-02', 'buy', '5', '100', 0, { source: 'dhan', externalId: '111:order:1' }),
        trade(23, '2026-01-03', 'sell', '5', '120', 0, { source: 'dhan', externalId: '222:order:2' }),
      ],
    );
    expect(rMulti.mixedPlatformAssets).toEqual([{ assetId: 23, assetName: 'Multi Dhan Co' }]);
  });
});
