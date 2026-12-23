import Link from 'next/link';
import { requireProfilePage } from '@/lib/auth/session';
import { canWriteProfile } from '@/lib/auth/store';
import type { ReturnLine, ValueSeries } from '@/components/charts/ReturnChart';
import { tableSortFromParams } from '@/components/DataTable/DataTable';
import { ReturnsCard } from '@/components/ReturnsCard/ReturnsCard';
import { SubTabs } from '@/components/SubTabs/SubTabs';
import { GROUPS } from '@/lib/domain/assets';
import { today } from '@/lib/domain/dates';
import { investmentPeriodRows, PERIODS } from '@/lib/domain/performance';
import { totals } from '@/lib/domain/portfolio';
import {
  benchmarkReturns,
  investedChanges,
  pickReturnRange,
  RETURN_RANGES,
  returnSeries,
} from '@/lib/domain/returns';
import { benchmarkHistory, benchmarkList, benchmarksMissingHistory } from '@/lib/queries/benchmarks';
import { assetOptions, pickHoldings, portfolio, portfolioData } from '@/lib/queries/investments';
import { financialYearStartMonth } from '@/lib/queries/settings';
import { SORT_KEYS } from './holdingsColumns';
import { HoldingsTables } from './HoldingsTables';

export default async function OverviewPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { activeProfile } = await requireProfilePage();
  const profileId = activeProfile.id;
  const params = await searchParams;
  const date = today();
  const all = portfolio(profileId, date);
  const { rows, showSold, group } = pickHoldings(all, params);
  const hiddenSold = all.filter((r) => r.sold).length;
  const portfolioValue = totals(all, date).value;
  const options = new Map(assetOptions(profileId).map((o) => [o.id, o]));
  const period = PERIODS.find((p) => p === params.period) ?? '1d';
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (typeof value === 'string') search.set(key, value);
    else if (Array.isArray(value)) value.forEach((item) => search.append(key, item));
  }
  const sort = tableSortFromParams(search, SORT_KEYS);
  const yearStart = await financialYearStartMonth(profileId);
  const data = portfolioData(profileId);
  const groupById = new Map(all.map((row) => [row.asset.id, row.group]));
  const groupAssetIds = group
    ? new Set(all.filter((row) => row.group === group).map((row) => row.asset.id))
    : null;
  const scope = groupAssetIds
    ? {
        ...data,
        assets: data.assets.filter((asset) => groupAssetIds.has(asset.id)),
        txns: data.txns.filter((txn) => groupAssetIds.has(txn.assetId)),
      }
    : data;
  const first = scope.txns.reduce<string | null>(
    (earliest, txn) => (earliest === null || txn.date < earliest ? txn.date : earliest),
    null,
  );
  const range = first
    ? pickReturnRange(
        {
          range: typeof params.range === 'string' ? params.range : undefined,
          from: typeof params.from === 'string' ? params.from : undefined,
          to: typeof params.to === 'string' ? params.to : undefined,
        },
        date,
        first,
      )
    : null;
  const points = range && !range.error ? returnSeries(scope, range.to, range.from) : [];
  const txnAssetIds = new Set(scope.txns.map((txn) => txn.assetId));
  const groups = GROUPS.filter(({ key }) =>
    scope.assets.some((asset) => groupById.get(asset.id) === key && txnAssetIds.has(asset.id)),
  );
  const lines: ReturnLine[] = points.length
    ? [
        ...(!group && groups.length > 1
          ? [
              {
                key: 'portfolio',
                label: 'Portfolio',
                color: 'var(--c1)',
                values: points.map((point) => point.portfolio),
              },
            ]
          : []),
        ...groups.map(({ key, title }, index) => ({
          key,
          label: title,
          color: `var(--c${((index + (group ? 1 : 2)) % 8) + 1})`,
          values: points.map((point) => point.groups[key] ?? null),
        })),
      ]
    : [];
  const benchmarks = benchmarkList();
  const compared = new Set(
    typeof params.compare === 'string' ? params.compare.split(',').map(Number) : [],
  );
  const selected = benchmarks.filter((item) => compared.has(item.id));
  const history = benchmarkHistory(selected.map((item) => item.id));
  const missingIds = new Set(benchmarksMissingHistory(selected.map((item) => item.id), profileId));
  const missing = selected
    .filter((item) => missingIds.has(item.id))
    .map(({ id, name }) => ({ id, name }));
  const notices: string[] = [];
  const benchmarkWorth: ReturnLine[] = [];
  for (const [index, item] of selected.entries()) {
    const res = benchmarkReturns(
      scope,
      points,
      range?.from ?? null,
      history.filter((row) => row.benchmarkId === item.id),
    );
    if (res.error) notices.push(`${item.name}: ${res.error}`);
    const color = `var(--c${((index + 4) % 8) + 1})`;
    if (points.length) {
      lines.push({
        key: `benchmark-${item.id}`,
        label: item.name,
        color,
        dashed: true,
        values: res.values,
      });
      benchmarkWorth.push({
        key: `benchmark-${item.id}`,
        label: item.name,
        color,
        dashed: true,
        values: res.worth,
      });
    }
  }
  const value: ValueSeries | undefined = points.length
    ? {
        worth: points.map((point) => point.value),
        invested: points.map((point) => point.invested),
        percent: points.map((point) =>
          point.invested > 0 ? (point.value - point.invested) / point.invested : null,
        ),
        gain: points.map((point) => point.gain),
        added: points.map((point) => point.added),
        booked: points.map((point) => point.booked),
        income: points.map((point) => point.income),
        gainPercent: points.map((point) => point.portfolio),
        rangeLabel:
          range?.range === 'all'
            ? 'All time'
            : range?.range === 'custom'
              ? 'In range'
              : (RETURN_RANGES.find(([key]) => key === range?.range)?.[1] ?? ''),
        benchmarks: benchmarkWorth,
        investedChanges: investedChanges(scope, points.map((point) => point.date)),
      }
    : undefined;
  const changes = investmentPeriodRows(data, period, date, yearStart);
  const changeById = new Map(changes.map((r) => [r.row.asset.id, r]));

  const query = (next: {
    group?: string | null;
    sold?: boolean;
    sort?: string;
    dir?: 'asc' | 'desc';
  }) => {
    const p = new URLSearchParams();
    const g = next.group === undefined ? group : next.group;
    if (g) p.set('group', g);
    if (next.sold ?? showSold) p.set('sold', '1');
    if (period !== '1d') p.set('period', period);
    if (selected.length) p.set('compare', selected.map((item) => item.id).join(','));
    if (range && range.range !== '1y') p.set('range', range.range);
    if (range?.range === 'custom') {
      if (typeof params.from === 'string') p.set('from', params.from);
      if (typeof params.to === 'string') p.set('to', params.to);
    }
    const sortKey = next.sort ?? sort?.key;
    const sortDir = next.dir ?? sort?.dir;
    if (sortKey && sortDir) {
      p.set('sort', sortKey);
      p.set('dir', sortDir);
    }
    const s = p.toString();
    return s ? `?${s}` : '';
  };

  const present = GROUPS.filter((g) => all.some((r) => r.group === g.key && (showSold || !r.sold)));
  const shown = present.filter((g) => !group || g.key === group);

  return (
    <>
      {present.length > 1 && (
        <SubTabs
          label="Investment groups"
          current={group ?? 'all'}
          items={[
            { key: 'all', label: 'All', href: `/investments${query({ group: null })}` },
            ...present.map((g) => ({
              key: g.key,
              label: g.title,
              href: `/investments${query({ group: g.key })}`,
            })),
          ]}
        />
      )}
      <div className="wrap page-body">
        {first && range && (
          <ReturnsCard
            dates={points.map((point) => point.date)}
            lines={lines}
            value={value}
            range={range.range}
            available={range.available}
            from={range.from}
            to={range.to}
            asOf={date}
            first={first}
            error={range.error}
            params={params}
            benchmarks={benchmarks}
            notices={notices}
            missing={missing}
          />
        )}
        {hiddenSold > 0 && (
          <p className="tbl-note">
            {showSold ? (
              <Link className="linkish" href={`/investments${query({ sold: false })}`}>
                Hide sold investments
              </Link>
            ) : (
              <>
                {hiddenSold === 1
                  ? '1 sold investment is hidden.'
                  : `${hiddenSold} sold investments are hidden.`}{' '}
                <Link className="linkish" href={`/investments${query({ sold: true })}`}>
                  Show sold investments
                </Link>
              </>
            )}
          </p>
        )}

        <HoldingsTables
          shown={shown}
          rows={rows}
          date={date}
          portfolioValue={portfolioValue}
          changes={changes}
          changeById={changeById}
          period={period}
          sort={sort}
          options={options}
          query={query}
          readOnly={!canWriteProfile(activeProfile.role)}
        />

        <p className="footnote">
          All amounts in ₹. Total return is current value minus cost; sold investments show the gain
          they made. Change in period accounts for money added or withdrawn. Returns under a year
          are shown as an absolute percentage (abs.). Booked gains use average cost, so they can
          differ from a broker&apos;s capital gains statement, which uses first in, first out.
        </p>
      </div>
    </>
  );
}
