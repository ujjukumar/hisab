'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/Button/Button';
import { SelectField } from '@/components/Field/Field';
import { useToast } from '@/components/Toast/Toast';
import {
  clearDhanSyncedTrades,
  getDhanHoldingsReconciliation,
  previewDhanSync,
  syncDhanAccount,
  type DhanAccountStatus,
  type DhanHoldingDiff,
  type DhanPreviewItem,
  type DhanPreviewResult,
  type DhanSyncResult,
} from '@/lib/actions/dhanSync';
import { backfillUpstoxPrices } from '@/lib/actions/prices';
import { formatAmount, formatDate } from '@/lib/domain/format';
import styles from './DhanSyncPanel.module.css';

type Props = {
  accounts: DhanAccountStatus[];
  moneyAccounts?: { id: number; name: string }[];
  profileNames: Record<number, string>;
  upstoxConfigured: boolean;
};

function defaultDhanWalletId(moneyAccounts: { id: number; name: string }[]): string {
  const exact = moneyAccounts.find((a) => a.name.trim().toLowerCase() === 'dhan wallet');
  if (exact) return String(exact.id);
  const fallback = moneyAccounts.find((a) => a.name.trim().toLowerCase() === 'dhan');
  return fallback ? String(fallback.id) : '';
}

function defaultDhanUsWalletId(moneyAccounts: { id: number; name: string }[]): string {
  const found = moneyAccounts.find((a) => /dhan.*usa|usa.*dhan/i.test(a.name.trim()));
  return found ? String(found.id) : '';
}

export function DhanSyncPanel({
  accounts,
  moneyAccounts = [],
  profileNames,
  upstoxConfigured,
}: Props) {
  const toast = useToast();
  const router = useRouter();
  const [pending, start] = useTransition();
  const [showDates, setShowDates] = useState(false);
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [linkedAccountId, setLinkedAccountId] = useState(() => defaultDhanWalletId(moneyAccounts));
  const [usLinkedAccountId, setUsLinkedAccountId] = useState(() =>
    defaultDhanUsWalletId(moneyAccounts),
  );
  const [lastResults, setLastResults] = useState<Extract<DhanSyncResult, { ok: true }>[]>([]);
  const [previews, setPreviews] = useState<Extract<DhanPreviewResult, { ok: true }>[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [reconcile, setReconcile] = useState<{
    accountKey: string;
    items: DhanHoldingDiff[];
  } | null>(null);
  const [mismatchesOnly, setMismatchesOnly] = useState(true);

  if (!accounts.length) {
    return (
      <div className={styles.panel}>
        <p className="muted">
          No Dhan accounts linked to this profile. Dhan sync supports Indian NSE/BSE/F&amp;O and US
          stock/ETF accounts configured via <code>DHAN_ACCOUNTS_JSON</code> in{' '}
          <code>.env.local</code>.
        </p>
      </div>
    );
  }

  const rangeOpts = () => ({
    ...(fromDate ? { fromDate } : {}),
    ...(toDate ? { toDate } : {}),
  });

  const loadPreview = (targetKeys: string[], mode: 'eod' | 'live') => {
    if (pending) return;
    start(async () => {
      const nextPreviews: Extract<DhanPreviewResult, { ok: true }>[] = [];
      const errors: string[] = [];
      for (const accountKey of targetKeys) {
        const res = await previewDhanSync({
          accountKey,
          mode,
          ...(mode === 'eod' ? rangeOpts() : {}),
        });
        if (res.ok) nextPreviews.push(res);
        else errors.push(`${accountKey}: ${res.message}`);
      }
      if (errors.length) toast(errors.join(' '));
      setPreviews(nextPreviews);
      setLastResults([]);
      const defaultChecked = new Set<string>();
      for (const p of nextPreviews) {
        for (const item of p.items) {
          if (item.status === 'new' || item.status === 'update') {
            defaultChecked.add(`${p.accountKey}::${item.externalId}`);
          }
        }
      }
      setSelectedIds(defaultChecked);
    });
  };

  const handleSyncAll = (mode: 'eod' | 'live') => {
    loadPreview(
      accounts.map((a) => a.key),
      mode,
    );
  };

  const handleSyncOne = (accountKey: string, mode: 'eod' | 'live') => {
    loadPreview([accountKey], mode);
  };

  const handleApproveImport = () => {
    if (pending || !previews.length) return;
    start(async () => {
      const okRows: Extract<DhanSyncResult, { ok: true }>[] = [];
      const errMsgs: string[] = [];
      for (const p of previews) {
        const approvedExternalIds = p.items
          .filter((item) => selectedIds.has(`${p.accountKey}::${item.externalId}`))
          .map((item) => item.externalId);
        if (!approvedExternalIds.length) continue;
        const res = await syncDhanAccount({
          accountKey: p.accountKey,
          mode: p.mode,
          fromDate: p.fromDate,
          toDate: p.toDate,
          approvedExternalIds,
          ...(moneyAccounts.length > 0
            ? {
                accountId: linkedAccountId ? Number(linkedAccountId) : null,
                usAccountId: usLinkedAccountId ? Number(usLinkedAccountId) : null,
              }
            : {}),
        });
        if (res.ok) okRows.push(res);
        else errMsgs.push(`${p.accountKey}: ${res.message}`);
      }
      setLastResults(okRows);
      setPreviews([]);
      setSelectedIds(new Set());
      if (errMsgs.length) {
        toast(errMsgs.join(' '));
      } else {
        const totalImp = okRows.reduce((s, r) => s + r.imported, 0);
        const totalUpd = okRows.reduce((s, r) => s + r.updated, 0);
        toast(`Approved & imported: ${totalImp} new, ${totalUpd} updated`);
      }
      router.refresh();
    });
  };

  const toggleItem = (accountKey: string, externalId: string) => {
    const key = `${accountKey}::${externalId}`;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleCheckHoldings = (accountKey: string) => {
    if (pending) return;
    start(async () => {
      const res = await getDhanHoldingsReconciliation(accountKey);
      if (!res.ok) {
        toast(res.message);
        return;
      }
      setReconcile({ accountKey: res.accountKey, items: res.items });
      const hasMismatches = res.items.some((i) => i.status !== 'match');
      setMismatchesOnly(hasMismatches);
    });
  };

  const handleBackfill = () => {
    if (pending) return;
    start(async () => {
      const res = await backfillUpstoxPrices();
      toast(
        res.ok
          ? `Backfilled ${res.updated} daily prices from first buy date`
          : res.message,
      );
      if (res.ok) router.refresh();
    });
  };

  const handleClearDhan = (accountKey: string) => {
    if (pending) return;
    start(async () => {
      const res = await clearDhanSyncedTrades(accountKey);
      if (!res.ok) {
        toast(res.message);
        return;
      }
      setLastResults([]);
      toast(`Removed ${res.deleted} Dhan-synced transactions`);
      router.refresh();
    });
  };

  const totalAssetsCreated = lastResults.reduce((s, r) => s + r.assetsCreated, 0);
  const allWarnings = lastResults.flatMap((r) =>
    r.warnings.map((w) => `[${r.accountKey}] ${w}`),
  );

  const visibleItems = reconcile
    ? mismatchesOnly
      ? reconcile.items.filter((i) => i.status !== 'match')
      : reconcile.items
    : [];
  const mismatchCount = reconcile
    ? reconcile.items.filter((i) => i.status !== 'match').length
    : 0;

  return (
    <div className={styles.panel}>
      <div className={styles.topBar}>
        <Button
          type="button"
          variant="primary"
          aria-disabled={pending}
          onClick={() => handleSyncAll('eod')}
        >
          {pending ? 'Syncing…' : 'Sync all accounts (EOD)'}
        </Button>
        <Button
          type="button"
          variant="secondary"
          aria-disabled={pending}
          onClick={() => handleSyncAll('live')}
        >
          Refresh live trades
        </Button>
        <Button
          type="button"
          variant="secondary"
          onClick={() => setShowDates((v) => !v)}
        >
          {showDates ? 'Hide date range' : 'Custom date range'}
        </Button>
      </div>

      {showDates && (
        <div className={styles.rangeRow}>
          <label className={styles.dateField}>
            From date
            <input
              type="date"
              value={fromDate}
              onChange={(e) => setFromDate(e.currentTarget.value)}
            />
          </label>
          <label className={styles.dateField}>
            To date
            <input
              type="date"
              value={toDate}
              onChange={(e) => setToDate(e.currentTarget.value)}
            />
          </label>
        </div>
      )}

      <p className="muted">
        Fetching trades only previews changes—nothing is saved until you review and approve below.
      </p>

      <div className={styles.accountList}>
        {accounts.map((acc) => (
          <div key={acc.key} className={styles.accountRow}>
            <div className={styles.accountMeta}>
              <span className={styles.accountTitle}>
                {acc.label} ({acc.maskedClientId})
              </span>
              <span className={styles.accountSub}>
                Profile: {profileNames[acc.profileId] ?? `#${acc.profileId}`} · Last EOD sync:{' '}
                {acc.lastSyncedDate ?? 'Never'}
                {acc.lastRun ? ` · Last run: ${acc.lastRun.status}` : ''}
              </span>
            </div>
            <div className={styles.actions}>
              <Button
                type="button"
                variant="secondary"
                aria-disabled={pending}
                onClick={() => handleSyncOne(acc.key, 'eod')}
              >
                Sync EOD
              </Button>
              <Button
                type="button"
                variant="secondary"
                aria-disabled={pending}
                onClick={() => handleSyncOne(acc.key, 'live')}
              >
                Live trades
              </Button>
              <Button
                type="button"
                variant="secondary"
                aria-disabled={pending}
                onClick={() => handleCheckHoldings(acc.key)}
              >
                Check holdings
              </Button>
              <Button
                type="button"
                variant="secondary"
                aria-disabled={pending}
                onClick={() => handleClearDhan(acc.key)}
              >
                Clear Dhan imports
              </Button>
            </div>
          </div>
        ))}
      </div>

      {previews.length > 0 && (
        <div className={styles.summaryBox}>
          {previews.map((p) => {
            const newCount = p.items.filter((i) => i.status === 'new').length;
            const updCount = p.items.filter((i) => i.status === 'update').length;
            const skipCount = p.items.filter(
              (i) => i.status === 'skip_duplicate' || i.status === 'skip_oversell',
            ).length;
            const statusLabel = (item: DhanPreviewItem) => {
              if (item.status === 'new') return item.assetAction === 'create' ? 'New (+asset)' : 'New';
              if (item.status === 'update') return 'Update';
              return item.reason ?? 'Skipped';
            };
            return (
              <div key={p.accountKey} className={styles.panel}>
                <div className={styles.topBar}>
                  <strong>
                    Preview: {p.accountKey} ({p.mode.toUpperCase()}, {p.fromDate} to {p.toDate})
                  </strong>
                  <span className="muted">
                    {newCount} new, {updCount} updates, {skipCount} skipped
                  </span>
                </div>
                {p.warnings.length > 0 && (
                  <ul className={styles.warnings}>
                    {p.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                )}
                {p.items.length === 0 ? (
                  <p className="muted">No trades found in this range.</p>
                ) : (
                  <div className={styles.tableWrap}>
                    <table className={styles.table}>
                      <thead>
                        <tr>
                          <th>Approve</th>
                          <th>Date</th>
                          <th>Symbol</th>
                          <th>Action</th>
                          <th className={styles.num}>Qty</th>
                          <th className={styles.num}>Price</th>
                          <th className={styles.num}>Fees</th>
                          <th>Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {p.items.map((item) => {
                          const actionable = item.status === 'new' || item.status === 'update';
                          const checked = selectedIds.has(`${p.accountKey}::${item.externalId}`);
                          return (
                            <tr key={item.externalId}>
                              <td>
                                <input
                                  type="checkbox"
                                  disabled={!actionable || pending}
                                  checked={checked}
                                  onChange={() => toggleItem(p.accountKey, item.externalId)}
                                  aria-label={`Approve ${item.symbol} on ${item.date}`}
                                />
                              </td>
                              <td>{formatDate(item.date)}</td>
                              <td>
                                {item.symbol}{' '}
                                <span className="muted">({item.productType})</span>
                              </td>
                              <td>{item.action}</td>
                              <td className={styles.num}>{item.units}</td>
                              <td className={styles.num}>
                                {item.price}
                                {item.usdPrice ? (
                                  <span className="muted" title={item.fxRate ? `At ${item.fxRate} INR/USD` : undefined}>
                                    {' '}
                                    (${item.usdPrice})
                                  </span>
                                ) : null}
                              </td>
                              <td className={styles.num}>{formatAmount(item.fees, 2)}</td>
                              <td
                                className={
                                  actionable
                                    ? styles.ok
                                    : item.status === 'skip_oversell'
                                      ? styles.bad
                                      : 'muted'
                                }
                              >
                                {statusLabel(item)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
          <div className={styles.topBar}>
            {moneyAccounts.length > 0 && (
              <SelectField
                label="Link to Money account"
                name="dhanAccountId"
                value={linkedAccountId}
                onChange={(e) => setLinkedAccountId(e.currentTarget.value)}
              >
                <option value="">Don&rsquo;t link</option>
                {moneyAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </SelectField>
            )}
            {moneyAccounts.length > 0 && (
              <SelectField
                label="Link US trades to Money account"
                name="dhanUsAccountId"
                value={usLinkedAccountId}
                onChange={(e) => setUsLinkedAccountId(e.currentTarget.value)}
              >
                <option value="">Don&rsquo;t link</option>
                {moneyAccounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </SelectField>
            )}
            <Button
              type="button"
              variant="primary"
              aria-disabled={pending || selectedIds.size === 0}
              onClick={handleApproveImport}
            >
              {pending ? 'Importing…' : `Approve & import selected (${selectedIds.size})`}
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setPreviews([]);
                setSelectedIds(new Set());
              }}
            >
              Cancel
            </Button>
          </div>
        </div>
      )}

      {lastResults.length > 0 && (
        <div className={styles.summaryBox} role="status">
          {lastResults.map((r) => (
            <div key={r.accountKey}>
              <strong>{r.accountKey}</strong> ({r.mode.toUpperCase()}): {r.imported} imported,{' '}
              {r.updated} updated, {r.skipped} skipped, {r.assetsCreated} new assets created.
            </div>
          ))}
          {totalAssetsCreated > 0 && upstoxConfigured && (
            <div>
              <Button
                type="button"
                variant="secondary"
                aria-disabled={pending}
                onClick={handleBackfill}
              >
                Backfill Upstox history for new assets
              </Button>
            </div>
          )}
          {allWarnings.length > 0 && (
            <ul className={styles.warnings}>
              {allWarnings.map((w, idx) => (
                <li key={idx}>{w}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {reconcile && (
        <div className={styles.summaryBox}>
          <div className={styles.topBar}>
            <strong>Holdings reconciliation ({reconcile.accountKey})</strong>
            <span className="muted">
              {reconcile.items.length - mismatchCount} matched, {mismatchCount} mismatches
            </span>
            <label className="muted">
              <input
                type="checkbox"
                checked={mismatchesOnly}
                onChange={(e) => setMismatchesOnly(e.currentTarget.checked)}
              />{' '}
              Show mismatches only
            </label>
          </div>
          <p className="muted">
            Compares Dhan delivery holdings (Indian CNC/MTF and US stocks/ETFs) against Hisaab
            stock/ETF balances (excludes intraday and F&amp;O).
          </p>
          {visibleItems.length === 0 ? (
            <p className={styles.ok}>All delivery holdings match.</p>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Symbol / ISIN</th>
                    <th className={styles.num}>Dhan Qty</th>
                    <th className={styles.num}>Hisaab Qty</th>
                    <th className={styles.num}>Diff</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleItems.map((item) => (
                    <tr key={`${item.isin}:${item.symbol}`}>
                      <td>
                        {item.symbol}
                        {item.isin ? <span className="muted"> ({item.isin})</span> : null}
                      </td>
                      <td className={styles.num}>{item.dhanQty}</td>
                      <td className={styles.num}>{item.hisaabQty}</td>
                      <td className={styles.num}>{item.diff}</td>
                      <td className={item.status === 'match' ? styles.ok : styles.bad}>
                        {item.status.replaceAll('_', ' ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
