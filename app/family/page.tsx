import { redirect } from 'next/navigation';
import { ButtonLink } from '@/components/Button/Button';
import { tableSortFromParams } from '@/components/DataTable/DataTable';
import { FamilyOverview } from '@/components/FamilyOverview/FamilyOverview';
import { PageHead } from '@/components/PageHead/PageHead';
import { requirePageSession } from '@/lib/auth/session';
import { formatDate, formatReturn, formatShortINR, formatShortINRSigned, gainClass } from '@/lib/domain/format';
import { type Period } from '@/lib/domain/performance';
import { getFamilyOverview } from '@/lib/queries/family';
import { paramReader, type Params } from '@/lib/queries/money';

const FAMILY_PERIODS = [
  { value: '1w', label: '1W' },
  { value: '1m', label: '1M' },
  { value: '3m', label: '3M' },
  { value: '6m', label: '6M' },
  { value: '1y', label: '1Y' },
  { value: 'all', label: 'All' },
] as const satisfies readonly { value: Period; label: string }[];

const DEFAULT_PERIOD: Period = '1y';
const ACCT_SORT_KEYS = ['profile', 'name', 'balance'] as const;
const HOLD_SORT_KEYS = ['profile', 'name', 'class', 'invested', 'value', 'gain', 'weight'] as const;

export default async function FamilyPage({ searchParams }: { searchParams: Promise<Params> }) {
  const session = await requirePageSession();
  if (session.accessibleProfiles.length === 0) {
    redirect('/no-profile');
  }
  if (session.accessibleProfiles.length < 2) {
    redirect('/');
  }

  const rawParams = await searchParams;
  const params = paramReader(rawParams);
  const period: Period =
    FAMILY_PERIODS.find((p) => p.value === params.one('period'))?.value ?? DEFAULT_PERIOD;

  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(rawParams)) {
    if (typeof value === 'string') search.set(key, value);
    else if (Array.isArray(value)) value.forEach((item) => search.append(key, item));
  }

  const accountSort = tableSortFromParams(search, ACCT_SORT_KEYS, 'acctSort', 'acctDir');
  const holdingSort = tableSortFromParams(search, HOLD_SORT_KEYS, 'holdSort', 'holdDir');

  const roleMap = new Map(session.accessibleProfiles.map((p) => [p.id, p.role]));
  const data = await getFamilyOverview(
    session.accessibleProfiles.map((p) => p.id),
    { roleByProfileId: roleMap, period },
  );

  const periodHref = (nextPeriod: Period) => {
    const q = new URLSearchParams(search);
    if (nextPeriod === DEFAULT_PERIOD) q.delete('period');
    else q.set('period', nextPeriod);
    const qs = q.toString();
    return qs ? `/family?${qs}` : '/family';
  };

  const names = data.members.map((m) => m.name).join(', ');
  const xirrAside = formatReturn(data.totals.xirr);

  return (
    <>
      <PageHead
        title="All family"
        sub={`Combined read-only view across ${data.members.length} accessible profiles (${names}). Cross-profile transfers are counted in each profile's own ledger.`}
        actions={
          <ButtonLink variant="secondary" icon="download" download href="/api/export/family">
            Export CSV
          </ButtonLink>
        }
        stats={[
          {
            label: 'Household net worth',
            value: formatShortINR(data.totals.netWorth),
            aside: `As of ${formatDate(data.asOf)}`,
          },
          {
            label: 'Cash & bank',
            value: formatShortINR(data.totals.cash),
            aside: `${data.accounts.length} active ${data.accounts.length === 1 ? 'account' : 'accounts'}`,
            tone: data.totals.cash < 0 ? 'neg' : '',
          },
          {
            label: 'Investments',
            value: formatShortINR(data.totals.investments),
            aside: xirrAside
              ? `${formatShortINR(data.totals.invested)} invested · ${xirrAside}`
              : `${formatShortINR(data.totals.invested)} invested`,
          },
          {
            label: data.monthLabel,
            value: formatShortINRSigned(data.monthCashflow.netSavings),
            aside: `${formatShortINR(data.monthCashflow.income)} in · ${formatShortINR(data.monthCashflow.expense)} out`,
            tone: gainClass(data.monthCashflow.netSavings),
          },
        ]}
      />
      <FamilyOverview
        data={data}
        showRoles={session.user.role === 'member'}
        periodItems={FAMILY_PERIODS.map((p) => ({
          href: periodHref(p.value),
          label: p.label,
          current: p.value === period,
        }))}
        accountSort={accountSort}
        holdingSort={holdingSort}
        searchString={search.toString()}
      />
    </>
  );
}
