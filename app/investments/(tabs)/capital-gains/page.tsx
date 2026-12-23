import { requireProfilePage } from '@/lib/auth/session';
import { ButtonLink } from '@/components/Button/Button';
import { CapitalGainsView } from '@/components/CapitalGains/CapitalGainsTables';
import { SelectField, TextField } from '@/components/Field/Field';
import { FilterForm } from '@/components/TransactionFilters/TransactionFilters';
import {
  ASSET_TAX_CATEGORIES,
  SLAB_RATE_OPTIONS,
  TAX_CATEGORY_LABELS,
} from '@/lib/domain/capitalGains';
import { formatINR } from '@/lib/domain/format';
import { getCapitalGainsData } from '@/lib/queries/capitalGains';

export default async function CapitalGainsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { activeProfile } = await requireProfilePage();
  const params = await searchParams;
  const data = await getCapitalGainsData(activeProfile.id, params);
  const { filters, fyOptions, fyLabel, report } = data;

  const exportParams = new URLSearchParams({ fy: String(filters.fy) });
  if (filters.platformKey) exportParams.set('platform', filters.platformKey);
  if (filters.taxCategory) exportParams.set('cat', filters.taxCategory);
  if (!filters.includeProvisional) exportParams.set('provisional', '0');
  if (filters.slabRatePct !== null) exportParams.set('slab', String(filters.slabRatePct));
  if (filters.bfStcl) exportParams.set('bfStcl', filters.bfStcl);
  if (filters.bfLtcl) exportParams.set('bfLtcl', filters.bfLtcl);
  if (filters.bfIntraday) exportParams.set('bfIntraday', filters.bfIntraday);
  if (filters.bfFno) exportParams.set('bfFno', filters.bfFno);

  const hasBfOverride = Boolean(
    filters.bfStcl || filters.bfLtcl || filters.bfIntraday || filters.bfFno,
  );
  const { totals } = report;

  return (
    <div className="wrap page-body">
      <div className="stack">
        <div
          style={{
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'space-between',
            gap: 'var(--space-md)',
            flexWrap: 'wrap',
          }}
        >
          <FilterForm
            path="/investments/capital-gains"
            label="Filter capital gains"
            values={{
              fy: String(filters.fy),
              platform: filters.platformKey ?? '',
              cat: filters.taxCategory ?? '',
              provisional: filters.includeProvisional ? '1' : '0',
              slab: filters.slabRatePct !== null ? String(filters.slabRatePct) : '',
              bfStcl: filters.bfStcl,
              bfLtcl: filters.bfLtcl,
              bfIntraday: filters.bfIntraday,
              bfFno: filters.bfFno,
            }}
          >
            <SelectField label="Financial year" name="fy" defaultValue={String(filters.fy)}>
              {fyOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </SelectField>
            <SelectField
              label="Platform"
              name="platform"
              defaultValue={filters.platformKey ?? ''}
            >
              <option value="">All platforms</option>
              {report.platforms.map((p) => (
                <option key={p.key} value={p.key}>
                  {p.label}
                </option>
              ))}
            </SelectField>
            <SelectField label="Tax category" name="cat" defaultValue={filters.taxCategory ?? ''}>
              <option value="">All categories</option>
              {ASSET_TAX_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {TAX_CATEGORY_LABELS[c]}
                </option>
              ))}
              <option value="intraday">{TAX_CATEGORY_LABELS.intraday}</option>
            </SelectField>
            <SelectField
              label="Provisional trades"
              name="provisional"
              defaultValue={filters.includeProvisional ? '1' : '0'}
            >
              <option value="1">Include</option>
              <option value="0">Settled only</option>
            </SelectField>
            <SelectField
              label="Slab rate (estimate)"
              name="slab"
              defaultValue={filters.slabRatePct !== null ? String(filters.slabRatePct) : ''}
            >
              <option value="">Not set</option>
              {SLAB_RATE_OPTIONS.map((rate) => (
                <option key={rate} value={rate}>
                  {rate}%
                </option>
              ))}
            </SelectField>
            <details
              open={hasBfOverride}
              style={{
                width: '100%',
                border: '1px solid var(--line)',
                borderRadius: 'var(--radius-inner)',
                background: 'var(--surface)',
                padding: 'var(--space-xs) var(--space-sm)',
              }}
            >
              <summary
                style={{
                  cursor: 'pointer',
                  fontSize: 'var(--text-sm)',
                  fontWeight: 500,
                  color: 'var(--text-2)',
                }}
              >
                Brought-forward losses override (Schedule CFL, ₹) — leave blank for automatic
              </summary>
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 'var(--space-sm)',
                  paddingTop: 'var(--space-sm)',
                }}
              >
                <TextField
                  label={`STCL (auto: ${formatINR(totals.autoBroughtForwardStcl)})`}
                  name="bfStcl"
                  inputMode="decimal"
                  placeholder="Auto"
                  defaultValue={filters.bfStcl}
                />
                <TextField
                  label={`LTCL (auto: ${formatINR(totals.autoBroughtForwardLtcl)})`}
                  name="bfLtcl"
                  inputMode="decimal"
                  placeholder="Auto"
                  defaultValue={filters.bfLtcl}
                />
                <TextField
                  label={`Intraday (auto: ${formatINR(totals.autoBroughtForwardIntradayLoss)})`}
                  name="bfIntraday"
                  inputMode="decimal"
                  placeholder="Auto"
                  defaultValue={filters.bfIntraday}
                />
                <TextField
                  label={`F&O (auto: ${formatINR(totals.autoBroughtForwardFnoLoss)})`}
                  name="bfFno"
                  inputMode="decimal"
                  placeholder="Auto"
                  defaultValue={filters.bfFno}
                />
              </div>
            </details>
          </FilterForm>

          {report.realized.length > 0 && (
            <ButtonLink
              variant="secondary"
              icon="download"
              download
              href={`/api/export/capital-gains?${exportParams.toString()}`}
            >
              Export CSV
            </ButtonLink>
          )}
        </div>

        <CapitalGainsView
          report={report}
          fyLabel={fyLabel}
          slabRatePct={filters.slabRatePct}
        />

        <p className="footnote">
          All amounts in ₹. Matched using FIFO per symbol and platform; same-day buys and sells for
          the same symbol on the same platform are paired as intraday (speculative business income).
          Fees shown are combined charges as recorded — STT is not separated from brokerage, so
          verify exact figures against your broker&apos;s tax P&amp;L before filing. Estimates exclude
          surcharge, pre-2018 grandfathering, and prior-year carried-forward losses.
        </p>
      </div>
    </div>
  );
}
