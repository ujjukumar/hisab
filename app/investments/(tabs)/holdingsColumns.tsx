import {
  Amount,
  NameCell,
  tableStyles,
  type Column,
} from '@/components/DataTable/DataTable';
import { ASSET_TYPE_LABELS, GROUPS, maskRef } from '@/lib/domain/assets';
import {
  formatAmount,
  formatAmountSigned,
  formatDate,
  formatPercentNoPlus,
  formatReturn,
  formatTime,
  formatUnits,
  formatUSD,
  gainClass,
} from '@/lib/domain/format';
import { unitsAmount } from '@/lib/domain/holdings';
import { usdPrice } from '@/lib/domain/priceFeeds';
import type { Paise } from '@/lib/domain/money';
import { PERIOD_LABELS, type Period, type PeriodRow } from '@/lib/domain/performance';
import type { HoldingRow } from '@/lib/domain/portfolio';

export type Group = (typeof GROUPS)[number];

export const SORT_KEYS = [
  'name',
  'change',
  'changePercent',
  'cost',
  'costPerUnit',
  'value',
  'units',
  'share',
  'return',
  'returnRate',
] as const;

/** Price with two decimals, worked out with decimal maths rather than floats. */
const price = (p: string) => formatAmount(unitsAmount('1', p), 2);

/** '$141.44 (13,123.90)' before a USD holding's rupee price; empty for other holdings. */
function usdText(r: HoldingRow): string {
  if (r.asset.currency !== 'USD' || !r.price) return '';
  const usd = usdPrice(r.price.price, r.price.fxRate);
  return usd ? `${formatUSD(usd)} (${price(r.price.price)}) · ` : '';
}

export const retTone = (r: HoldingRow['ret']) => gainClass((r?.rate ?? 0) * 100);

export function holdingsColumns(
  g: Group,
  portfolioValue: Paise,
  changeById: Map<number, PeriodRow>,
  period: Period,
): Column<HoldingRow>[] {
  const costSub =
    g.key === 'stock'
      ? 'Cost per share'
      : g.key === 'mf' || g.key === 'gold'
        ? 'Cost per unit'
        : 'Principal';
  return [
    {
      key: 'name',
      header: 'Name',
      sub: g.key === 'mf' || g.key === 'stock' ? 'Last price' : g.nameSub,
      align: 'l',
      sortable: true,
      sortValue: (r) => r.asset.name,
      cell: (r) => (
        <NameCell
          href={`/investments/${r.asset.id}${period === '1d' ? '' : `?period=${period}`}`}
          name={
            <>
              {r.asset.name}
              {r.asset.archived === 1 ? (
                <span className={tableStyles.tag}>Archived</span>
              ) : (
                r.sold && <span className={tableStyles.tag}>Sold</span>
              )}
            </>
          }
          sub={
            r.sold || r.asset.valuation !== 'units'
              ? maskRef(r.asset.accountRef) || ASSET_TYPE_LABELS[r.asset.type]
              : r.price
                ? `${usdText(r)}${price(r.price.price)} on ${formatDate(r.price.date)}${r.price.updatedAt ? `, ${formatTime(r.price.updatedAt)}` : ''}`
                : r.holding.lastBuyPrice
                  ? `${price(r.holding.lastBuyPrice)}, price not updated`
                  : 'Price not updated'
          }
        />
      ),
    },
    {
      key: 'change',
      header: 'Change in period',
      sortOptions: [
        {
          key: 'change',
          header: 'Change in period',
          sub: PERIOD_LABELS[period],
          sortValue: (r) => changeById.get(r.asset.id)?.gain ?? null,
        },
        {
          key: 'changePercent',
          header: '% change',
          sortValue: (r) => changeById.get(r.asset.id)?.absolute ?? null,
        },
      ],
      cell: (r) => {
        const change = changeById.get(r.asset.id);
        return change ? (
          <Amount
            tone={gainClass(change.gain)}
            sub={change.absolute === null ? undefined : formatPercentNoPlus(change.absolute * 100)}
            subTone={gainClass(change.gain)}
          >
            {formatAmountSigned(change.gain)}
          </Amount>
        ) : null;
      },
    },
    {
      key: 'cost',
      header: 'Total cost',
      sortOptions: [
        {
          key: 'cost',
          header: 'Total cost',
          sortValue: (r) => (r.sold ? null : r.holding.cost),
        },
        {
          key: 'costPerUnit',
          header: costSub,
          sortValue: (r) =>
            r.sold || r.asset.valuation !== 'units' || r.holding.units.isZero()
              ? null
              : r.holding.cost / r.holding.units.toNumber(),
        },
      ],
      cell: (r) =>
        r.sold ? null : (
          <Amount
            sub={
              r.asset.valuation === 'units' && r.holding.units.gt(0)
                ? formatAmount(Math.round(r.holding.cost / r.holding.units.toNumber()), 2)
                : undefined
            }
          >
            {formatAmount(r.holding.cost)}
          </Amount>
        ),
    },
    {
      key: 'value',
      header: 'Current value',
      sortOptions: [
        {
          key: 'value',
          header: 'Current value',
          sortValue: (r) => r.value,
        },
        {
          key: 'units',
          header: 'Units',
          sortValue: (r) => (r.asset.valuation === 'units' ? r.holding.units.toNumber() : null),
        },
      ],
      cell: (r) => (
        <Amount
          sub={
            r.asset.valuation === 'units' && !r.sold
              ? `${formatUnits(r.holding.units.toNumber(), r.holding.units.isInteger() ? 0 : 3)} ${g.unitWord}`
              : undefined
          }
        >
          {formatAmount(r.value)}
        </Amount>
      ),
    },
    {
      key: 'return',
      header: 'Total return',
      sortOptions: [
        {
          key: 'return',
          header: 'Total return',
          sortValue: (r) => r.totalReturn,
        },
        {
          key: 'returnRate',
          header: 'Return % p.a.',
          sortValue: (r) => r.ret?.rate ?? null,
        },
      ],
      cell: (r) => (
        <Amount
          tone={gainClass(r.totalReturn)}
          sub={r.sold ? `Realised, ${formatReturn(r.ret)}` : formatReturn(r.ret)}
          subTone={retTone(r.ret)}
        >
          {formatAmountSigned(r.totalReturn)}
        </Amount>
      ),
    },
    {
      key: 'share',
      header: '% of portfolio',
      sortable: true,
      sortValue: (r) => (portfolioValue ? (r.value / portfolioValue) * 100 : 0),
      cell: (r) => (
        <Amount>{portfolioValue ? ((r.value / portfolioValue) * 100).toFixed(2) : '0.00'}</Amount>
      ),
    },
  ];
}
