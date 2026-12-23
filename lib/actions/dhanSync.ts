'use server';

import { and, asc, desc, eq } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import { revalidatePath } from 'next/cache';
import { applyFxRates } from '@/lib/actions/applyPrices';
import { AuthError, requireProfileAccess } from '@/lib/auth/session';
import { resolveOrCreateAsset } from '@/lib/brokers/dhan/assetResolver';
import {
  getDhanGlobalFundLimit,
  getDhanGlobalHoldings,
  getDhanGlobalTrades,
  getDhanHoldings,
  getDhanTodayTrades,
  getDhanTradeHistory,
  type DhanGlobalHolding,
  type DhanGlobalTrade,
  type DhanTrade,
} from '@/lib/brokers/dhan/client';
import {
  getDhanAccounts,
  getDhanAccountSummaries,
  type DhanAccountConfig,
  type DhanAccountSummary,
} from '@/lib/brokers/dhan/config';
import { getDhanUsInstruments } from '@/lib/brokers/dhan/instrumentCache';
import type { DhanUsInstrument } from '@/lib/brokers/dhan/instruments';
import {
  computeExistingHeldUnits,
  mapDhanTrades,
  type MappedInvestmentTxn,
  type SyncMode,
} from '@/lib/brokers/dhan/mapper';
import { isUsExchangeSegment, normalizeUsTrades } from '@/lib/brokers/dhan/usTrades';
import { db } from '@/lib/db/client';
import type { Db } from '@/lib/db/connect';
import {
  accounts,
  assets,
  brokerSyncRuns,
  fxRates,
  investmentTransactions,
  transactions,
  type Asset,
  type BrokerSyncRun,
  type InvestmentTransaction,
} from '@/lib/db/schema';
import { ACTION_LABELS } from '@/lib/domain/assets';
import { accountBalance } from '@/lib/domain/balances';
import { addDays, isValidDate, today, type IsoDate } from '@/lib/domain/dates';
import { usdCentsToPaise, usdPoolRate } from '@/lib/domain/fx';
import { computeHolding, linkedMoneyRow, type HoldingTxn } from '@/lib/domain/holdings';
import { groupByAsset } from '@/lib/domain/portfolio';
import { usdInrCloses } from '@/lib/feeds';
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

export type DhanPreviewItem = {
  externalId: string;
  accountKey: string;
  date: IsoDate;
  symbol: string;
  isin: string | null;
  assetAction: 'create' | 'existing';
  action: 'buy' | 'sell' | 'intraday';
  units: string;
  price: string;
  sellPrice: string | null;
  amount: number;
  fees: number;
  productType: string;
  exchangeSegment: string;
  syncStatus: 'provisional' | 'settled';
  usdPrice: string | null;
  usdAmount: number | null;
  usdFees: number | null;
  fxRate: string | null;
  status: 'new' | 'update' | 'skip_duplicate' | 'skip_oversell';
  reason: string | null;
};

export type DhanPreviewResult =
  | {
      ok: true;
      accountKey: string;
      mode: SyncMode;
      fromDate: IsoDate;
      toDate: IsoDate;
      items: DhanPreviewItem[];
      warnings: string[];
    }
  | ActionFailure;

export type DhanReconcileResult =
  | { ok: true; accountKey: string; items: DhanHoldingDiff[] }
  | ActionFailure;

const ACTION_ORDER = { buy: 0, intraday: 1, sell: 2 } as const;

function revalidate() {
  revalidatePath('/investments', 'layout');
  revalidatePath('/money', 'layout');
  revalidatePath('/reports');
  revalidatePath('/settings');
  revalidatePath('/');
}

async function authorizeDhanAccount(
  accountKey: string,
  write: boolean,
): Promise<{ ok: true; account: DhanAccountConfig } | ActionFailure> {
  try {
    await requireProfileAccess({ write });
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
  return account
    ? { ok: true, account }
    : failed(`Dhan account "${accountKey}" is not configured.`);
}

function tradeSymbol(r: MappedInvestmentTxn): string {
  return (r.assetKeyTrade.customSymbol || r.assetKeyTrade.tradingSymbol || r.assetKeyTrade.securityId).trim();
}

function loadProfileTradeState(conn: Db, profileId: number) {
  const profileAssets = conn.select().from(assets).where(eq(assets.profileId, profileId)).all() as Asset[];
  const allInvTxns = conn
    .select()
    .from(investmentTransactions)
    .where(eq(investmentTransactions.profileId, profileId))
    .all();
  return { profileAssets, allInvTxns, txnsByAsset: groupByAsset(allInvTxns) };
}

function resolveLinkedAccountId(
  tx: Db,
  profileId: number,
  accountIdArg: number | null | undefined,
  kind: 'india' | 'us',
): { accountId: number | null; warning: string | null } {
  if (accountIdArg === null) return { accountId: null, warning: null };
  if (typeof accountIdArg === 'number') {
    const owned = tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.id, accountIdArg), eq(accounts.profileId, profileId)))
      .get();
    if (!owned) {
      throw new Error(
        kind === 'us'
          ? 'That US Money account no longer exists. Choose another.'
          : 'That Money account no longer exists. Choose another.',
      );
    }
    return { accountId: owned.id, warning: null };
  }
  const active = tx
    .select({ id: accounts.id, name: accounts.name, type: accounts.type })
    .from(accounts)
    .where(and(eq(accounts.profileId, profileId), eq(accounts.archived, 0)))
    .orderBy(asc(accounts.sortOrder), asc(accounts.id))
    .all();
  if (kind === 'us') {
    const match = active.find((a) => /dhan.*usa|usa.*dhan/i.test(a.name.trim()));
    return match
      ? { accountId: match.id, warning: null }
      : {
          accountId: null,
          warning:
            'No "Dhan USA account" found in Money for this profile — US trades imported without a linked account.',
        };
  }
  const exact = active.find((a) => a.name.trim().toLowerCase() === 'dhan wallet');
  const fallback = active.find((a) => a.type === 'wallet' && a.name.trim().toLowerCase() === 'dhan');
  const match = exact ?? fallback;
  return match
    ? { accountId: match.id, warning: null }
    : {
        accountId: null,
        warning:
          'No "Dhan Wallet" account found in Money for this profile — transactions imported without a linked account.',
      };
}

function usdContextForProfile(profileId: number, usAccountIdArg?: number | null) {
  const all = db.select().from(accounts).where(eq(accounts.profileId, profileId)).all();
  let accountId: number | null = null;
  if (typeof usAccountIdArg === 'number') accountId = usAccountIdArg;
  else if (usAccountIdArg === undefined) {
    accountId =
      all.find((a) => a.archived === 0 && /dhan.*usa|usa.*dhan/i.test(a.name.trim()))?.id ?? null;
  }
  const account = accountId === null ? null : (all.find((a) => a.id === accountId) ?? null);
  const flows = db
    .select({
      id: transactions.id,
      date: transactions.date,
      type: transactions.type,
      amount: transactions.amount,
      toAmount: transactions.toAmount,
      fxRate: transactions.fxRate,
      accountId: transactions.accountId,
      toAccountId: transactions.toAccountId,
    })
    .from(transactions)
    .where(eq(transactions.profileId, profileId))
    .all();
  if (!account || account.currency !== 'USD') return { accountId, account, rate: null, flows };
  const latest = db.select({ rate: fxRates.rate }).from(fxRates).orderBy(desc(fxRates.date)).limit(1).get();
  return { accountId, account, rate: usdPoolRate(account, all, flows, latest?.rate ?? null), flows };
}

type UsOverride = { fxRate: string | null; usdFees: number | null };

function usOverridesFromTxns(
  txns: readonly InvestmentTransaction[],
  rows: readonly MappedInvestmentTxn[],
): Map<string, UsOverride> {
  const ids = new Set(rows.filter((r) => isUsExchangeSegment(r.exchangeSegment)).map((r) => r.externalId));
  const out = new Map<string, UsOverride>();
  if (!ids.size) return out;
  for (const t of txns) {
    if (t.externalId && ids.has(t.externalId)) {
      out.set(t.externalId, { fxRate: t.fxRate, usdFees: t.usdFees });
    }
  }
  return out;
}

/** Reprice US rows from their native dollars at the USD cost-pool rate (market rate when no pool). */
function applyUsCostRate(
  rows: MappedInvestmentTxn[],
  costRate: string | null,
  overrides: ReadonlyMap<string, UsOverride> = new Map(),
): void {
  for (const r of rows) {
    if (!isUsExchangeSegment(r.exchangeSegment) || r.usdAmount == null || r.usdPrice == null) continue;
    const ov = overrides.get(r.externalId);
    const rate = ov?.fxRate ?? costRate ?? r.fxRate;
    if (!rate) continue;
    const usdFees = ov?.usdFees ?? r.usdFees ?? 0;
    r.usdFees = usdFees;
    r.fxRate = rate;
    r.price = new Decimal(r.usdPrice).times(rate).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed();
    r.amount = usdCentsToPaise(r.usdAmount, rate);
    r.fees = usdCentsToPaise(usdFees, rate);
    const netCents = r.action === 'sell' ? r.usdAmount - usdFees : r.usdAmount + usdFees;
    const orderId = r.externalId.split(':order:')[1] ?? r.assetKeyTrade.orderId;
    r.note = `Dhan US order ${orderId}. $${new Decimal(r.usdPrice).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)}/unit, $${new Decimal(netCents).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)} net at ${rate}`;
  }
}

const sameDecimal = (a: string | null | undefined, b: string | null | undefined): boolean =>
  a == null || b == null ? a == null && b == null : new Decimal(a).eq(b);

function sameAsExisting(r: MappedInvestmentTxn, e: InvestmentTransaction): boolean {
  return (
    e.date === r.date &&
    e.action === r.action &&
    sameDecimal(e.units, r.units) &&
    sameDecimal(e.price, r.price) &&
    sameDecimal(e.sellPrice, r.sellPrice) &&
    e.amount === r.amount &&
    e.fees === r.fees &&
    e.note === r.note &&
    e.syncStatus === r.syncStatus &&
    e.productType === r.productType &&
    e.exchangeSegment === r.exchangeSegment &&
    (e.fxRate ?? null) === (r.fxRate ?? null) &&
    sameDecimal(e.usdPrice, r.usdPrice) &&
    e.usdAmount === (r.usdAmount ?? null) &&
    e.usdFees === (r.usdFees ?? null)
  );
}

type ClassifiedRow = {
  row: MappedInvestmentTxn;
  existing?: InvestmentTransaction;
  status: 'new' | 'update' | 'skip_duplicate' | 'skip_oversell';
  reason: string | null;
  runningHeldAfter: string;
};

/** Shared classification for preview and commit so oversell, dedup and updates never drift. */
function classifyAssetRows(
  existingTxns: readonly InvestmentTransaction[],
  assetRows: readonly MappedInvestmentTxn[],
  mode: SyncMode,
): ClassifiedRow[] {
  const incomingIds = new Set(assetRows.map((r) => r.externalId));
  let runningHeld = computeExistingHeldUnits(existingTxns, incomingIds);
  const existingByExt = new Map(
    existingTxns.filter((t) => t.source === 'dhan' && t.externalId).map((t) => [t.externalId!, t]),
  );
  const matchedNonDhanIds = new Set<number>();
  const sorted = [...assetRows].sort((a, b) =>
    a.date < b.date ? -1 : a.date > b.date ? 1 : ACTION_ORDER[a.action] - ACTION_ORDER[b.action],
  );

  const out: ClassifiedRow[] = [];
  for (const row of sorted) {
    const existing = existingByExt.get(row.externalId);
    if (!existing) {
      const incomingUnits = new Decimal(row.units);
      const dupNonDhan = existingTxns.find(
        (t) =>
          t.source !== 'dhan' &&
          !matchedNonDhanIds.has(t.id) &&
          t.date === row.date &&
          t.action === row.action &&
          t.units !== null &&
          new Decimal(t.units).eq(incomingUnits),
      );
      if (dupNonDhan) {
        matchedNonDhanIds.add(dupNonDhan.id);
        out.push({
          row,
          status: 'skip_duplicate',
          reason: 'Matches existing Value Research / manual trade',
          runningHeldAfter: runningHeld.toFixed(),
        });
        continue;
      }
    }

    if (row.action === 'buy') {
      runningHeld = runningHeld.plus(row.units);
    } else if (row.action === 'sell') {
      const sellQty = new Decimal(row.units);
      if (sellQty.gt(runningHeld)) {
        out.push({
          row,
          existing,
          status: 'skip_oversell',
          reason: `Only ${runningHeld.toFixed()} held in Hisaab`,
          runningHeldAfter: runningHeld.toFixed(),
        });
        continue;
      }
      runningHeld = runningHeld.minus(sellQty);
    }

    const heldAfter = runningHeld.toFixed();
    if (!existing) {
      out.push({ row, status: 'new', reason: null, runningHeldAfter: heldAfter });
    } else if (sameAsExisting(row, existing)) {
      out.push({ row, existing, status: 'skip_duplicate', reason: 'Already in Hisaab', runningHeldAfter: heldAfter });
    } else if (mode === 'eod' || existing.syncStatus === 'provisional') {
      out.push({
        row,
        existing,
        status: 'update',
        reason: existing.syncStatus === 'provisional' ? 'Settle provisional trade' : 'Update existing Dhan order',
        runningHeldAfter: heldAfter,
      });
    } else {
      out.push({
        row,
        existing,
        status: 'skip_duplicate',
        reason: 'Already settled in Hisaab',
        runningHeldAfter: heldAfter,
      });
    }
  }
  return out;
}

function upsertLinkedMoneyTxn(
  tx: Db,
  profileId: number,
  invId: number,
  assetName: string,
  r: Pick<
    MappedInvestmentTxn,
    'date' | 'action' | 'amount' | 'fees' | 'note' | 'fxRate' | 'usdAmount' | 'usdFees'
  >,
  linkedAccountId: number | null,
  actionChanged: boolean,
  nowIso: string,
): void {
  const linked = tx
    .select()
    .from(transactions)
    .where(and(eq(transactions.investmentTxnId, invId), eq(transactions.profileId, profileId)))
    .get();
  const targetAccountId = linked ? (linked.accountId ?? linked.toAccountId ?? linkedAccountId) : linkedAccountId;
  if (!targetAccountId) return;

  const targetAccount = tx
    .select({ currency: accounts.currency })
    .from(accounts)
    .where(and(eq(accounts.id, targetAccountId), eq(accounts.profileId, profileId)))
    .get();
  const nativeUsd = targetAccount?.currency === 'USD' && r.usdAmount != null;
  const baseRow = nativeUsd
    ? linkedMoneyRow(
        { action: r.action, amount: r.usdAmount!, fees: r.usdFees ?? 0 },
        targetAccountId,
        linked?.categoryId ?? null,
      )
    : linkedMoneyRow(r, targetAccountId, linked?.categoryId ?? null);
  const moneyRow = { ...baseRow, fxRate: nativeUsd ? (r.fxRate ?? null) : null, toAmount: null as number | null };
  if (moneyRow.amount <= 0) {
    if (linked) {
      tx.delete(transactions).where(and(eq(transactions.id, linked.id), eq(transactions.profileId, profileId))).run();
    }
    return;
  }

  const description = `${ACTION_LABELS[r.action]}, ${assetName}`;
  if (linked) {
    tx.update(transactions)
      .set({
        ...moneyRow,
        date: r.date,
        description: actionChanged ? description : linked.description,
        note: r.note,
        updatedAt: nowIso,
      })
      .where(and(eq(transactions.id, linked.id), eq(transactions.profileId, profileId)))
      .run();
  } else {
    tx.insert(transactions)
      .values({ profileId, ...moneyRow, date: r.date, description, note: r.note, investmentTxnId: invId })
      .run();
  }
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

function resolveDateWindow(
  accountKey: string,
  mode: SyncMode,
  fromDateArg?: string,
  toDateArg?: string,
) {
  const toDate: IsoDate = toDateArg && isValidDate(toDateArg) ? toDateArg : today();
  const prevSynced = latestSuccessfulEodDate(accountKey);
  const defaultFrom = prevSynced ? addDays(prevSynced, -3) : addDays(toDate, -90);
  const fromDate: IsoDate =
    mode === 'live' ? today() : fromDateArg && isValidDate(fromDateArg) ? fromDateArg : defaultFrom;
  return { fromDate, toDate, prevSynced };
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
  let summaries: DhanAccountSummary[];
  try {
    summaries = getDhanAccountSummaries();
  } catch (error) {
    return failed(error instanceof Error ? error.message : 'Invalid Dhan configuration.');
  }
  return {
    ok: true,
    accounts: summaries.map((summary) => ({
      ...summary,
      lastRun:
        db
          .select()
          .from(brokerSyncRuns)
          .where(eq(brokerSyncRuns.accountKey, summary.key))
          .orderBy(desc(brokerSyncRuns.id))
          .limit(1)
          .get() ?? null,
      lastSyncedDate: latestSuccessfulEodDate(summary.key),
    })),
  };
}

async function fetchUsTradesForSync(
  account: DhanAccountConfig,
  mode: SyncMode,
  fromDate: IsoDate,
  toDate: IsoDate,
): Promise<{ trades: DhanTrade[]; warnings: string[]; fxRates: Map<IsoDate, string> }> {
  let raw: DhanGlobalTrade[];
  try {
    raw = await getDhanGlobalTrades(account);
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Dhan Global Stocks API failed.';
    if (/INX-\d+|not\s+(?:onboarded|enabled|activated|available)/i.test(msg)) {
      return { trades: [], warnings: [], fxRates: new Map() };
    }
    return { trades: [], warnings: [`US stocks skipped: ${msg}`], fxRates: new Map() };
  }
  if (!raw.length) return { trades: [], warnings: [], fxRates: new Map() };

  const filtered = raw.filter((t) => {
    const date = (t.tradeDate ?? '').trim();
    if (!isValidDate(date)) return false;
    return mode === 'live' ? date >= addDays(today(), -2) && date <= today() : date >= fromDate && date <= toDate;
  });
  if (!filtered.length) return { trades: [], warnings: [], fxRates: new Map() };

  let instruments: Map<string, DhanUsInstrument>;
  try {
    instruments = await getDhanUsInstruments();
  } catch {
    instruments = new Map();
  }
  if (filtered.some((t) => !instruments.has(t.securityId))) {
    try {
      for (const h of await getDhanGlobalHoldings(account)) {
        if (!instruments.has(h.securityId)) {
          instruments.set(h.securityId, {
            securityId: h.securityId,
            symbol: h.tradingSymbol.trim().toUpperCase(),
            name: (h.displayName ?? '').trim() || h.tradingSymbol,
            exchange: (h.exchange ?? '').trim(),
          });
        }
      }
    } catch {
      // Unknown securities are reported by normalizeUsTrades below.
    }
  }
  if (!instruments.size) {
    return {
      trades: [],
      warnings: ["US stocks skipped: couldn't load Dhan's US instrument list."],
      fxRates: new Map(),
    };
  }

  const dates = filtered.map((t) => (t.tradeDate ?? '').trim()).filter(isValidDate).sort();
  let fetchedFx: Map<IsoDate, string>;
  try {
    fetchedFx = await usdInrCloses(addDays(dates[0]!, -7), dates[dates.length - 1]!);
  } catch (error) {
    return {
      trades: [],
      warnings: [
        `US stocks skipped: ${error instanceof Error ? error.message : 'Could not fetch the USD/INR rate.'}`,
      ],
      fxRates: new Map(),
    };
  }
  return { ...normalizeUsTrades(filtered, instruments, fetchedFx), fxRates: fetchedFx };
}

async function fetchAndMapTrades(
  account: DhanAccountConfig,
  mode: SyncMode,
  fromDate: IsoDate,
  toDate: IsoDate,
) {
  let rawTrades =
    mode === 'live'
      ? await getDhanTodayTrades(account)
      : await getDhanTradeHistory(account, fromDate, toDate);

  // Live /v2/trades omits ISIN; enrich from /v2/holdings so we match existing ISIN assets.
  if (mode === 'live' && rawTrades.some((t) => !isUsExchangeSegment(t.exchangeSegment) && !t.isin)) {
    try {
      const isinBySecId = new Map<string, string>();
      const isinBySym = new Map<string, string>();
      for (const h of await getDhanHoldings(account)) {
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

  const us = await fetchUsTradesForSync(account, mode, fromDate, toDate);
  const state = loadProfileTradeState(db, account.profileId);
  const existingHeld = new Map<string, Decimal>();
  for (const a of state.profileAssets) {
    if (a.type !== 'fno' || !a.symbol) continue;
    existingHeld.set(a.symbol.trim().toUpperCase(), computeExistingHeldUnits(state.txnsByAsset.get(a.id) ?? [], new Set()));
  }

  const mapped = mapDhanTrades(account.clientId, [...rawTrades, ...us.trades], mode, existingHeld);
  mapped.warnings.unshift(...us.warnings);
  return { ...state, mapped, fetchedFx: us.fxRates };
}

function findMatchingAsset(
  profileAssets: readonly Asset[],
  trade: { symbol: string; tradingSymbol?: string; isin: string | null; exchangeSegment: string },
): Asset | undefined {
  const sym = (trade.tradingSymbol ?? trade.symbol).trim().toUpperCase();
  const isin = (trade.isin ?? '').trim().toUpperCase();
  if (trade.exchangeSegment.toUpperCase().includes('FNO')) {
    const fnoSym = trade.symbol.trim().toUpperCase();
    return profileAssets.find((a) => a.type === 'fno' && (a.symbol ?? '').trim().toUpperCase() === fnoSym);
  }
  if (isUsExchangeSegment(trade.exchangeSegment)) {
    return sym
      ? profileAssets.find(
          (a) => a.currency === 'USD' && (a.type === 'stock' || a.type === 'etf') && (a.symbol ?? '').trim().toUpperCase() === sym,
        )
      : undefined;
  }
  if (isin) {
    const byIsin = profileAssets.find((a) => a.currency !== 'USD' && (a.symbol ?? '').trim().toUpperCase() === isin);
    if (byIsin) return byIsin;
  }
  return sym
    ? profileAssets.find(
        (a) =>
          a.currency !== 'USD' &&
          ((a.symbol ?? '').trim().toUpperCase() === sym ||
            (!(a.symbol ?? '').trim() && a.name.trim().toUpperCase() === sym)),
      )
    : undefined;
}

/** Read-only preview of Dhan trades without modifying SQLite. */
export async function previewDhanSync(input: {
  accountKey: string;
  mode?: SyncMode;
  fromDate?: string;
  toDate?: string;
}): Promise<DhanPreviewResult> {
  const auth = await authorizeDhanAccount(input.accountKey, false);
  if (!auth.ok) return auth;
  const { account } = auth;
  const mode = input.mode ?? 'eod';
  const { fromDate, toDate } = resolveDateWindow(account.key, mode, input.fromDate, input.toDate);

  try {
    const { profileAssets, allInvTxns, txnsByAsset, mapped } = await fetchAndMapTrades(
      account,
      mode,
      fromDate,
      toDate,
    );
    applyUsCostRate(
      mapped.rows,
      usdContextForProfile(account.profileId, undefined).rate,
      usOverridesFromTxns(allInvTxns, mapped.rows),
    );

    const byAssetKey = new Map<string, { existingAsset?: Asset; rows: MappedInvestmentTxn[] }>();
    for (const row of mapped.rows) {
      const sym = tradeSymbol(row);
      const isin = (row.assetKeyTrade.isin ?? '').trim().toUpperCase() || null;
      const existingAsset = findMatchingAsset(profileAssets, {
        symbol: sym,
        tradingSymbol: (row.assetKeyTrade.tradingSymbol ?? '').trim() || undefined,
        isin,
        exchangeSegment: row.exchangeSegment,
      });
      const key = existingAsset ? `id:${existingAsset.id}` : `new:${isin ?? sym.toUpperCase()}`;
      const bucket = byAssetKey.get(key) ?? { existingAsset, rows: [] };
      bucket.rows.push(row);
      byAssetKey.set(key, bucket);
    }

    const items: DhanPreviewItem[] = [];
    for (const { existingAsset, rows: assetRows } of byAssetKey.values()) {
      const classified = classifyAssetRows(
        existingAsset ? (txnsByAsset.get(existingAsset.id) ?? []) : [],
        assetRows,
        mode,
      );
      for (const { row: r, status, reason } of classified) {
        items.push({
          externalId: r.externalId,
          accountKey: account.key,
          date: r.date,
          symbol: tradeSymbol(r),
          isin: (r.assetKeyTrade.isin ?? '').trim().toUpperCase() || null,
          assetAction: existingAsset ? 'existing' : 'create',
          action: r.action,
          units: r.units,
          price: r.price,
          sellPrice: r.sellPrice,
          amount: r.amount,
          fees: r.fees,
          productType: r.productType,
          exchangeSegment: r.exchangeSegment,
          syncStatus: r.syncStatus,
          usdPrice: r.assetKeyTrade.usdPrice != null ? new Decimal(r.assetKeyTrade.usdPrice).toFixed(2) : null,
          usdAmount: r.usdAmount ?? null,
          usdFees: r.usdFees ?? null,
          fxRate: r.fxRate ?? r.assetKeyTrade.fxRate ?? null,
          status,
          reason,
        });
      }
    }

    items.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.symbol.localeCompare(b.symbol)));
    return { ok: true, accountKey: account.key, mode, fromDate, toDate, items, warnings: mapped.warnings };
  } catch (error) {
    return failed(error instanceof Error ? error.message : 'Failed to preview Dhan trades.');
  }
}

export async function syncDhanAccount(input: {
  accountKey: string;
  mode?: SyncMode;
  fromDate?: string;
  toDate?: string;
  approvedExternalIds?: string[];
  accountId?: number | null;
  usAccountId?: number | null;
}): Promise<DhanSyncResult> {
  const auth = await authorizeDhanAccount(input.accountKey, true);
  if (!auth.ok) return auth;
  const { account } = auth;
  const mode = input.mode ?? 'eod';
  const { fromDate, toDate, prevSynced } = resolveDateWindow(account.key, mode, input.fromDate, input.toDate);
  const approvedSet = input.approvedExternalIds ? new Set(input.approvedExternalIds) : undefined;

  try {
    const { allInvTxns, mapped, fetchedFx } = await fetchAndMapTrades(account, mode, fromDate, toDate);
    if (fetchedFx.size) applyFxRates(db, fetchedFx);
    if (approvedSet) mapped.rows = mapped.rows.filter((r) => approvedSet.has(r.externalId));

    // US rows: price them at the USD account's running cost-pool rate, then reconcile Dhan's actual cash.
    const usRowsAll = mapped.rows.filter((r) => isUsExchangeSegment(r.exchangeSegment) && r.usdAmount != null);
    if (usRowsAll.length) {
      const ctx = usdContextForProfile(account.profileId, input.usAccountId);
      applyUsCostRate(mapped.rows, ctx.rate, usOverridesFromTxns(allInvTxns, mapped.rows));
      if (ctx.account?.currency === 'USD' && ctx.accountId !== null) {
        try {
          const fund = await getDhanGlobalFundLimit(account);
          const actual = fund.actualCash ?? fund.availableCash;
          if (actual != null && Number.isFinite(actual)) {
            const existingIds = new Set(allInvTxns.map((r) => r.externalId).filter((v): v is string => Boolean(v)));
            if (usRowsAll.every((r) => !existingIds.has(r.externalId))) {
              const effect = usRowsAll.reduce(
                (sum, r) => sum + (r.action === 'buy' ? -(r.usdAmount! + (r.usdFees ?? 0)) : r.usdAmount! - (r.usdFees ?? 0)),
                0,
              );
              const gap = accountBalance(ctx.account, ctx.flows, today()) + effect - Math.round(actual * 100);
              if (gap > 0) {
                const weights = usRowsAll.map((r) => Math.abs(r.usdAmount!));
                const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
                let handed = 0;
                usRowsAll.forEach((r, i) => {
                  const share = i === usRowsAll.length - 1 ? gap - handed : Math.floor((gap * weights[i]!) / totalWeight);
                  handed += share;
                  r.usdFees = (r.usdFees ?? 0) + share;
                });
                applyUsCostRate(mapped.rows, ctx.rate);
                mapped.warnings.push(`Allocated $${(gap / 100).toFixed(2)} of extra Dhan US charges shown in its cash balance.`);
              } else if (gap < 0) {
                mapped.warnings.push(`Dhan US cash is $${(Math.abs(gap) / 100).toFixed(2)} more than these trades explain.`);
              }
            }
          }
        } catch {
          // Cash reconciliation is best-effort; the trades still import.
        }
      }
    }

    const warnings = [...mapped.warnings];
    let imported = 0;
    let updated = 0;
    let skipped = mapped.skippedCount;
    let assetsCreated = 0;

    db.transaction((tx) => {
      const txDb = tx as unknown as Db;
      const ind = resolveLinkedAccountId(txDb, account.profileId, input.accountId, 'india');
      if (ind.warning) warnings.push(ind.warning);
      const us = mapped.rows.some((r) => isUsExchangeSegment(r.exchangeSegment))
        ? resolveLinkedAccountId(txDb, account.profileId, input.usAccountId, 'us')
        : { accountId: null, warning: null };
      if (us.warning) warnings.push(us.warning);

      const byAsset = new Map<number, { assetName: string; rows: MappedInvestmentTxn[] }>();
      for (const row of mapped.rows) {
        const resolved = resolveOrCreateAsset(txDb, account.profileId, row.assetKeyTrade, row.date);
        if (resolved.created) assetsCreated++;
        const bucket = byAsset.get(resolved.assetId) ?? { assetName: resolved.assetName, rows: [] };
        bucket.rows.push(row);
        byAsset.set(resolved.assetId, bucket);
      }

      const nowIso = new Date().toISOString();
      const txInvByAsset = groupByAsset(
        tx
          .select()
          .from(investmentTransactions)
          .where(eq(investmentTransactions.profileId, account.profileId))
          .all(),
      );

      for (const [assetId, { assetName, rows: assetRows }] of byAsset) {
        for (const item of classifyAssetRows(txInvByAsset.get(assetId) ?? [], assetRows, mode)) {
          const { row: r, existing, status, runningHeldAfter } = item;
          if (status === 'skip_oversell') {
            skipped++;
            warnings.push(
              `Skipped sell of ${r.units} ${tradeSymbol(r)} on ${r.date}: only ${runningHeldAfter} held in Hisaab — backfill earlier trades or add opening balance.`,
            );
            continue;
          }
          if (status === 'skip_duplicate') {
            skipped++;
            continue;
          }
          const rowValues = {
            date: r.date,
            action: r.action,
            units: r.units,
            price: r.price,
            sellPrice: r.sellPrice,
            amount: r.amount,
            fees: r.fees,
            fxRate: r.fxRate ?? null,
            usdPrice: r.usdPrice ?? null,
            usdAmount: r.usdAmount ?? null,
            usdFees: r.usdFees ?? null,
            note: r.note,
            platform: `Dhan (${account.clientId})`,
            syncStatus: r.syncStatus,
            productType: r.productType,
            exchangeSegment: r.exchangeSegment,
          };
          const targetAccountId = isUsExchangeSegment(r.exchangeSegment) ? us.accountId : ind.accountId;
          if (status === 'new') {
            const inserted = tx
              .insert(investmentTransactions)
              .values({
                profileId: account.profileId,
                assetId,
                ...rowValues,
                source: r.source,
                externalId: r.externalId,
              })
              .returning({ id: investmentTransactions.id })
              .get();
            if (targetAccountId !== null) {
              upsertLinkedMoneyTxn(txDb, account.profileId, inserted.id, assetName, r, targetAccountId, true, nowIso);
            }
            imported++;
          } else {
            tx.update(investmentTransactions)
              .set({ ...rowValues, updatedAt: nowIso })
              .where(eq(investmentTransactions.id, existing!.id))
              .run();
            upsertLinkedMoneyTxn(
              txDb,
              account.profileId,
              existing!.id,
              assetName,
              r,
              targetAccountId,
              existing!.action !== r.action,
              nowIso,
            );
            updated++;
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
    return { ok: true, accountKey: account.key, mode, imported, updated, skipped, assetsCreated, warnings };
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

/**
 * Remove all Dhan-synced investment transactions for the account's profile and reset its sync cursor.
 * Does not touch manual or Value Research-imported transactions.
 */
export async function clearDhanSyncedTrades(
  accountKey: string,
): Promise<{ ok: true; deleted: number } | ActionFailure> {
  const auth = await authorizeDhanAccount(accountKey, true);
  if (!auth.ok) return auth;
  const { account } = auth;
  let deleted = 0;
  db.transaction((tx) => {
    deleted = tx
      .delete(investmentTransactions)
      .where(and(eq(investmentTransactions.profileId, account.profileId), eq(investmentTransactions.source, 'dhan')))
      .run().changes as number;
    tx.delete(brokerSyncRuns).where(eq(brokerSyncRuns.accountKey, account.key)).run();
  });
  revalidate();
  return { ok: true, deleted };
}

function diffHoldings<T>(
  brokerRows: readonly T[],
  hisaabMap: Map<string, { symbol: string; qty: number }>,
  showIsin: boolean,
  read: (row: T) => { key: string; isin: string; symbol: string; qty: number } | null,
): DhanHoldingDiff[] {
  const items: DhanHoldingDiff[] = [];
  const seen = new Set<string>();
  for (const row of brokerRows) {
    const info = read(row);
    if (!info) continue;
    seen.add(info.key);
    const h = hisaabMap.get(info.key);
    const hisaabQty = h?.qty ?? 0;
    const diff = info.qty - hisaabQty;
    items.push({
      isin: info.isin,
      symbol: info.symbol,
      dhanQty: info.qty,
      hisaabQty,
      diff,
      status: !h ? 'missing_in_hisaab' : Math.abs(diff) < 1e-6 ? 'match' : 'mismatch',
    });
  }
  for (const [key, h] of hisaabMap) {
    if (seen.has(key)) continue;
    items.push({
      isin: showIsin ? key : '',
      symbol: h.symbol,
      dhanQty: 0,
      hisaabQty: h.qty,
      diff: -h.qty,
      status: 'missing_in_dhan',
    });
  }
  return items;
}

export async function getDhanHoldingsReconciliation(accountKey: string): Promise<DhanReconcileResult> {
  const auth = await authorizeDhanAccount(accountKey, false);
  if (!auth.ok) return auth;
  const { account } = auth;

  try {
    const dhanHoldings = await getDhanHoldings(account);
    let globalHoldings: DhanGlobalHolding[] = [];
    let globalLoaded = false;
    try {
      globalHoldings = await getDhanGlobalHoldings(account);
      globalLoaded = true;
    } catch {
      // Account may not have US onboarding; Indian reconciliation still works.
    }
    const { profileAssets, txnsByAsset } = loadProfileTradeState(db, account.profileId);
    const hisaabByIsin = new Map<string, { symbol: string; qty: number }>();
    const hisaabByUs = new Map<string, { symbol: string; qty: number }>();

    for (const a of profileAssets) {
      if (a.type !== 'stock' && a.type !== 'etf') continue;
      const rawTxns = (txnsByAsset.get(a.id) ?? []).filter((t) => t.action !== 'intraday');
      const key = (a.symbol ?? a.name).trim().toUpperCase();
      if (a.currency === 'USD') {
        const qty = computeHolding(rawTxns as HoldingTxn[]).units.toNumber();
        if (qty > 0) hisaabByUs.set(key, { symbol: key, qty });
        continue;
      }
      if (!/^IN[A-Z0-9]{10}$/.test((a.symbol ?? '').trim().toUpperCase()) && !rawTxns.some((t) => t.source === 'dhan')) {
        continue;
      }
      const qty = computeHolding(rawTxns as HoldingTxn[]).units.toNumber();
      if (qty > 0) hisaabByIsin.set(key, { symbol: a.name, qty });
    }

    const items = [
      ...diffHoldings(dhanHoldings, hisaabByIsin, true, (dh) => {
        const isin = (dh.isin ?? '').trim().toUpperCase();
        return { key: isin || dh.tradingSymbol.trim().toUpperCase(), isin: isin || dh.tradingSymbol, symbol: dh.tradingSymbol, qty: dh.totalQty };
      }),
      ...(globalLoaded
        ? diffHoldings(globalHoldings, hisaabByUs, false, (dh) => {
            const ticker = dh.tradingSymbol.trim().toUpperCase();
            return ticker ? { key: ticker, isin: '', symbol: ticker, qty: dh.quantity } : null;
          })
        : []),
    ];

    return { ok: true, accountKey: account.key, items };
  } catch (error) {
    return failed(error instanceof Error ? error.message : 'Failed to reconcile Dhan holdings.');
  }
}
