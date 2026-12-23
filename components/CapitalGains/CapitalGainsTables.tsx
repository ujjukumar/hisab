'use client';

import { useState } from 'react';
import {
  Amount,
  DataTable,
  DateCell,
  NameCell,
  type Column,
  type SortDirection,
} from '@/components/DataTable/DataTable';
import {
  CESS_RATE_PCT,
  TAX_BUCKET_META,
  TAX_CATEGORY_LABELS,
  type AssetGainSummary,
  type BucketSummary,
  type CapitalGainsReport,
  type MatchKind,
  type RealizedGainRow,
} from '@/lib/domain/capitalGains';
import {
  formatAmount,
  formatDate,
  formatINR,
  formatINRSigned,
  formatUnits,
  gainClass,
} from '@/lib/domain/format';
import styles from './CapitalGainsView.module.css';

const MATCH_LABELS: Record<MatchKind, string> = {
  fifo: 'FIFO',
  paired_intraday: 'Same-day paired',
  recorded_intraday: 'Recorded intraday',
};

function signedAmount(paise: number) {
  if (paise === 0) return '0';
  return `${paise < 0 ? '−' : '+'}${formatAmount(Math.abs(paise))}`;
}

function gainBadge(row: RealizedGainRow) {
  const short = TAX_BUCKET_META[row.bucket].shortLabel;
  return (
    <span className={styles.matchMeta}>
      <span className={row.gainType === 'intraday' ? `${styles.badge} ${styles.badgePrimary}` : styles.badge}>
        {short}
      </span>
      <span className={styles.badge}>{MATCH_LABELS[row.matchKind]}</span>
      {row.provisional && (
        <span className={`${styles.badge} ${styles.badgeWarn}`}>Provisional</span>
      )}
    </span>
  );
}

export function CapitalGainsView({
  report,
  fyLabel,
  slabRatePct,
}: {
  report: CapitalGainsReport;
  fyLabel: string;
  slabRatePct: number | null;
}) {
  const [tab, setTab] = useState<'trades' | 'assets'>('trades');
  const [tradeSort, setTradeSort] = useState<{ key: string; dir: SortDirection }>({
    key: 'sellDate',
    dir: 'desc',
  });
  const [assetSort, setAssetSort] = useState<{ key: string; dir: SortDirection }>({
    key: 'totalGain',
    dir: 'desc',
  });

  const { totals } = report;
  const activeBuckets = report.buckets.filter(
    (b) => b.count > 0 || b.grossGain > 0 || b.grossLoss > 0 || b.exemptionApplied > 0,
  );
  const exemptionPct =
    totals.exemptionLimit > 0
      ? Math.min(100, Math.round((totals.exemptionUsed / totals.exemptionLimit) * 100))
      : 0;

  const bucketColumns: Column<BucketSummary>[] = [
    {
      key: 'label',
      header: 'Tax bucket',
      align: 'l',
      cell: (b) => <NameCell name={b.label} sub={b.section} />,
    },
    {
      key: 'count',
      header: 'Trades',
      cell: (b) => <Amount tone="muted">{b.count}</Amount>,
    },
    {
      key: 'grossGain',
      header: 'Gains',
      cell: (b) => <Amount tone={b.grossGain ? 'pos' : 'muted'}>{formatAmount(b.grossGain)}</Amount>,
    },
    {
      key: 'grossLoss',
      header: 'Losses',
      cell: (b) => (
        <Amount tone={b.grossLoss ? 'neg' : 'muted'}>
          {b.grossLoss ? `−${formatAmount(b.grossLoss)}` : '0'}
        </Amount>
      ),
    },
    {
      key: 'setOff',
      header: 'Set-off',
      cell: (b) => (
        <Amount tone={b.setOffApplied ? '' : 'muted'}>
          {b.setOffApplied ? signedAmount(b.setOffApplied) : '—'}
        </Amount>
      ),
    },
    {
      key: 'exemption',
      header: 'Exemption',
      cell: (b) => (
        <Amount tone={b.exemptionApplied ? '' : 'muted'}>
          {b.exemptionApplied ? `−${formatAmount(b.exemptionApplied)}` : '—'}
        </Amount>
      ),
    },
    {
      key: 'taxable',
      header: 'Taxable',
      cell: (b) => <Amount tone={b.taxable ? '' : 'muted'}>{formatAmount(b.taxable)}</Amount>,
    },
    {
      key: 'rate',
      header: 'Rate',
      cell: (b) => (
        <span className={styles.numMuted}>
          {b.ratePct !== null ? `${b.ratePct}%` : 'Slab'}
        </span>
      ),
    },
    {
      key: 'tax',
      header: 'Est. tax',
      cell: (b) => (
        <Amount tone={b.estimatedTax ? '' : 'muted'}>
          {b.ratePct === null && b.taxable > 0 ? 'Pick slab' : formatAmount(b.estimatedTax)}
        </Amount>
      ),
    },
  ];

  const tradeColumns: Column<RealizedGainRow>[] = [
    {
      key: 'assetName',
      header: 'Investment',
      align: 'l',
      sortable: true,
      sortValue: (r) => r.assetName,
      cell: (r) => (
        <NameCell
          href={`/investments/${r.assetId}`}
          name={r.assetName}
          sub={
            <>
              {r.platformLabel} · {TAX_CATEGORY_LABELS[r.taxCategory]}
            </>
          }
        />
      ),
    },
    {
      key: 'match',
      header: 'Type',
      align: 'l',
      sortable: true,
      sortValue: (r) => `${TAX_BUCKET_META[r.bucket].shortLabel}-${r.matchKind}`,
      cell: (r) => gainBadge(r),
    },
    {
      key: 'sellDate',
      header: 'Sell / buy date',
      align: 'l',
      sortable: true,
      sortValue: (r) => r.sellDate,
      cell: (r) => (
        <span className={styles.dateStack}>
          <DateCell>{formatDate(r.sellDate)}</DateCell>
          {r.matchKind === 'fifo' && (
            <span className={styles.dateSub}>Bought {formatDate(r.buyDate)}</span>
          )}
        </span>
      ),
    },
    {
      key: 'holdingDays',
      header: 'Held',
      sortable: true,
      sortValue: (r) => r.holdingDays,
      cell: (r) => (
        <span className={styles.numMuted}>
          {r.matchKind === 'fifo' ? `${r.holdingDays} d` : 'Same day'}
        </span>
      ),
    },
    {
      key: 'units',
      header: 'Units',
      sortable: true,
      sortValue: (r) => Number(r.units),
      cell: (r) => {
        const n = Number(r.units);
        return <Amount>{formatUnits(n, Number.isInteger(n) ? 0 : 3)}</Amount>;
      },
    },
    {
      key: 'buyValue',
      header: 'Buy value',
      sortable: true,
      sortValue: (r) => r.buyValue,
      cell: (r) => <Amount>{formatAmount(r.buyValue)}</Amount>,
    },
    {
      key: 'sellValue',
      header: 'Sell value',
      sortable: true,
      sortValue: (r) => r.sellValue,
      cell: (r) => <Amount>{formatAmount(r.sellValue)}</Amount>,
    },
    {
      key: 'fees',
      header: 'Fees',
      sortable: true,
      sortValue: (r) => r.fees,
      cell: (r) => <Amount tone="muted">{formatAmount(r.fees)}</Amount>,
    },
    {
      key: 'gain',
      header: 'Gain / loss',
      sortable: true,
      sortValue: (r) => r.gain,
      cell: (r) => (
        <Amount tone={gainClass(r.gain)}>{signedAmount(r.gain)}</Amount>
      ),
    },
  ];

  const assetColumns: Column<AssetGainSummary>[] = [
    {
      key: 'assetName',
      header: 'Investment',
      align: 'l',
      sortable: true,
      sortValue: (r) => r.assetName,
      cell: (r) => (
        <NameCell
          href={`/investments/${r.assetId}`}
          name={r.assetName}
          sub={
            <>
              {r.platformLabel} · {TAX_CATEGORY_LABELS[r.taxCategory]}
            </>
          }
        />
      ),
    },
    {
      key: 'trades',
      header: 'Matches',
      sortable: true,
      sortValue: (r) => r.trades,
      cell: (r) => <Amount tone="muted">{r.trades}</Amount>,
    },
    {
      key: 'stcg',
      header: 'STCG',
      sortable: true,
      sortValue: (r) => r.stcg,
      cell: (r) => <Amount tone={r.stcg ? gainClass(r.stcg) : 'muted'}>{signedAmount(r.stcg)}</Amount>,
    },
    {
      key: 'ltcg',
      header: 'LTCG',
      sortable: true,
      sortValue: (r) => r.ltcg,
      cell: (r) => <Amount tone={r.ltcg ? gainClass(r.ltcg) : 'muted'}>{signedAmount(r.ltcg)}</Amount>,
    },
    {
      key: 'intraday',
      header: 'Intraday',
      sortable: true,
      sortValue: (r) => r.intraday,
      cell: (r) => (
        <Amount tone={r.intraday ? gainClass(r.intraday) : 'muted'}>
          {signedAmount(r.intraday)}
        </Amount>
      ),
    },
    {
      key: 'fno',
      header: 'F&O',
      sortable: true,
      sortValue: (r) => r.fno,
      cell: (r) => <Amount tone={r.fno ? gainClass(r.fno) : 'muted'}>{signedAmount(r.fno)}</Amount>,
    },
    {
      key: 'fees',
      header: 'Fees',
      sortable: true,
      sortValue: (r) => r.fees,
      cell: (r) => <Amount tone="muted">{formatAmount(r.fees)}</Amount>,
    },
    {
      key: 'totalGain',
      header: 'Total',
      sortable: true,
      sortValue: (r) => r.totalGain,
      cell: (r) => <Amount tone={gainClass(r.totalGain)}>{signedAmount(r.totalGain)}</Amount>,
    },
  ];

  const carryParts = [
    totals.carryForwardStcl > 0 && `STCL ${formatINR(totals.carryForwardStcl)}`,
    totals.carryForwardLtcl > 0 && `LTCL ${formatINR(totals.carryForwardLtcl)}`,
    totals.carryForwardIntradayLoss > 0 && `Intraday ${formatINR(totals.carryForwardIntradayLoss)}`,
    totals.carryForwardFnoLoss > 0 && `F&O ${formatINR(totals.carryForwardFnoLoss)}`,
  ].filter(Boolean);

  const bfParts = [
    totals.broughtForwardStcl > 0 && `STCL ${formatINR(totals.broughtForwardStcl)}`,
    totals.broughtForwardLtcl > 0 && `LTCL ${formatINR(totals.broughtForwardLtcl)}`,
    totals.broughtForwardIntradayLoss > 0 && `Intraday ${formatINR(totals.broughtForwardIntradayLoss)}`,
    totals.broughtForwardFnoLoss > 0 && `F&O ${formatINR(totals.broughtForwardFnoLoss)}`,
  ].filter(Boolean);

  return (
    <div className="stack">
      <div className={styles.summaryGrid}>
        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>Short-term (STCG)</span>
          <span className={`${styles.kpiValue} ${gainClass(totals.stcg)}`} data-amount>
            {formatINRSigned(totals.stcg)}
          </span>
          <span className={styles.kpiSub}>FIFO matched prior-day lots</span>
        </div>

        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>Long-term (LTCG)</span>
          <span className={`${styles.kpiValue} ${gainClass(totals.ltcg)}`} data-amount>
            {formatINRSigned(totals.ltcg)}
          </span>
          <span className={styles.kpiSub}>
            Sec 112A used: {formatINR(totals.exemptionUsed)} of {formatINR(totals.exemptionLimit)}
          </span>
          <div className={styles.kpiProgress} aria-hidden="true">
            <span className={styles.kpiProgressFill} style={{ width: `${exemptionPct}%` }} />
          </div>
        </div>

        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>Intraday (speculative)</span>
          <span className={`${styles.kpiValue} ${gainClass(totals.intraday)}`} data-amount>
            {formatINRSigned(totals.intraday)}
          </span>
          <span className={styles.kpiSub}>
            Turnover {formatINR(totals.intradayTurnover)} (tax audit sum)
          </span>
        </div>

        {(totals.fno !== 0 || totals.fnoTurnover > 0) && (
          <div className={styles.kpiCard}>
            <span className={styles.kpiLabel}>F&amp;O (non-speculative)</span>
            <span className={`${styles.kpiValue} ${gainClass(totals.fno)}`} data-amount>
              {formatINRSigned(totals.fno)}
            </span>
            <span className={styles.kpiSub}>
              Turnover {formatINR(totals.fnoTurnover)}
            </span>
          </div>
        )}

        <div className={styles.kpiCard}>
          <span className={styles.kpiLabel}>Estimated tax</span>
          <span className={styles.kpiValue} data-amount>
            {formatINR(totals.totalEstimatedTax)}
          </span>
          <span className={styles.kpiSub}>
            {slabRatePct !== null
              ? `Includes ${CESS_RATE_PCT}% cess · ${slabRatePct}% slab`
              : `Includes ${CESS_RATE_PCT}% cess · fixed rates only`}
          </span>
        </div>
      </div>

      {(report.unmatchedSells.length > 0 ||
        totals.provisionalCount > 0 ||
        report.reviewAssets.length > 0 ||
        report.mixedPlatformAssets.length > 0 ||
        bfParts.length > 0 ||
        carryParts.length > 0) && (
        <div className={styles.notices} role="region" aria-label="Tax calculation notes">
          {bfParts.length > 0 && (
            <div className={styles.notice}>
              <span className={styles.noticeTitle}>Brought-forward losses applied (Schedule BFLA)</span>
              <span>
                {bfParts.join(' · ')}. Set off against highest-tax non-exempt buckets first, keeping
                the {formatINR(totals.exemptionLimit)} Sec 112A equity LTCG exemption untouched.
              </span>
            </div>
          )}

          {report.mixedPlatformAssets.length > 0 && (
            <div className={styles.notice}>
              <span className={styles.noticeTitle}>
                Set platform on {report.mixedPlatformAssets.length} mixed-source investment
                {report.mixedPlatformAssets.length === 1 ? '' : 's'}
              </span>
              <span>
                These have both Dhan-synced and manual/imported trades without an explicit platform
                name, so same-day trades across them will not pair as intraday until you set{' '}
                <strong>Platform or broker</strong>:{' '}
                {report.mixedPlatformAssets.map((a) => a.assetName).join(', ')}.
              </span>
            </div>
          )}
          {report.unmatchedSells.length > 0 && (
            <div className={styles.notice}>
              <span className={styles.noticeTitle}>
                {report.unmatchedSells.length} unmatched sell{' '}
                {report.unmatchedSells.length === 1 ? 'row' : 'rows'} (missing buy history)
              </span>
              <ul className={styles.noticeList}>
                {report.unmatchedSells.slice(0, 6).map((u) => (
                  <li key={u.key}>
                    {u.assetName} ({u.platformLabel}) on {formatDate(u.date)}: {u.units} units,
                    proceeds {formatINR(u.proceeds)}
                  </li>
                ))}
                {report.unmatchedSells.length > 6 && (
                  <li>And {report.unmatchedSells.length - 6} more. Add the earlier buy rows to complete FIFO matching.</li>
                )}
              </ul>
            </div>
          )}

          {totals.provisionalCount > 0 && (
            <div className={styles.notice}>
              <span className={styles.noticeTitle}>
                Includes {totals.provisionalCount} provisional trade
                {totals.provisionalCount === 1 ? '' : 's'}
              </span>
              <span>
                Live broker trades have zero charges until settled EOD sync updates them. Toggle
                Provisional trades above to exclude them.
              </span>
            </div>
          )}

          {report.reviewAssets.length > 0 && (
            <div className={styles.notice}>
              <span className={styles.noticeTitle}>Check tax category for {report.reviewAssets.length} investment{report.reviewAssets.length === 1 ? '' : 's'}</span>
              <span>
                Inferred automatically from kind and asset class. Edit an investment to override if it
                is a hybrid, arbitrage, international or gold fund:{' '}
                {report.reviewAssets.map((a) => `${a.assetName} (${TAX_CATEGORY_LABELS[a.taxCategory]})`).join(', ')}.
              </span>
            </div>
          )}

          {carryParts.length > 0 && (
            <div className={styles.notice}>
              <span className={styles.noticeTitle}>Unabsorbed losses to carry forward</span>
              <span>{carryParts.join(' · ')}.</span>
            </div>
          )}
        </div>
      )}

      <DataTable
        title={`Tax summary · ${fyLabel}`}
        columns={bucketColumns}
        rows={activeBuckets}
        rowKey={(b) => b.bucket}
        empty={
          <div className={styles.emptyWrap}>
            No realized sales, intraday trades, or F&amp;O entries in {fyLabel}.
          </div>
        }
        footer={
          activeBuckets.length > 0 && (
            <>
              <tr>
                <td className="l">Tax before cess</td>
                <td className="r" colSpan={7} />
                <td className="r">
                  <Amount>{formatAmount(totals.totalTaxBeforeCess)}</Amount>
                </td>
              </tr>
              <tr>
                <td className="l">Health &amp; education cess ({CESS_RATE_PCT}%)</td>
                <td className="r" colSpan={7} />
                <td className="r">
                  <Amount>{formatAmount(totals.cess)}</Amount>
                </td>
              </tr>
              <tr>
                <td className="l">Total estimated tax</td>
                <td className="r" colSpan={7} />
                <td className="r">
                  <Amount>{formatAmount(totals.totalEstimatedTax)}</Amount>
                </td>
              </tr>
            </>
          )
        }
      />

      <div className={styles.detailBar}>
        <div className={styles.tabRow} role="tablist" aria-label="Capital gains breakdown view">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'trades'}
            className={`${styles.tabBtn} ${tab === 'trades' ? styles.tabBtnActive : ''}`}
            onClick={() => setTab('trades')}
          >
            Matched trades ({report.realized.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'assets'}
            className={`${styles.tabBtn} ${tab === 'assets' ? styles.tabBtnActive : ''}`}
            onClick={() => setTab('assets')}
          >
            By investment ({report.byAsset.length})
          </button>
        </div>
      </div>

      {tab === 'trades' ? (
        <DataTable
          title={`Matched trades (${report.realized.length})`}
          columns={tradeColumns}
          rows={report.realized}
          rowKey={(r) => r.key}
          sort={tradeSort}
          onSort={(key, dir) => setTradeSort({ key, dir })}
          empty={
            <div className={styles.emptyWrap}>
              No matched trades for these filters in {fyLabel}.
            </div>
          }
        />
      ) : (
        <DataTable
          title={`By investment (${report.byAsset.length})`}
          columns={assetColumns}
          rows={report.byAsset}
          rowKey={(r) => `${r.assetId}-${r.platformLabel}`}
          sort={assetSort}
          onSort={(key, dir) => setAssetSort({ key, dir })}
          empty={
            <div className={styles.emptyWrap}>
              No realized investments for these filters in {fyLabel}.
            </div>
          }
        />
      )}
    </div>
  );
}
