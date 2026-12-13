import Link from 'next/link';
import { IconLink } from '@/components/Button/Button';
import { Amount, DataTable, type TableSort } from '@/components/DataTable/DataTable';
import {
  AddInvestmentButton,
  FetchPricesButton,
  HoldingRowMenu,
  UpdateValuesButton,
} from '@/components/InvestmentDrawer/InvestmentDrawer';
import { GROUPS } from '@/lib/domain/assets';
import type { IsoDate } from '@/lib/domain/dates';
import {
  formatAmount,
  formatAmountSigned,
  formatPercentNoPlus,
  formatReturn,
  gainClass,
} from '@/lib/domain/format';
import type { Paise } from '@/lib/domain/money';
import { periodTotals, type Period, type PeriodRow } from '@/lib/domain/performance';
import { totals, type HoldingRow } from '@/lib/domain/portfolio';
import { hasPriceFeed } from '@/lib/domain/priceFeeds';
import type { AssetOption } from '@/lib/queries/investments';
import { holdingsColumns, retTone, type Group } from './holdingsColumns';

export function HoldingsTables({
  shown,
  rows,
  date,
  portfolioValue,
  changes,
  changeById,
  period,
  sort,
  options,
  query,
  readOnly = false,
}: {
  shown: Group[];
  rows: HoldingRow[];
  date: IsoDate;
  portfolioValue: Paise;
  changes: PeriodRow[];
  changeById: Map<number, PeriodRow>;
  period: Period;
  sort?: TableSort;
  options: Map<number, AssetOption>;
  query: (next: { group?: string | null; sold?: boolean; sort?: string; dir?: 'asc' | 'desc' }) => string;
  readOnly?: boolean;
}) {
  if (shown.length === 0) {
    return (
      <DataTable
        title="Holdings"
        columns={holdingsColumns(GROUPS[0]!, portfolioValue, changeById, period)}
        rows={[]}
        rowKey={(r) => r.asset.id}
        sort={sort}
        sortHref={(key, dir) => `/investments${query({ sort: key, dir })}`}
        empty={
          <>
            <p>
              No investments yet.
              {!readOnly &&
                " Add a fund, stock, deposit or anything else you hold to see what it's worth."}
            </p>
            <AddInvestmentButton />
            {!readOnly && (
              <p>
                Or{' '}
                <Link className="linkish" href="/investments/import">
                  import your Value Research transaction history
                </Link>
                .
              </p>
            )}
          </>
        }
      />
    );
  }

  return (
    <div className="stack">
      {shown.map((g) => {
        const groupRows = rows.filter((r) => r.group === g.key);
        const t = totals(groupRows, date);
        const groupIds = new Set(groupRows.map((r) => r.asset.id));
        const groupChange = periodTotals(
          changes.filter((r) => groupIds.has(r.row.asset.id)),
          date,
        );
        const updatable = groupRows.filter((r) => !r.sold && r.asset.valuation !== 'fd');
        const priced = updatable.filter((r) => hasPriceFeed(r.asset));
        const manual = updatable.filter((r) => !hasPriceFeed(r.asset));
        const manualLabel = manual.every((r) => r.asset.valuation === 'units')
          ? `Update prices for ${g.title}`
          : `Update values for ${g.title}`;
        return (
          <DataTable
            key={g.key}
            title={`${g.title} (${groupRows.length})`}
            actions={
              <>
                <FetchPricesButton
                  ids={priced.map((r) => r.asset.id)}
                  label={`Fetch prices for ${g.title}`}
                />
                <UpdateValuesButton
                  ids={manual.map((r) => r.asset.id)}
                  label={manualLabel}
                />
                <IconLink
                  icon="download"
                  label={`Download ${g.title} as CSV`}
                  href={`/api/export/investments${query({ group: g.key })}`}
                  download
                />
              </>
            }
            columns={holdingsColumns(g, portfolioValue, changeById, period)}
            rows={groupRows}
            rowKey={(r) => r.asset.id}
            sort={sort}
            sortHref={(key, dir) => `/investments${query({ sort: key, dir })}`}
            menu={(r) => {
              const option = options.get(r.asset.id);
              return option && <HoldingRowMenu asset={option} />;
            }}
            footer={
              <tr>
                <td className="l">Total</td>
                <td className="r">
                  <Amount
                    tone={gainClass(groupChange.gain)}
                    sub={
                      groupChange.absolute === null
                        ? undefined
                        : formatPercentNoPlus(groupChange.absolute * 100)
                    }
                    subTone={gainClass(groupChange.gain)}
                  >
                    {formatAmountSigned(groupChange.gain)}
                  </Amount>
                </td>
                <td className="r">
                  <Amount>{formatAmount(t.invested)}</Amount>
                </td>
                <td className="r">
                  <Amount>{formatAmount(t.value)}</Amount>
                </td>
                <td className="r">
                  <Amount
                    tone={gainClass(t.totalReturn)}
                    sub={formatReturn(t.ret)}
                    subTone={retTone(t.ret)}
                  >
                    {formatAmountSigned(t.totalReturn)}
                  </Amount>
                </td>
                <td className="r">
                  <Amount>
                    {portfolioValue ? ((t.value / portfolioValue) * 100).toFixed(2) : '0.00'}
                  </Amount>
                </td>
                <td />
              </tr>
            }
          />
        );
      })}
    </div>
  );
}
