import { Card } from '@/components/Card/Card';
import { DonutSplit, type Slice } from '@/components/charts/Donut';
import { LineChart } from '@/components/charts/LineChart';
import { SegmentedLinks } from '@/components/Chips/Chips';
import {
  Amount,
  DataTable,
  tableSortHref,
  type Column,
  type TableSort,
} from '@/components/DataTable/DataTable';
import { Tag } from '@/components/Tag/Tag';
import { ASSET_CLASS_LABELS } from '@/lib/domain/assets';
import {
  formatAmount,
  formatAmountSigned,
  formatDate,
  formatINR,
  formatINRSigned,
  formatPercent,
  formatPercentNoPlus,
  formatReturn,
  gainClass,
  MINUS,
} from '@/lib/domain/format';
import { linePoints, seriesCadence } from '@/lib/domain/performance';
import type {
  FamilyAccountRow,
  FamilyHoldingRow,
  FamilyMemberSummary,
  FamilyOverview as FamilyOverviewData,
} from '@/lib/queries/family';
import { ACCOUNT_TYPE_LABELS } from '@/lib/validation/money';
import { OpenHoldingButton, OpenLedgerButton } from './FamilyActions';
import styles from './FamilyOverview.module.css';

const CLASS_COLORS: Record<FamilyHoldingRow['assetClass'], string> = {
  equity: 'var(--c1)',
  debt: 'var(--c2)',
  gold: 'var(--c5)',
  other: 'var(--c6)',
};

const ROLE_LABELS = {
  owner: 'Owner',
  editor: 'Editor',
  viewer: 'View-only',
} as const;

function initialOf(name: string): string {
  return name.trim().charAt(0).toUpperCase() || 'P';
}

function ProfileBadge({
  name,
  color,
}: {
  name: string;
  color: string;
}) {
  return (
    <span className={styles.profileTag}>
      <span
        className={styles.avatarSm}
        style={{ background: `var(--${color})` }}
        aria-hidden="true"
      >
        {initialOf(name)}
      </span>
      <span>{name}</span>
    </span>
  );
}

const accountColumns: Column<FamilyAccountRow>[] = [
  {
    key: 'profile',
    header: 'Profile',
    align: 'l',
    sortable: true,
    sortValue: (a) => a.profileName,
    cell: (a) => <ProfileBadge name={a.profileName} color={a.avatarColor} />,
  },
  {
    key: 'name',
    header: 'Account',
    sub: 'Type',
    align: 'l',
    sortable: true,
    sortValue: (a) => a.name,
    cell: (a) => (
      <div>
        <span>{a.name}</span>
        <span className={styles.holdingSub}>
          {ACCOUNT_TYPE_LABELS[a.type]}
          {a.dueDay ? ` · Bill due day ${a.dueDay}` : ''}
        </span>
      </div>
    ),
  },
  {
    key: 'balance',
    header: 'Balance',
    sortable: true,
    sortValue: (a) => a.balanceInr,
    cell: (a) => (
      <Amount tone={a.balanceInr < 0 ? 'neg' : ''}>
        {a.balanceInr < 0 ? `${MINUS}${formatAmount(Math.abs(a.balanceInr))}` : formatAmount(a.balanceInr)}
      </Amount>
    ),
  },
];

const holdingColumns: Column<FamilyHoldingRow>[] = [
  {
    key: 'profile',
    header: 'Profile',
    align: 'l',
    sortable: true,
    sortValue: (h) => h.profileName,
    cell: (h) => <ProfileBadge name={h.profileName} color={h.avatarColor} />,
  },
  {
    key: 'name',
    header: 'Investment',
    sub: 'Type',
    align: 'l',
    sortable: true,
    sortValue: (h) => h.name,
    cell: (h) => (
      <OpenHoldingButton
        profileId={h.profileId}
        assetId={h.assetId}
        name={h.name}
        sub={h.accountRef ? `${h.typeLabel} · ${h.accountRef}` : h.typeLabel}
      />
    ),
  },
  {
    key: 'class',
    header: 'Class',
    align: 'l',
    sortable: true,
    sortValue: (h) => ASSET_CLASS_LABELS[h.assetClass],
    cell: (h) => ASSET_CLASS_LABELS[h.assetClass],
  },
  {
    key: 'invested',
    header: 'Invested',
    sortable: true,
    sortValue: (h) => h.invested,
    cell: (h) => <Amount>{formatAmount(h.invested)}</Amount>,
  },
  {
    key: 'value',
    header: 'Current value',
    sortable: true,
    sortValue: (h) => h.currentValue,
    cell: (h) => <Amount>{formatAmount(h.currentValue)}</Amount>,
  },
  {
    key: 'gain',
    header: 'Unrealized',
    sortable: true,
    sortValue: (h) => h.unrealizedGain,
    cell: (h) => (
      <Amount
        tone={gainClass(h.unrealizedGain)}
        sub={h.unrealizedPct === null ? undefined : formatPercent(h.unrealizedPct, 1)}
      >
        {formatAmountSigned(h.unrealizedGain)}
      </Amount>
    ),
  },
  {
    key: 'weight',
    header: '% weight',
    sortable: true,
    sortValue: (h) => h.weightPct ?? -1,
    cell: (h) => (
      <Amount tone={h.weightPct === null ? 'muted' : ''}>
        {h.weightPct === null ? '—' : formatPercentNoPlus(h.weightPct, 1)}
      </Amount>
    ),
  },
];

function MemberBreakdownCard({
  member,
  showRole,
}: {
  member: FamilyMemberSummary;
  showRole: boolean;
}) {
  return (
    <Card className={styles.memberCard}>
      <div className={styles.memberHead}>
        <div className={styles.memberIdentity}>
          <span
            className={styles.avatar}
            style={{ background: `var(--${member.avatarColor})` }}
            aria-hidden="true"
          >
            {initialOf(member.name)}
          </span>
          <div>
            <h3 className={styles.memberName}>{member.name}</h3>
            {showRole && member.role && (
              <p className={styles.memberSub}>{ROLE_LABELS[member.role]}</p>
            )}
          </div>
        </div>
        <span className={styles.sharePill} data-amount title="Share of household net worth">
          {member.sharePct === null ? '—' : `${member.sharePct.toFixed(1)}%`}
        </span>
      </div>

      <div className={styles.memberWorth} data-amount>
        {formatINR(member.netWorth)}
      </div>

      <div className={styles.memberSplit}>
        <div>
          <span className={styles.splitLabel}>Cash &amp; bank</span>
          <span className={styles.splitValue} data-amount>
            {formatINR(member.cash)}
          </span>
        </div>
        <div>
          <span className={styles.splitLabel}>Investments</span>
          <span className={styles.splitValue} data-amount>
            {formatINR(member.investments)}
          </span>
        </div>
      </div>

      <div className={styles.memberFoot}>
        <span className={styles.counts}>
          {member.accountCount} {member.accountCount === 1 ? 'account' : 'accounts'} ·{' '}
          {member.holdingCount} {member.holdingCount === 1 ? 'holding' : 'holdings'}
        </span>
        <OpenLedgerButton profileId={member.id} profileName={member.name} />
      </div>
    </Card>
  );
}

export function FamilyOverview({
  data,
  showRoles,
  periodItems,
  accountSort,
  holdingSort,
  searchString,
}: {
  data: FamilyOverviewData;
  showRoles: boolean;
  periodItems: { href: string; label: string; current: boolean }[];
  accountSort?: TableSort;
  holdingSort?: TableSort;
  searchString: string;
}) {
  const allocationSlices: Slice[] = data.allocation
    .filter((s) => s.value > 0)
    .map((s) => ({
      name: s.label,
      value: s.value,
      color: CLASS_COLORS[s.assetClass],
    }));

  const worthPoints = data.netWorthPoints.map((pt) => ({
    date: pt.date,
    invested: pt.accounts,
    worth: pt.worth,
  }));

  const xirrLabel = formatReturn(data.totals.xirr);

  return (
    <div className="wrap page-body stack">
      <section aria-labelledby="family-members-heading" className="stack">
        <h2 id="family-members-heading">By family member</h2>
        <div className={styles.memberGrid}>
          {data.members.map((member) => (
            <MemberBreakdownCard key={member.id} member={member} showRole={showRoles} />
          ))}
        </div>
      </section>

      <div className="grid">
        <Card
          span={8}
          title="Combined net worth"
          sub={`Cash plus investments across ${data.members.length} profiles as of ${formatDate(data.asOf)}`}
          action={<SegmentedLinks label="Net worth period" items={periodItems} />}
        >
          <div className={styles.chartSummary}>
            <div>
              <span className={styles.summaryLabel}>Unrealized gain</span>
              <span
                className={`${styles.summaryVal} ${gainClass(data.totals.unrealizedGain)}`}
                data-amount
              >
                {formatINRSigned(data.totals.unrealizedGain)}
                {data.totals.unrealizedPct !== null
                  ? ` (${formatPercent(data.totals.unrealizedPct, 1)})`
                  : ''}
              </span>
            </div>
            <div>
              <span className={styles.summaryLabel}>Combined XIRR</span>
              <span className={styles.summaryVal} data-amount>
                {xirrLabel || '—'}
              </span>
            </div>
            <div>
              <span className={styles.summaryLabel}>All-time investment return</span>
              <span
                className={`${styles.summaryVal} ${gainClass(data.totals.allTimeReturn)}`}
                data-amount
              >
                {formatINRSigned(data.totals.allTimeReturn)}
              </span>
            </div>
          </div>
          <LineChart
            mode="netWorth"
            compact
            points={linePoints(worthPoints, seriesCadence(data.chartFrom, data.asOf))}
          />
          <div className={styles.fyRow}>
            <span>
              <strong>{data.fySummary.label}:</strong>{' '}
              <span data-amount>Income {formatINR(data.fySummary.income)}</span>
            </span>
            <span>
              <span data-amount>Spent {formatINR(data.fySummary.expense)}</span>
            </span>
            <span>
              <span data-amount>Saved {formatINRSigned(data.fySummary.netSavings)}</span>
            </span>
            <span>
              <span data-amount>Net invested {formatINRSigned(data.fySummary.netInvested)}</span>
            </span>
          </div>
        </Card>

        <Card span={4} title="Asset allocation" sub="Active holdings by asset class">
          {allocationSlices.length > 0 ? (
            <DonutSplit items={allocationSlices} label="Combined household asset allocation" />
          ) : (
            <p className={styles.emptyText}>No active holdings across these profiles yet.</p>
          )}
        </Card>
      </div>

      <DataTable
        title={`Combined accounts (${data.accounts.length})`}
        actions={<Tag tone="quiet">Read-only</Tag>}
        columns={accountColumns}
        rows={data.accounts}
        rowKey={(a) => `${a.profileId}-${a.id}`}
        sort={accountSort}
        sortHref={(key, dir) =>
          tableSortHref('/family', searchString, key, dir, 'acctSort', 'acctDir')
        }
        empty={<p>No active accounts across these profiles yet.</p>}
        footer={
          data.accounts.length > 0 && (
            <tr>
              <td className="l" colSpan={2}>
                Total cash &amp; bank (net of card dues)
              </td>
              <td className="r">
                <Amount tone={data.totals.cash < 0 ? 'neg' : ''}>
                  {data.totals.cash < 0
                    ? `${MINUS}${formatAmount(Math.abs(data.totals.cash))}`
                    : formatAmount(data.totals.cash)}
                </Amount>
              </td>
            </tr>
          )
        }
      />

      <DataTable
        title={`Combined holdings (${data.holdings.length})`}
        actions={<Tag tone="quiet">Click holding to inspect</Tag>}
        columns={holdingColumns}
        rows={data.holdings}
        rowKey={(h) => `${h.profileId}-${h.assetId}`}
        sort={holdingSort}
        sortHref={(key, dir) =>
          tableSortHref('/family', searchString, key, dir, 'holdSort', 'holdDir')
        }
        empty={<p>No active investments across these profiles yet.</p>}
        footer={
          data.holdings.length > 0 && (
            <tr>
              <td className="l" colSpan={3}>
                Total investments
              </td>
              <td className="r">
                <Amount>{formatAmount(data.totals.invested)}</Amount>
              </td>
              <td className="r">
                <Amount>{formatAmount(data.totals.investments)}</Amount>
              </td>
              <td className="r">
                <Amount
                  tone={gainClass(data.totals.unrealizedGain)}
                  sub={
                    data.totals.unrealizedPct === null
                      ? undefined
                      : formatPercent(data.totals.unrealizedPct, 1)
                  }
                >
                  {formatAmountSigned(data.totals.unrealizedGain)}
                </Amount>
              </td>
              <td className="r">
                <Amount>100.0</Amount>
              </td>
            </tr>
          )
        }
      />

      <p className="footnote">
        All amounts in ₹. Combined figures only include profiles you have access to. Cross-profile
        transfers remain in each profile&apos;s own ledger. Clicking any holding switches your
        session to that member&apos;s profile before opening its detail page.
      </p>
    </div>
  );
}
