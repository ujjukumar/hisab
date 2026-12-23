import 'server-only';
import { and, asc, desc, eq, gte, inArray, lte, ne } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import {
  investmentTransactions,
  profiles,
  transactions,
  type Asset,
  type ProfileRole,
} from '@/lib/db/schema';
import {
  ASSET_CLASSES,
  ASSET_CLASS_LABELS,
  ASSET_TYPE_LABELS,
  groupOf,
  maskRef,
  type AssetType,
  type GroupKey,
} from '@/lib/domain/assets';
import type { Flow, OpeningBalance } from '@/lib/domain/balances';
import {
  currentMonth,
  financialYearLabel,
  financialYearOf,
  financialYearRange,
  monthLabel,
  today,
  type IsoDate,
  type IsoMonth,
} from '@/lib/domain/dates';
import { netInvested } from '@/lib/domain/holdings';
import type { Paise } from '@/lib/domain/money';
import { netWorthSeries, periodStart, type NetWorthPoint, type Period } from '@/lib/domain/performance';
import { buildPortfolio, totals, type HoldingRow, type PortfolioData } from '@/lib/domain/portfolio';
import { annualReturn, type Return } from '@/lib/domain/xirr';
import { accounts as accountsTable } from '@/lib/db/schema';
import { allFlows, allFxRates, amountInInr, listAccounts, moneyStrip, type AccountRow } from './money';
import { portfolioData } from './investments';
import { financialYearStartMonth } from './settings';

export type FamilyMemberSummary = {
  id: number;
  name: string;
  avatarColor: string;
  isDefault: boolean;
  role: ProfileRole | null;
  cash: Paise;
  investments: Paise;
  invested: Paise;
  netWorth: Paise;
  sharePct: number | null;
  accountCount: number;
  holdingCount: number;
};

export type FamilyAllocationSlice = {
  assetClass: Asset['assetClass'];
  label: string;
  value: Paise;
  pct: number;
};

export type FamilyAccountRow = AccountRow & {
  profileId: number;
  profileName: string;
  avatarColor: string;
};

export type FamilyHoldingRow = {
  assetId: number;
  profileId: number;
  profileName: string;
  avatarColor: string;
  name: string;
  type: AssetType;
  typeLabel: string;
  assetClass: Asset['assetClass'];
  group: GroupKey;
  accountRef: string;
  currentValue: Paise;
  invested: Paise;
  unrealizedGain: Paise;
  unrealizedPct: number | null;
  weightPct: number | null;
};

export type FamilyOverview = {
  asOf: IsoDate;
  month: IsoMonth;
  monthLabel: string;
  period: Period;
  chartFrom: IsoDate | null;
  members: FamilyMemberSummary[];
  totals: {
    netWorth: Paise;
    cash: Paise;
    investments: Paise;
    invested: Paise;
    unrealizedGain: Paise;
    unrealizedPct: number | null;
    allTimeReturn: Paise;
    xirr: Return;
  };
  monthCashflow: {
    income: Paise;
    expense: Paise;
    netSavings: Paise;
    savingsRate: number | null;
  };
  fySummary: {
    label: string;
    from: IsoDate;
    to: IsoDate;
    income: Paise;
    expense: Paise;
    netSavings: Paise;
    netInvested: Paise;
  };
  netWorthPoints: NetWorthPoint[];
  allocation: FamilyAllocationSlice[];
  accounts: FamilyAccountRow[];
  holdings: FamilyHoldingRow[];
};

/**
 * Strictly read-only household aggregation across `profileIds`.
 * Always pass `session.accessibleProfiles.map((p) => p.id)`; this function never queries
 * profiles outside the passed ID list or archived profiles.
 */
export async function getFamilyOverview(
  profileIds: readonly number[],
  options: {
    roleByProfileId?: ReadonlyMap<number, ProfileRole>;
    period?: Period;
    asOf?: IsoDate;
    month?: IsoMonth;
  } = {},
): Promise<FamilyOverview> {
  const asOf = options.asOf ?? today();
  const month = options.month ?? currentMonth();
  const period: Period = options.period ?? '1y';
  const uniqueIds = [...new Set(profileIds.filter((id) => Number.isInteger(id) && id > 0))];

  const emptyResult = async (fyLabel = ''): Promise<FamilyOverview> => ({
    asOf,
    month,
    monthLabel: monthLabel(month),
    period,
    chartFrom: periodStart(period === '1d' ? '1w' : period, asOf, 1),
    members: [],
    totals: {
      netWorth: 0,
      cash: 0,
      investments: 0,
      invested: 0,
      unrealizedGain: 0,
      unrealizedPct: null,
      allTimeReturn: 0,
      xirr: null,
    },
    monthCashflow: {
      income: 0,
      expense: 0,
      netSavings: 0,
      savingsRate: null,
    },
    fySummary: {
      label: fyLabel,
      from: asOf,
      to: asOf,
      income: 0,
      expense: 0,
      netSavings: 0,
      netInvested: 0,
    },
    netWorthPoints: [],
    allocation: ASSET_CLASSES.map((assetClass) => ({
      assetClass,
      label: ASSET_CLASS_LABELS[assetClass],
      value: 0,
      pct: 0,
    })),
    accounts: [],
    holdings: [],
  });

  if (uniqueIds.length === 0) return emptyResult();

  const profileRows = db
    .select({
      id: profiles.id,
      name: profiles.name,
      avatarColor: profiles.avatarColor,
      isDefault: profiles.isDefault,
    })
    .from(profiles)
    .where(and(inArray(profiles.id, uniqueIds), eq(profiles.archived, 0)))
    .orderBy(desc(profiles.isDefault), asc(profiles.id))
    .all();

  if (profileRows.length === 0) return emptyResult();

  const scopedIds = profileRows.map((p) => p.id);
  const fyStartMonth = await financialYearStartMonth(scopedIds[0]!);
  const fyYear = financialYearOf(asOf, fyStartMonth);
  const fyRange = financialYearRange(fyYear, fyStartMonth);
  const fyLabel = `FY ${financialYearLabel(fyYear, fyStartMonth)}`;

  const rates = allFxRates();
  const combinedData: PortfolioData = { assets: [], txns: [], prices: [], valuations: [] };
  const combinedSeriesAccounts: (OpeningBalance & { archived: boolean; currency: 'INR' | 'USD' })[] = [];
  const combinedFlows: Flow[] = [];
  const allHoldingRows: HoldingRow[] = [];
  const rawMembers: Omit<FamilyMemberSummary, 'sharePct'>[] = [];
  const combinedAccounts: FamilyAccountRow[] = [];
  const rawHoldings: { row: HoldingRow; profileId: number; profileName: string; avatarColor: string }[] = [];

  let totalCash = 0;
  let totalInvestments = 0;
  let totalInvested = 0;
  let allTimeReturn = 0;
  let monthIncome = 0;
  let monthExpense = 0;

  for (const profile of profileRows) {
    const flows = allFlows(profile.id);
    const shared = { flows, rates };
    const strip = moneyStrip(profile.id, month, shared);
    const accts = listAccounts(profile.id, asOf, shared);
    const activeAccounts = accts.filter((a) => !a.archived);
    const pdata = portfolioData(profile.id);
    const hRows = buildPortfolio(pdata, asOf);
    const t = totals(hRows, asOf);
    const cash = strip.bankAndCash;
    const investments = t.value;
    const netWorth = cash + investments;
    const openHoldings = hRows.filter((r) => !r.sold);

    totalCash += cash;
    totalInvestments += investments;
    totalInvested += t.invested;
    allTimeReturn += t.allTime;
    monthIncome += strip.income;
    monthExpense += strip.spending;

    combinedData.assets.push(...pdata.assets);
    combinedData.txns.push(...pdata.txns);
    combinedData.prices.push(...pdata.prices);
    combinedData.valuations.push(...pdata.valuations);
    combinedSeriesAccounts.push(...accts);
    combinedFlows.push(...flows);
    allHoldingRows.push(...hRows);

    rawMembers.push({
      id: profile.id,
      name: profile.name,
      avatarColor: profile.avatarColor,
      isDefault: profile.isDefault === 1,
      role: options.roleByProfileId?.get(profile.id) ?? null,
      cash,
      investments,
      invested: t.invested,
      netWorth,
      accountCount: activeAccounts.length,
      holdingCount: openHoldings.length,
    });

    for (const account of activeAccounts) {
      combinedAccounts.push({
        ...account,
        profileId: profile.id,
        profileName: profile.name,
        avatarColor: profile.avatarColor,
      });
    }

    for (const row of openHoldings) {
      rawHoldings.push({
        row,
        profileId: profile.id,
        profileName: profile.name,
        avatarColor: profile.avatarColor,
      });
    }
  }

  const totalNetWorth = totalCash + totalInvestments;
  const members: FamilyMemberSummary[] = rawMembers.map((m) => ({
    ...m,
    sharePct: totalNetWorth > 0 && m.netWorth >= 0 ? (m.netWorth / totalNetWorth) * 100 : null,
  }));

  const unrealizedGain = totalInvestments - totalInvested;
  const unrealizedPct = totalInvested > 0 ? (unrealizedGain / totalInvested) * 100 : null;
  const familyXirr = annualReturn(
    allHoldingRows.flatMap((r) => r.flows),
    asOf,
  );

  const chartFrom = periodStart(period === '1d' ? '1w' : period, asOf, fyStartMonth);
  const netWorthPoints = netWorthSeries(
    combinedData,
    combinedSeriesAccounts,
    combinedFlows,
    asOf,
    chartFrom,
    rates,
  );

  const byClass = new Map<Asset['assetClass'], Paise>(ASSET_CLASSES.map((c) => [c, 0]));
  for (const { row } of rawHoldings) {
    byClass.set(row.asset.assetClass, (byClass.get(row.asset.assetClass) ?? 0) + row.value);
  }
  const allocation: FamilyAllocationSlice[] = ASSET_CLASSES.map((assetClass) => {
    const value = byClass.get(assetClass) ?? 0;
    return {
      assetClass,
      label: ASSET_CLASS_LABELS[assetClass],
      value,
      pct: totalInvestments > 0 ? (value / totalInvestments) * 100 : 0,
    };
  });

  const holdings: FamilyHoldingRow[] = rawHoldings
    .map(({ row, profileId, profileName, avatarColor }) => {
      const invested = row.holding.cost;
      const gain = row.value - invested;
      return {
        assetId: row.asset.id,
        profileId,
        profileName,
        avatarColor,
        name: row.asset.name,
        type: row.asset.type,
        typeLabel: ASSET_TYPE_LABELS[row.asset.type],
        assetClass: row.asset.assetClass,
        group: groupOf(row.asset.type),
        accountRef: maskRef(row.asset.accountRef),
        currentValue: row.value,
        invested,
        unrealizedGain: gain,
        unrealizedPct: invested > 0 ? (gain / invested) * 100 : null,
        weightPct: totalInvestments > 0 && row.value >= 0 ? (row.value / totalInvestments) * 100 : null,
      };
    })
    .sort((a, b) => b.currentValue - a.currentValue || a.name.localeCompare(b.name));

  combinedAccounts.sort((a, b) => b.balanceInr - a.balanceInr || a.name.localeCompare(b.name));

  let fyIncome = 0;
  let fyExpense = 0;
  for (const r of db
    .select({
      type: transactions.type,
      amount: transactions.amount,
      date: transactions.date,
      fxRate: transactions.fxRate,
      currency: accountsTable.currency,
    })
    .from(transactions)
    .leftJoin(accountsTable, eq(transactions.accountId, accountsTable.id))
    .where(
      and(
        inArray(transactions.profileId, scopedIds),
        ne(transactions.type, 'transfer'),
        gte(transactions.date, fyRange.from),
        lte(transactions.date, fyRange.to),
      ),
    )
    .all()) {
    if (r.type === 'income') fyIncome += amountInInr(r, rates);
    else fyExpense += amountInInr(r, rates);
  }
  const fyInvRows = db
    .select({
      action: investmentTransactions.action,
      amount: investmentTransactions.amount,
      fees: investmentTransactions.fees,
    })
    .from(investmentTransactions)
    .where(
      and(
        inArray(investmentTransactions.profileId, scopedIds),
        gte(investmentTransactions.date, fyRange.from),
        lte(investmentTransactions.date, fyRange.to),
      ),
    )
    .all();

  const monthNetSavings = monthIncome - monthExpense;

  return {
    asOf,
    month,
    monthLabel: monthLabel(month),
    period,
    chartFrom,
    members,
    totals: {
      netWorth: totalNetWorth,
      cash: totalCash,
      investments: totalInvestments,
      invested: totalInvested,
      unrealizedGain,
      unrealizedPct,
      allTimeReturn,
      xirr: familyXirr,
    },
    monthCashflow: {
      income: monthIncome,
      expense: monthExpense,
      netSavings: monthNetSavings,
      savingsRate: monthIncome > 0 ? monthNetSavings / monthIncome : null,
    },
    fySummary: {
      label: fyLabel,
      from: fyRange.from,
      to: fyRange.to,
      income: fyIncome,
      expense: fyExpense,
      netSavings: fyIncome - fyExpense,
      netInvested: netInvested(fyInvRows),
    },
    netWorthPoints,
    allocation,
    accounts: combinedAccounts,
    holdings,
  };
}
