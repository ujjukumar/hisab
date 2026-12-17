'use server';

import { and, desc, eq } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import { revalidatePath } from 'next/cache';
import { AuthError, requireProfileAccess } from '@/lib/auth/session';
import {
  getDhanHoldings,
  getDhanTodayTrades,
  getDhanTradeHistory,
} from '@/lib/brokers/dhan/client';
import {
  getDhanAccounts,
  getDhanAccountSummaries,
  type DhanAccountConfig,
  type DhanAccountSummary,
} from '@/lib/brokers/dhan/config';
import { resolveOrCreateAsset } from '@/lib/brokers/dhan/assetResolver';
import {
  computeExistingHeldUnits,
  mapDhanTrades,
  type SyncMode,
} from '@/lib/brokers/dhan/mapper';
import { db } from '@/lib/db/client';
import {
  assets,
  brokerSyncRuns,
  investmentTransactions,
  type Asset,
  type BrokerSyncRun,
} from '@/lib/db/schema';
import { addDays, isValidDate, today, type IsoDate } from '@/lib/domain/dates';
import { computeHolding, type HoldingTxn } from '@/lib/domain/holdings';
import { failed, type ActionFailure } from '@/lib/validation/money';

export type DhanAccountStatus = DhanAccountSummary & {
  lastRun: BrokerSyncRun | null;
  lastSyncedDate: IsoDate | null;
};

export type DhanSyncResult =
  | {
      ok: true;
      accountKey: string;
      mode: SyncMode;
      imported: number;
      updated: number;
      skipped: number;
      assetsCreated: number;
      warnings: string[];
    }
  | ActionFailure;

export type DhanHoldingDiff = {
  isin: string;
  symbol: string;
  dhanQty: number;
  hisaabQty: number;
  diff: number;
  status: 'match' | 'mismatch' | 'missing_in_hisaab' | 'missing_in_dhan';
};

export type DhanReconcileResult =
  | { ok: true; accountKey: string; items: DhanHoldingDiff[] }
  | ActionFailure;

function revalidate() {
  revalidatePath('/investments', 'layout');
  revalidatePath('/reports');
  revalidatePath('/settings');
  revalidatePath('/');
}

function latestSuccessfulEodDate(accountKey: string): IsoDate | null {
  const row = db
    .select({ lastSyncedDate: brokerSyncRuns.lastSyncedDate })
    .from(brokerSyncRuns)
    .where(
      and(
        eq(brokerSyncRuns.accountKey, accountKey),
        eq(brokerSyncRuns.mode, 'eod'),
        eq(brokerSyncRuns.status, 'success'),
      ),
    )
    .orderBy(desc(brokerSyncRuns.id))
    .limit(1)
    .get();
  return (row?.lastSyncedDate as IsoDate | null) ?? null;
}

export async function getDhanSyncStatus(): Promise<
  { ok: true; accounts: DhanAccountStatus[] } | ActionFailure
> {
  try {
    await requireProfileAccess({ write: false });
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  let summaries: DhanAccountSummary[] = [];
  try {
    summaries = getDhanAccountSummaries();
  } catch (error) {
    return failed(error instanceof Error ? error.message : 'Invalid Dhan configuration.');
  }

  const accounts: DhanAccountStatus[] = summaries.map((summary) => {
    const lastRun =
      db
        .select()
        .from(brokerSyncRuns)
        .where(eq(brokerSyncRuns.accountKey, summary.key))
        .orderBy(desc(brokerSyncRuns.id))
        .limit(1)
        .get() ?? null;
    return {
      ...summary,
      lastRun,
      lastSyncedDate: latestSuccessfulEodDate(summary.key),
    };
  });

  return { ok: true, accounts };
}

async function runSyncForAccount(
  account: DhanAccountConfig,
  mode: SyncMode,
  fromDateArg?: string,
  toDateArg?: string,
): Promise<DhanSyncResult> {
  const toDate: IsoDate =
    toDateArg && isValidDate(toDateArg) ? toDateArg : today();
  const prevSynced = latestSuccessfulEodDate(account.key);
  const defaultFrom = prevSynced ? addDays(prevSynced, -3) : addDays(toDate, -90);
  const fromDate: IsoDate =
    mode === 'live'
      ? today()
      : fromDateArg && isValidDate(fromDateArg)
        ? fromDateArg
        : defaultFrom;

  try {
    let rawTrades =
      mode === 'live'
        ? await getDhanTodayTrades(account)
        : await getDhanTradeHistory(account, fromDate, toDate);

    // Live /v2/trades omits ISIN; enrich from /v2/holdings so we match existing ISIN assets.
    if (mode === 'live' && rawTrades.some((t) => !t.isin)) {
      try {
        const holdings = await getDhanHoldings(account);
        const isinBySecId = new Map<string, string>();
        const isinBySym = new Map<string, string>();
        for (const h of holdings) {
          if (!h.isin) continue;
          isinBySecId.set(h.securityId, h.isin);
          isinBySym.set(h.tradingSymbol.trim().toUpperCase(), h.isin);
        }
        rawTrades = rawTrades.map((t) => {
          if (t.isin) return t;
          const sym = (t.tradingSymbol ?? '').trim().toUpperCase();
          const matchedIsin = isinBySecId.get(t.securityId) ?? (sym ? isinBySym.get(sym) : undefined);
          return matchedIsin ? { ...t, isin: matchedIsin } : t;
        });
      } catch {
        // Non-fatal: fall back to tradingSymbol matching
      }
    }

    // Build initial held map for F&O symbol lookup
    const profileAssets = db
      .select()
      .from(assets)
      .where(eq(assets.profileId, account.profileId))
      .all() as Asset[];
    const existingHeld = new Map<string, Decimal>();
    for (const a of profileAssets) {
      if (a.type !== 'fno') continue;
      const txns = db
        .select()
        .from(investmentTransactions)
        .where(eq(investmentTransactions.assetId, a.id))
        .all();
      const held = computeExistingHeldUnits(txns, new Set());
      if (a.symbol) existingHeld.set(a.symbol.trim().toUpperCase(), held);
    }

    const mapped = mapDhanTrades(account.clientId, rawTrades, mode, existingHeld);
    const warnings = [...mapped.warnings];
    let imported = 0;
    let updated = 0;
    let skipped = mapped.skippedCount;
    let assetsCreated = 0;

    db.transaction((tx) => {
      // Group mapped rows by resolved assetId to enforce OversellError safety chronologically
      const byAsset = new Map<number, typeof mapped.rows>();
      for (const row of mapped.rows) {
        const resolved = resolveOrCreateAsset(tx as unknown as typeof db, account.profileId, row.assetKeyTrade, row.date);
        if (resolved.created) assetsCreated++;
        const list = byAsset.get(resolved.assetId) ?? [];
        list.push(row);
        byAsset.set(resolved.assetId, list);
      }

      const nowIso = new Date().toISOString();

      for (const [assetId, assetRows] of byAsset) {
        const existingTxns = tx
          .select()
          .from(investmentTransactions)
          .where(eq(investmentTransactions.assetId, assetId))
          .all();

        const incomingIds = new Set(assetRows.map((r) => r.externalId));
        let runningHeld = computeExistingHeldUnits(existingTxns, incomingIds);

        const existingByExt = new Map(
          existingTxns
            .filter((t) => t.source === 'dhan' && t.externalId)
            .map((t) => [t.externalId!, t]),
        );
        const matchedNonDhanIds = new Set<number>();

        const sorted = [...assetRows].sort((a, b) => a.date.localeCompare(b.date));
        for (const r of sorted) {
          const existing = existingByExt.get(r.externalId);
          // Skip if an identical manual / Value Research transaction already exists on this date
          if (!existing) {
            const incomingUnits = new Decimal(r.units);
            const dupNonDhan = existingTxns.find(
              (t) =>
                t.source !== 'dhan' &&
                !matchedNonDhanIds.has(t.id) &&
                t.date === r.date &&
                t.action === r.action &&
                t.units !== null &&
                new Decimal(t.units).eq(incomingUnits),
            );
            if (dupNonDhan) {
              matchedNonDhanIds.add(dupNonDhan.id);
              skipped++;
              continue;
            }
          }

          if (r.action === 'buy') {
            runningHeld = runningHeld.plus(r.units);
          } else if (r.action === 'sell') {
            const sellQty = new Decimal(r.units);
            if (sellQty.gt(runningHeld)) {
              skipped++;
              const sym = r.assetKeyTrade.customSymbol || r.assetKeyTrade.tradingSymbol || r.assetKeyTrade.securityId;
              warnings.push(
                `Skipped sell of ${r.units} ${sym} on ${r.date}: only ${runningHeld.toFixed()} held in Hisaab — backfill earlier trades or add opening balance.`,
              );
              continue;
            }
            runningHeld = runningHeld.minus(sellQty);
          }

          if (!existing) {
            tx.insert(investmentTransactions)
              .values({
                profileId: account.profileId,
                assetId,
                date: r.date,
                action: r.action,
                units: r.units,
                price: r.price,
                sellPrice: r.sellPrice,
                amount: r.amount,
                fees: r.fees,
                note: r.note,
                source: r.source,
                externalId: r.externalId,
                syncStatus: r.syncStatus,
                productType: r.productType,
                exchangeSegment: r.exchangeSegment,
              })
              .run();
            imported++;
          } else if (mode === 'eod' || existing.syncStatus === 'provisional') {
            tx.update(investmentTransactions)
              .set({
                date: r.date,
                action: r.action,
                units: r.units,
                price: r.price,
                sellPrice: r.sellPrice,
                amount: r.amount,
                fees: r.fees,
                note: r.note,
                syncStatus: r.syncStatus,
                productType: r.productType,
                exchangeSegment: r.exchangeSegment,
                updatedAt: nowIso,
              })
              .where(eq(investmentTransactions.id, existing.id))
              .run();
            updated++;
          } else {
            skipped++;
          }
        }
      }

      tx.insert(brokerSyncRuns)
        .values({
          accountKey: account.key,
          profileId: account.profileId,
          broker: 'dhan',
          mode,
          fromDate,
          toDate,
          lastSyncedDate: mode === 'eod' ? toDate : prevSynced,
          importedCount: imported,
          updatedCount: updated,
          skippedCount: skipped,
          assetsCreatedCount: assetsCreated,
          warningsJson: warnings.length ? JSON.stringify(warnings) : null,
          status: 'success',
          errorMessage: null,
        })
        .run();
    });

    revalidate();
    return {
      ok: true,
      accountKey: account.key,
      mode,
      imported,
      updated,
      skipped,
      assetsCreated,
      warnings,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Dhan sync failed.';
    db.insert(brokerSyncRuns)
      .values({
        accountKey: account.key,
        profileId: account.profileId,
        broker: 'dhan',
        mode,
        fromDate,
        toDate,
        lastSyncedDate: prevSynced,
        importedCount: 0,
        updatedCount: 0,
        skippedCount: 0,
        assetsCreatedCount: 0,
        warningsJson: null,
        status: 'error',
        errorMessage: msg,
      })
      .run();
    return failed(msg);
  }
}

export async function syncDhanAccount(input: {
  accountKey: string;
  mode?: SyncMode;
  fromDate?: string;
  toDate?: string;
}): Promise<DhanSyncResult> {
  try {
    await requireProfileAccess({ write: true });
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  let account: DhanAccountConfig | undefined;
  try {
    account = getDhanAccounts().find((a) => a.key === input.accountKey);
  } catch (error) {
    return failed(error instanceof Error ? error.message : 'Invalid Dhan configuration.');
  }
  if (!account) return failed(`Dhan account "${input.accountKey}" is not configured.`);

  return runSyncForAccount(account, input.mode ?? 'eod', input.fromDate, input.toDate);
}

export async function syncAllDhanAccounts(input?: {
  mode?: SyncMode;
  fromDate?: string;
  toDate?: string;
}): Promise<{ ok: true; results: DhanSyncResult[] } | ActionFailure> {
  try {
    await requireProfileAccess({ write: true });
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  let accounts: DhanAccountConfig[];
  try {
    accounts = getDhanAccounts();
  } catch (error) {
    return failed(error instanceof Error ? error.message : 'Invalid Dhan configuration.');
  }
  if (!accounts.length) return failed('No Dhan accounts configured in DHAN_ACCOUNTS_JSON.');

  const results: DhanSyncResult[] = [];
  for (const acc of accounts) {
    results.push(await runSyncForAccount(acc, input?.mode ?? 'eod', input?.fromDate, input?.toDate));
  }
  return { ok: true, results };
}

/**
 * Remove all Dhan-synced investment transactions for the account's profile and reset its sync cursor.
 * Does not touch manual or Value Research-imported transactions.
 */
export async function clearDhanSyncedTrades(
  accountKey: string,
): Promise<{ ok: true; deleted: number } | ActionFailure> {
  try {
    await requireProfileAccess({ write: true });
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  let account: DhanAccountConfig | undefined;
  try {
    account = getDhanAccounts().find((a) => a.key === accountKey);
  } catch (error) {
    return failed(error instanceof Error ? error.message : 'Invalid Dhan configuration.');
  }
  if (!account) return failed(`Dhan account "${accountKey}" is not configured.`);

  let deleted = 0;
  db.transaction((tx) => {
    const res = tx
      .delete(investmentTransactions)
      .where(
        and(
          eq(investmentTransactions.profileId, account.profileId),
          eq(investmentTransactions.source, 'dhan'),
        ),
      )
      .run();
    deleted = res.changes as number;
    tx.delete(brokerSyncRuns).where(eq(brokerSyncRuns.accountKey, account.key)).run();
  });

  revalidate();
  return { ok: true, deleted };
}

export async function getDhanHoldingsReconciliation(
  accountKey: string,
): Promise<DhanReconcileResult> {
  try {
    await requireProfileAccess({ write: false });
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  let account: DhanAccountConfig | undefined;
  try {
    account = getDhanAccounts().find((a) => a.key === accountKey);
  } catch (error) {
    return failed(error instanceof Error ? error.message : 'Invalid Dhan configuration.');
  }
  if (!account) return failed(`Dhan account "${accountKey}" is not configured.`);

  try {
    const dhanHoldings = await getDhanHoldings(account);
    const profileAssets = db
      .select()
      .from(assets)
      .where(eq(assets.profileId, account.profileId))
      .all() as Asset[];

    const deliveryAssets = profileAssets.filter(
      (a) => a.type === 'stock' || a.type === 'etf',
    );
    const hisaabByIsin = new Map<string, { symbol: string; qty: number }>();

    for (const a of deliveryAssets) {
      const rawTxns = db
        .select()
        .from(investmentTransactions)
        .where(eq(investmentTransactions.assetId, a.id))
        .all()
        .filter((t) => t.action !== 'intraday');
      const isIndian =
        /^IN[A-Z0-9]{10}$/.test((a.symbol ?? '').trim().toUpperCase()) ||
        rawTxns.some((t) => t.source === 'dhan');
      if (!isIndian) continue;
      const qty = computeHolding(rawTxns as HoldingTxn[]).units.toNumber();
      if (qty <= 0) continue;
      const key = (a.symbol ?? a.name).trim().toUpperCase();
      hisaabByIsin.set(key, { symbol: a.name, qty });
    }

    const items: DhanHoldingDiff[] = [];
    const seen = new Set<string>();

    for (const dh of dhanHoldings) {
      const isin = (dh.isin ?? '').trim().toUpperCase();
      const key = isin || dh.tradingSymbol.trim().toUpperCase();
      seen.add(key);
      const h = hisaabByIsin.get(key);
      const hisaabQty = h?.qty ?? 0;
      const diff = dh.totalQty - hisaabQty;
      items.push({
        isin: isin || dh.tradingSymbol,
        symbol: dh.tradingSymbol,
        dhanQty: dh.totalQty,
        hisaabQty,
        diff,
        status: !h ? 'missing_in_hisaab' : Math.abs(diff) < 1e-6 ? 'match' : 'mismatch',
      });
    }

    for (const [key, h] of hisaabByIsin) {
      if (seen.has(key)) continue;
      items.push({
        isin: key,
        symbol: h.symbol,
        dhanQty: 0,
        hisaabQty: h.qty,
        diff: -h.qty,
        status: 'missing_in_dhan',
      });
    }

    return { ok: true, accountKey: account.key, items };
  } catch (error) {
    return failed(error instanceof Error ? error.message : 'Failed to reconcile Dhan holdings.');
  }
}
