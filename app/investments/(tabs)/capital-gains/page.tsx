import { requireProfilePage } from '@/lib/auth/session';
import { Button, ButtonLink } from '@/components/Button/Button';
import { CapitalGainsView } from '@/components/CapitalGains/CapitalGainsTables';
import styles from '@/components/CapitalGains/CapitalGainsView.module.css';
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
        </FilterForm>

        <div className={styles.toolbarRow}>
          <details open={hasBfOverride} className={styles.bfDetails}>
            <summary className={styles.bfSummary}>
              Brought-forward losses override (Schedule CFL, ₹) — leave blank for automatic
            </summary>
            <form method="get" action="/investments/capital-gains" className={styles.bfForm}>
              <input type="hidden" name="fy" value={filters.fy} />
              {filters.platformKey && (
                <input type="hidden" name="platform" value={filters.platformKey} />
              )}
              {filters.taxCategory && <input type="hidden" name="cat" value={filters.taxCategory} />}
              {!filters.includeProvisional && <input type="hidden" name="provisional" value="0" />}
              {filters.slabRatePct !== null && (
                <input type="hidden" name="slab" value={filters.slabRatePct} />
              )}
              <div className={styles.bfField}>
                <TextField
                  label={`STCL (auto: ${formatINR(totals.autoBroughtForwardStcl)})`}
                  name="bfStcl"
                  inputMode="decimal"
                  placeholder="Auto"
                  defaultValue={filters.bfStcl}
                />
              </div>
              <div className={styles.bfField}>
                <TextField
                  label={`LTCL (auto: ${formatINR(totals.autoBroughtForwardLtcl)})`}
                  name="bfLtcl"
                  inputMode="decimal"
                  placeholder="Auto"
                  defaultValue={filters.bfLtcl}
                />
              </div>
              <div className={styles.bfField}>
                <TextField
                  label={`Intraday (auto: ${formatINR(totals.autoBroughtForwardIntradayLoss)})`}
                  name="bfIntraday"
                  inputMode="decimal"
                  placeholder="Auto"
                  defaultValue={filters.bfIntraday}
                />
              </div>
              <div className={styles.bfField}>
                <TextField
                  label={`F&O (auto: ${formatINR(totals.autoBroughtForwardFnoLoss)})`}
                  name="bfFno"
                  inputMode="decimal"
                  placeholder="Auto"
                  defaultValue={filters.bfFno}
                />
              </div>
              <Button type="submit" variant="secondary">
                Apply override
              </Button>
            </form>
          </details>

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
          surcharge and pre-2018 grandfathering.
        </p>
      </div>
    </div>
  );
}
