import { apiAuthErrorResponse, requireProfileAccess } from '@/lib/auth/session';
import { cell, csvResponse, rupees } from '@/lib/csv';
import { TAX_BUCKET_META, TAX_CATEGORY_LABELS } from '@/lib/domain/capitalGains';
import { getCapitalGainsData } from '@/lib/queries/capitalGains';

/** Capital gains matched ledger (FIFO + same-day intraday) as CSV. Amounts are rupees. */
export async function GET(request: Request) {
  let profileId: number;
  try {
    profileId = (await requireProfileAccess({ write: false })).activeProfile.id;
  } catch (error) {
    return apiAuthErrorResponse(error);
  }
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const { fyLabel, report } = await getCapitalGainsData(profileId, params);
  const slug = fyLabel.toLowerCase().replace(/[^a-z0-9]+/g, '-');

  return csvResponse(
    `capital-gains-${slug}.csv`,
    'investment,symbol,platform,tax_category,tax_bucket,gain_type,match_kind,buy_date,sell_date,holding_days,units,buy_value,sell_value,fees,gain_loss,turnover,provisional',
    report.realized.map((r) =>
      [
        cell(r.assetName),
        cell(r.symbolKey),
        cell(r.platformLabel),
        cell(TAX_CATEGORY_LABELS[r.taxCategory]),
        cell(TAX_BUCKET_META[r.bucket].label),
        cell(r.gainType),
        cell(r.matchKind),
        r.buyDate,
        r.sellDate,
        String(r.holdingDays),
        r.units,
        rupees(r.buyValue),
        rupees(r.sellValue),
        rupees(r.fees),
        rupees(r.gain),
        rupees(r.turnover),
        r.provisional ? 'yes' : 'no',
      ].join(','),
    ),
  );
}
