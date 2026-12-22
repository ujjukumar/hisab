import { apiAuthErrorResponse, AuthError, requireAuth } from '@/lib/auth/session';
import { cell, csvResponse, rupees } from '@/lib/csv';
import { today } from '@/lib/domain/dates';
import { getFamilyOverview } from '@/lib/queries/family';

/** Read-only household summary, combined accounts, and combined holdings CSV scoped strictly to permitted profiles. */
export async function GET() {
  let profileIds: number[];
  let roleMap: Map<number, 'owner' | 'editor' | 'viewer'>;
  try {
    const session = await requireAuth();
    if (session.accessibleProfiles.length === 0) {
      throw new AuthError('NO_PROFILE', 'No accessible profile is assigned to your account.');
    }
    profileIds = session.accessibleProfiles.map((p) => p.id);
    roleMap = new Map(session.accessibleProfiles.map((p) => [p.id, p.role]));
  } catch (error) {
    return apiAuthErrorResponse(error);
  }

  const date = today();
  const data = await getFamilyOverview(profileIds, { roleByProfileId: roleMap, asOf: date });
  const lines: string[] = [
    [
      'family_total',
      cell('All accessible profiles'),
      cell('Household total'),
      cell(`${data.members.length} profiles`),
      cell(`${data.monthLabel} net savings ${rupees(data.monthCashflow.netSavings)}`),
      rupees(data.totals.invested),
      rupees(data.totals.investments),
      rupees(data.totals.netWorth),
      data.totals.netWorth > 0 ? '100.0' : '',
    ].join(','),
    ...data.members.map((m) =>
      [
        'member',
        cell(m.name),
        cell(m.name),
        cell(m.role ?? ''),
        cell(`cash ${rupees(m.cash)}, investments ${rupees(m.investments)}`),
        rupees(m.invested),
        rupees(m.investments),
        rupees(m.netWorth),
        m.sharePct === null ? '' : m.sharePct.toFixed(1),
      ].join(','),
    ),
    ...data.accounts.map((a) =>
      [
        'account',
        cell(a.profileName),
        cell(a.name),
        cell(a.type),
        cell(a.note),
        '',
        '',
        rupees(a.balanceInr),
        '',
      ].join(','),
    ),
    ...data.holdings.map((h) =>
      [
        'holding',
        cell(h.profileName),
        cell(h.name),
        cell(`${h.typeLabel} (${h.assetClass})`),
        cell(h.accountRef),
        rupees(h.invested),
        rupees(h.currentValue),
        rupees(h.unrealizedGain),
        h.weightPct === null ? '' : h.weightPct.toFixed(1),
      ].join(','),
    ),
  ];

  return csvResponse(
    `family-summary-${date}.csv`,
    'section,profile,name,category_or_type,detail,invested_inr,value_inr,amount_or_net_worth_inr,share_pct',
    lines,
  );
}
