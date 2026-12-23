import { notFound } from 'next/navigation';
import { requireProfilePage } from '@/lib/auth/session';
import { Card } from '@/components/Card/Card';
import { LineChart } from '@/components/charts/LineChart';
import { LegendInline, LegendKey } from '@/components/charts/Tip';
import {
  HoldingRowMenu,
  RecordTransactionButton,
  FetchPricesButton,
  UpdateValuesButton,
} from '@/components/InvestmentDrawer/InvestmentDrawer';
import { InvestmentTxnTable } from '@/components/InvestmentTxnTable/InvestmentTxnTable';
import { PageHead } from '@/components/PageHead/PageHead';
import { Rows } from '@/components/Rows/Rows';
import { InvestmentChange } from '@/components/StatStrip/InvestmentChange';
import { ASSET_TYPE_LABELS, COMPOUNDING_LABELS, GROUPS, maskRef } from '@/lib/domain/assets';
import { today } from '@/lib/domain/dates';
import {
  formatDate,
  formatINR,
  formatINRSigned,
  formatReturn,
  formatUnits,
  formatUSD,
  gainClass,
} from '@/lib/domain/format';
import { unitsAmount } from '@/lib/domain/holdings';
import { PERIODS, investmentPeriodRows, linePoints, periodStart, seriesCadence, type Period } from '@/lib/domain/performance';
import { hasPriceFeed, usdPrice } from '@/lib/domain/priceFeeds';
import { fdValue } from '@/lib/domain/valuation';
import {
  assetOptions,
  holdingHistory,
  invTxnFilterParams,
  listInvestmentTxns,
  parseInvTxnFilters,
  portfolio,
  portfolioData,
  type InvTxnSort,
} from '@/lib/queries/investments';
import { financialYearStartMonth } from '@/lib/queries/settings';

export default async function HoldingPage({
  params,
  searchParams,
}: {
  params: Promise<{ assetId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { activeProfile } = await requireProfilePage();
  const profileId = activeProfile.id;
  const id = Number((await params).assetId);
  const date = today();
  const row = Number.isInteger(id) ? portfolio(profileId, date).find((r) => r.asset.id === id) : undefined;
  const option = assetOptions(profileId).find((o) => o.id === id);
  if (!row || !option) notFound();

  const yearStart = await financialYearStartMonth(profileId);
  const queryParams = await searchParams;
  const selected = typeof queryParams.period === 'string' ? queryParams.period : '';
  const period: Period = PERIODS.some((choice) => choice === selected) ? selected as Period : '1d';
  const from = periodStart(period, date, yearStart);
  const cadence = seriesCadence(from, date);
  const data = portfolioData(profileId);
  const ownData = {
    assets: [row.asset],
    txns: data.txns.filter((t) => t.assetId === id),
    prices: data.prices.filter((p) => p.assetId === id),
    valuations: data.valuations.filter((v) => v.assetId === id),
  };
  const changes = PERIODS.map((p) => {
    const result = investmentPeriodRows(ownData, p, date, yearStart)[0];
    return { period: p, gain: result?.gain ?? 0, absolute: result?.absolute ?? null };
  });

  const { asset, holding } = row;
  const group = GROUPS.find((g) => g.key === row.group);
  const units = asset.valuation === 'units';
  const txnFilters = { ...parseInvTxnFilters(queryParams), assetId: id };
  const { rows } = listInvestmentTxns(profileId, txnFilters, { all: true });
  const transactionSortHref = (key: string, dir: 'asc' | 'desc') => {
    const params = invTxnFilterParams({ ...txnFilters, sort: key as InvTxnSort, dir });
    params.delete('asset');
    if (period !== '1d') params.set('period', period);
    const query = params.toString();
    return query ? `/investments/${id}?${query}` : `/investments/${id}`;
  };
  const history = linePoints(holdingHistory(profileId, id, from), cadence);
  const ref = maskRef(asset.accountRef);
  const usd =
    asset.currency === 'USD' && row.price ? usdPrice(row.price.price, row.price.fxRate) : null;
  const priceLine = usd
    ? `${formatUSD(usd)} (${formatINR(unitsAmount('1', row.price!.price), 2)})`
    : '';

  return (
    <>
      <PageHead
        title={asset.name}
        sub={[ASSET_TYPE_LABELS[asset.type], priceLine, ref, asset.archived ? 'Archived' : '']
          .filter(Boolean)
          .join(', ')}
        actions={
          <>
            <RecordTransactionButton assetId={id} />
            {!row.sold && (hasPriceFeed(asset) ? (
              <FetchPricesButton variant="button" ids={[id]} label="Fetch price" />
            ) : asset.valuation === 'units' || asset.valuation === 'manual' ? (
              <UpdateValuesButton
                variant="button"
                ids={[id]}
                label={asset.valuation === 'units' ? 'Update price' : 'Update value'}
              />
            ) : null)}
            <HoldingRowMenu asset={option} compact />
          </>
        }
        statsVariant="three"
        stats={[
          {
            label: 'Current value',
            value: formatINR(row.value),
            aside: units
              ? `${formatUnits(holding.units.toNumber(), holding.units.isInteger() ? 0 : 3)} ${group?.unitWord ?? 'units'}, ${formatINR(row.sold ? 0 : holding.cost)} invested`
              : `${formatINR(holding.cost)} invested`,
          },
          { label: 'Change in period', value: <InvestmentChange changes={changes} /> },
          {
            label: row.sold ? 'Realised gain' : 'Total return',
            value: formatINRSigned(row.totalReturn),
            aside: formatReturn(row.ret),
            tone: gainClass(row.totalReturn),
            asideTone: gainClass((row.ret?.rate ?? 0) * 100),
          },
        ]}
      />
      <div className="wrap page-body">
        <div className="stack">
          <div className="grid">
            <Card
              span={asset.valuation === 'fd' ? 8 : 12}
              title="Invested and worth"
              sub={`${cadence === 'daily' ? 'Available dates' : cadence === 'weekly' ? 'Weekly' : 'Monthly'}${from ? ` from ${formatDate(from)}` : ', all time'}`}
              action={
                <LegendInline>
                  <LegendKey color="var(--c1)">Invested</LegendKey>
                  <LegendKey color="var(--c2)">Worth</LegendKey>
                </LegendInline>
              }
            >
              <LineChart points={history} />
            </Card>
            {asset.valuation === 'fd' && (
              <Card span={4} title="Deposit details">
                <Rows
                  rows={[
                    { key: 'p', name: 'Principal', amount: formatINR(holding.cost) },
                    {
                      key: 'r',
                      name: 'Interest rate',
                      amount: `${asset.interestRate ?? '0'}% a year`,
                    },
                    {
                      key: 'c',
                      name: 'Interest added',
                      amount: COMPOUNDING_LABELS[asset.compounding ?? 'quarterly'],
                    },
                    {
                      key: 's',
                      name: 'Start date',
                      amount: asset.startDate ? formatDate(asset.startDate) : 'Not set',
                    },
                    {
                      key: 'm',
                      name: 'Maturity date',
                      amount: asset.maturityDate ? formatDate(asset.maturityDate) : 'Not set',
                    },
                    {
                      key: 'v',
                      name: 'Maturity value',
                      total: true,
                      amount:
                        asset.maturityDate && asset.startDate && holding.cost > 0
                          ? formatINR(
                              fdValue({
                                principal: holding.cost,
                                rate: asset.interestRate ?? '0',
                                compounding: asset.compounding,
                                start: asset.startDate,
                                maturity: asset.maturityDate,
                                date: asset.maturityDate,
                              }),
                            )
                          : 'Not set',
                    },
                  ]}
                />
              </Card>
            )}
          </div>

          <InvestmentTxnTable
            title={`Transactions (${rows.length})`}
            rows={rows}
            showAsset={false}
            sort={{ key: txnFilters.sort, dir: txnFilters.dir }}
            sortHref={transactionSortHref}
            empty={
              <>
                <p>No transactions for this investment yet. Record one to start tracking it.</p>
                <RecordTransactionButton assetId={id} />
              </>
            }
          />
        </div>
        <p className="footnote">All amounts in ₹.{asset.note && <> Note: {asset.note}</>}</p>
      </div>
    </>
  );
}
