'use server';

import { and, asc, desc, eq } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import { revalidatePath } from 'next/cache';
import { AuthError, requireProfileAccess } from '@/lib/auth/session';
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
import { resolveOrCreateAsset } from '@/lib/brokers/dhan/assetResolver';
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
import { applyFxRates } from '@/lib/actions/applyPrices';
import { accountBalance } from '@/lib/domain/balances';
import { usdCentsToPaise, usdPoolRate } from '@/lib/domain/fx';
import { ACTION_LABELS } from '@/lib/domain/assets';
import { addDays, isValidDate, today, type IsoDate } from '@/lib/domain/dates';
import { computeHolding, linkedMoneyRow, type HoldingTxn } from '@/lib/domain/holdings';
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

function revalidate() {
  revalidatePath('/investments', 'layout');
  revalidatePath('/money', 'layout');
  revalidatePath('/reports');
  revalidatePath('/settings');
  revalidatePath('/');
}

function findDhanWalletAccountId(tx: Db, profileId: number): number | null {
  const profileAccounts = tx
    .select({
      id: accounts.id,
      name: accounts.name,
      type: accounts.type,
      archived: accounts.archived,
    })
    .from(accounts)
    .where(and(eq(accounts.profileId, profileId), eq(accounts.archived, 0)))
    .orderBy(asc(accounts.sortOrder), asc(accounts.id))
    .all();

  const exactWallet = profileAccounts.find(
    (a) => a.name.trim().toLowerCase() === 'dhan wallet',
  );
  if (exactWallet) return exactWallet.id;

  const fallbackWallet = profileAccounts.find(
    (a) => a.type === 'wallet' && a.name.trim().toLowerCase() === 'dhan',
  );
  return fallbackWallet?.id ?? null;
}

function resolveUsSyncAccountId(
  tx: Db,
  profileId: number,
  accountIdArg?: number | null,
): { accountId: number | null; warning: string | null } {
  if (accountIdArg === null) return { accountId: null, warning: null };
  if (typeof accountIdArg === 'number') {
    const owned = tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.id, accountIdArg), eq(accounts.profileId, profileId)))
      .get();
    if (!owned) {
      throw new Error('That US Money account no longer exists. Choose another.');
    }
    return { accountId: owned.id, warning: null };
  }
  const profileAccounts = tx
    .select({ id: accounts.id, name: accounts.name })
    .from(accounts)
    .where(and(eq(accounts.profileId, profileId), eq(accounts.archived, 0)))
    .orderBy(asc(accounts.sortOrder), asc(accounts.id))
    .all();
  const usWallet = profileAccounts.find((a) => /dhan.*usa|usa.*dhan/i.test(a.name.trim()));
  if (!usWallet) {
    return {
      accountId: null,
      warning:
        'No "Dhan USA account" found in Money for this profile — US trades imported without a linked account.',
    };
  }
  return { accountId: usWallet.id, warning: null };
}

function resolveSyncAccountId(
  tx: Db,
  profileId: number,
  accountIdArg?: number | null,
): { accountId: number | null; warning: string | null } {
  if (accountIdArg === null) return { accountId: null, warning: null };
  if (typeof accountIdArg === 'number') {
    const owned = tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(and(eq(accounts.id, accountIdArg), eq(accounts.profileId, profileId)))
      .get();
    if (!owned) {
      throw new Error('That Money account no longer exists. Choose another.');
    }
    return { accountId: owned.id, warning: null };
  }
  const walletId = findDhanWalletAccountId(tx, profileId);
  if (!walletId) {
    return {
      accountId: null,
      warning:
        'No "Dhan Wallet" account found in Money for this profile — transactions imported without a linked account.',
    };
  }
  return { accountId: walletId, warning: null };
}

type UsdContext = {
  accountId: number | null;
  account: typeof accounts.$inferSelect | null;
  rate: string | null;
  flows: {
    id: number;
    date: IsoDate;
    type: 'income' | 'expense' | 'transfer';
    amount: number;
    toAmount: number | null;
    fxRate: string | null;
    accountId: number | null;
    toAccountId: number | null;
  }[];
};

/** The US Money account for a profile and its running USD cost-pool rate (null for an INR account). */
function usdContextForProfile(profileId: number, usAccountIdArg?: number | null): UsdContext {
  const all = db.select().from(accounts).where(eq(accounts.profileId, profileId)).all();
  let accountId: number | null = null;
  if (typeof usAccountIdArg === 'number') accountId = usAccountIdArg;
  else if (usAccountIdArg === undefined) {
    const found = all.find(
      (a) => a.archived === 0 && /dhan.*usa|usa.*dhan/i.test(a.name.trim()),
    );
    accountId = found?.id ?? null;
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
  const latest = db
    .select({ rate: fxRates.rate })
    .from(fxRates)
    .orderBy(desc(fxRates.date))
    .limit(1)
    .get();
  return {
    accountId,
    account,
    rate: usdPoolRate(account, all, flows, latest?.rate ?? null),
    flows,
  };
}

type UsOverride = { fxRate: string | null; usdFees: number | null };

/** Stored rate/fees for already-imported US orders, so a re-sync reprices them identically. */
function usOverridesForProfile(
  profileId: number,
  rows: readonly MappedInvestmentTxn[],
): Map<string, UsOverride> {
  const ids = new Set(
    rows.filter((r) => isUsExchangeSegment(r.exchangeSegment)).map((r) => r.externalId),
  );
  const out = new Map<string, UsOverride>();
  if (!ids.size) return out;
  for (const t of db
    .select({
      externalId: investmentTransactions.externalId,
      fxRate: investmentTransactions.fxRate,
      usdFees: investmentTransactions.usdFees,
    })
    .from(investmentTransactions)
    .where(eq(investmentTransactions.profileId, profileId))
    .all()) {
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
    if (!isUsExchangeSegment(r.exchangeSegment) || r.usdAmount == null || r.usdPrice == null) {
      continue;
    }
    const ov = overrides.get(r.externalId);
    const rate = ov?.fxRate ?? costRate ?? r.fxRate;
    if (!rate) continue;
    const usdFees = ov?.usdFees ?? r.usdFees ?? 0;
    r.usdFees = usdFees;
    r.fxRate = rate;
    r.price = new Decimal(r.usdPrice)
      .times(rate)
      .toDecimalPlaces(6, Decimal.ROUND_HALF_UP)
      .toFixed();
    r.amount = usdCentsToPaise(r.usdAmount, rate);
    r.fees = usdCentsToPaise(usdFees, rate);
    const netCents = r.action === 'sell' ? r.usdAmount - usdFees : r.usdAmount + usdFees;
    const orderId = r.externalId.split(':order:')[1] ?? r.assetKeyTrade.orderId;
    r.note = `Dhan US order ${orderId}. $${new Decimal(r.usdPrice).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)}/unit, $${new Decimal(netCents).div(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2)} net at ${rate}`;
  }
}

const sameDecimal = (a: string | null | undefined, b: string | null | undefined): boolean => {
  if (a == null || b == null) return a == null && b == null;
  return new Decimal(a).eq(b);
};

/** True when an incoming Dhan row would write exactly what is already stored. */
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

  const targetAccountId = linked
    ? (linked.accountId ?? linked.toAccountId ?? linkedAccountId)
    : linkedAccountId;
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
  const moneyRow = {
    ...baseRow,
    fxRate: nativeUsd ? (r.fxRate ?? null) : null,
    toAmount: null as number | null,
  };
  if (moneyRow.amount <= 0) {
    if (linked) {
      tx.delete(transactions)
        .where(and(eq(transactions.id, linked.id), eq(transactions.profileId, profileId)))
        .run();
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
      .values({
        profileId,
        ...moneyRow,
        date: r.date,
        description,
        note: r.note,
        investmentTxnId: invId,
      })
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
    // Accounts without US onboarding don't need a warning on every sync.
    if (/INX-\d+|not\s+(?:onboarded|enabled|activated|available)/i.test(msg)) {
      return { trades: [], warnings: [], fxRates: new Map() };
    }
    return { trades: [], warnings: [`US stocks skipped: ${msg}`], fxRates: new Map() };
  }
  if (!raw.length) return { trades: [], warnings: [], fxRates: new Map() };

  const filtered = raw.filter((t) => {
    const date = (t.tradeDate ?? '').trim();
    if (!isValidDate(date)) return false;
    if (mode === 'live') {
      return date >= addDays(today(), -2) && date <= today();
    }
    return date >= fromDate && date <= toDate;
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
      const holdings = await getDhanGlobalHoldings(account);
      for (const h of holdings) {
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

  const dates = filtered
    .map((t) => (t.tradeDate ?? '').trim())
    .filter(isValidDate)
    .sort();
  const first = dates[0]!;
  const last = dates[dates.length - 1]!;
  let fxRates: Map<IsoDate, string>;
  try {
    fxRates = await usdInrCloses(addDays(first, -7), last);
  } catch (error) {
    return {
      trades: [],
      warnings: [
        `US stocks skipped: ${
          error instanceof Error ? error.message : 'Could not fetch the USD/INR rate.'
        }`,
      ],
      fxRates: new Map(),
    };
  }
  return { ...normalizeUsTrades(filtered, instruments, fxRates), fxRates };
}

async function fetchRawTradesForSync(
  account: DhanAccountConfig,
  mode: SyncMode,
  fromDate: IsoDate,
  toDate: IsoDate,
): Promise<{ rawTrades: DhanTrade[]; warnings: string[]; fxRates: Map<IsoDate, string> }> {
  let rawTrades =
    mode === 'live'
      ? await getDhanTodayTrades(account)
      : await getDhanTradeHistory(account, fromDate, toDate);

  // Live /v2/trades omits ISIN; enrich from /v2/holdings so we match existing ISIN assets.
  if (
    mode === 'live' &&
    rawTrades.some((t) => !isUsExchangeSegment(t.exchangeSegment) && !t.isin)
  ) {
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

  const us = await fetchUsTradesForSync(account, mode, fromDate, toDate);
  return { rawTrades: [...rawTrades, ...us.trades], warnings: us.warnings, fxRates: us.fxRates };
}

async function fetchAndMapForAccount(
  account: DhanAccountConfig,
  mode: SyncMode,
  fromDateArg?: string,
  toDateArg?: string,
) {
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

  const { rawTrades, warnings: tradeWarnings } = await fetchRawTradesForSync(
    account,
    mode,
    fromDate,
    toDate,
  );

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
  applyUsCostRate(
    mapped.rows,
    usdContextForProfile(account.profileId, undefined).rate,
    usOverridesForProfile(account.profileId, mapped.rows),
  );
  mapped.warnings.unshift(...tradeWarnings);
  return { fromDate, toDate, prevSynced, profileAssets, mapped };
}

function findMatchingAsset(
  profileAssets: readonly Asset[],
  trade: { symbol: string; tradingSymbol?: string; isin: string | null; exchangeSegment: string },
): Asset | undefined {
  const isFno = trade.exchangeSegment.toUpperCase().includes('FNO');
  const isUs = isUsExchangeSegment(trade.exchangeSegment);
  const sym = (trade.tradingSymbol ?? trade.symbol).trim().toUpperCase();
  const isin = (trade.isin ?? '').trim().toUpperCase();
  if (isFno) {
    const fnoSym = trade.symbol.trim().toUpperCase();
    return profileAssets.find((a) => a.type === 'fno' && (a.symbol ?? '').trim().toUpperCase() === fnoSym);
  }
  if (isUs) {
    return sym
      ? profileAssets.find(
          (a) =>
            a.currency === 'USD' &&
            (a.type === 'stock' || a.type === 'etf') &&
            (a.symbol ?? '').trim().toUpperCase() === sym,
        )
      : undefined;
  }
  if (isin) {
    const byIsin = profileAssets.find(
      (a) => a.currency !== 'USD' && (a.symbol ?? '').trim().toUpperCase() === isin,
    );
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

/**
 * Read-only preview of Dhan trades: inspects what would be imported, updated, or skipped
 * without modifying any assets, transactions, or sync state in SQLite.
 */
export async function previewDhanSync(input: {
  accountKey: string;
  mode?: SyncMode;
  fromDate?: string;
  toDate?: string;
}): Promise<DhanPreviewResult> {
  try {
    await requireProfileAccess({ write: false });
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

  const mode = input.mode ?? 'eod';
  try {
    const { fromDate, toDate, profileAssets, mapped } = await fetchAndMapForAccount(
      account,
      mode,
      input.fromDate,
      input.toDate,
    );

    const warnings = [...mapped.warnings];
    const items: DhanPreviewItem[] = [];

    // Group mapped rows by existing asset (or virtual key for new assets)
    const byAssetKey = new Map<string, { existingAsset?: Asset; rows: typeof mapped.rows }>();
    for (const row of mapped.rows) {
      const sym = (row.assetKeyTrade.customSymbol || row.assetKeyTrade.tradingSymbol || row.assetKeyTrade.securityId).trim();
      const tradingSym = (row.assetKeyTrade.tradingSymbol ?? '').trim();
      const isin = (row.assetKeyTrade.isin ?? '').trim().toUpperCase() || null;
      const existingAsset = findMatchingAsset(profileAssets, {
        symbol: sym,
        tradingSymbol: tradingSym || undefined,
        isin,
        exchangeSegment: row.exchangeSegment,
      });
      const key = existingAsset ? `id:${existingAsset.id}` : `new:${isin ?? sym.toUpperCase()}`;
      const bucket = byAssetKey.get(key) ?? { existingAsset, rows: [] };
      bucket.rows.push(row);
      byAssetKey.set(key, bucket);
    }

    for (const { existingAsset, rows: assetRows } of byAssetKey.values()) {
      const existingTxns = existingAsset
        ? db
            .select()
            .from(investmentTransactions)
            .where(eq(investmentTransactions.assetId, existingAsset.id))
            .all()
        : [];
      const incomingIds = new Set(assetRows.map((r) => r.externalId));
      let runningHeld = computeExistingHeldUnits(existingTxns, incomingIds);
      const existingByExt = new Map(
        existingTxns
          .filter((t) => t.source === 'dhan' && t.externalId)
          .map((t) => [t.externalId!, t]),
      );
      const matchedNonDhanIds = new Set<number>();

      const ACTION_ORDER = { buy: 0, intraday: 1, sell: 2 } as const;
      const sorted = [...assetRows].sort((a, b) =>
        a.date < b.date ? -1 : a.date > b.date ? 1 : ACTION_ORDER[a.action] - ACTION_ORDER[b.action],
      );
      for (const r of sorted) {
        const sym = (r.assetKeyTrade.customSymbol || r.assetKeyTrade.tradingSymbol || r.assetKeyTrade.securityId).trim();
        const isin = (r.assetKeyTrade.isin ?? '').trim().toUpperCase() || null;
        const baseItem: Omit<DhanPreviewItem, 'status' | 'reason'> = {
          externalId: r.externalId,
          accountKey: account.key,
          date: r.date,
          symbol: sym,
          isin,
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
          usdPrice:
            r.assetKeyTrade.usdPrice != null
              ? new Decimal(r.assetKeyTrade.usdPrice).toFixed(2)
              : null,
          usdAmount: r.usdAmount ?? null,
          usdFees: r.usdFees ?? null,
          fxRate: r.fxRate ?? r.assetKeyTrade.fxRate ?? null,
        };

        const existing = existingByExt.get(r.externalId);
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
            items.push({
              ...baseItem,
              status: 'skip_duplicate',
              reason: 'Matches existing Value Research / manual trade',
            });
            continue;
          }
        }

        if (r.action === 'buy') {
          runningHeld = runningHeld.plus(r.units);
        } else if (r.action === 'sell') {
          const sellQty = new Decimal(r.units);
          if (sellQty.gt(runningHeld)) {
            items.push({
              ...baseItem,
              status: 'skip_oversell',
              reason: `Only ${runningHeld.toFixed()} held in Hisaab`,
            });
            continue;
          }
          runningHeld = runningHeld.minus(sellQty);
        }

        if (!existing) {
          items.push({ ...baseItem, status: 'new', reason: null });
        } else if (sameAsExisting(r, existing)) {
          items.push({ ...baseItem, status: 'skip_duplicate', reason: 'Already in Hisaab' });
        } else if (mode === 'eod' || existing.syncStatus === 'provisional') {
          items.push({
            ...baseItem,
            status: 'update',
            reason: existing.syncStatus === 'provisional' ? 'Settle provisional trade' : 'Update existing Dhan order',
          });
        } else {
          items.push({
            ...baseItem,
            status: 'skip_duplicate',
            reason: 'Already settled in Hisaab',
          });
        }
      }
    }

    items.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.symbol.localeCompare(b.symbol)));
    return { ok: true, accountKey: account.key, mode, fromDate, toDate, items, warnings };
  } catch (error) {
    return failed(error instanceof Error ? error.message : 'Failed to preview Dhan trades.');
  }
}

async function runSyncForAccount(
  account: DhanAccountConfig,
  mode: SyncMode,
  fromDateArg?: string,
  toDateArg?: string,
  approvedExternalIds?: ReadonlySet<string>,
  linkedAccountIdArg?: number | null,
  usLinkedAccountIdArg?: number | null,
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
    const { rawTrades, warnings: tradeWarnings, fxRates: fetchedFx } = await fetchRawTradesForSync(
      account,
      mode,
      fromDate,
      toDate,
    );
    if (fetchedFx.size) applyFxRates(db, fetchedFx);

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
    mapped.warnings.unshift(...tradeWarnings);
    if (approvedExternalIds) {
      mapped.rows = mapped.rows.filter((r) => approvedExternalIds.has(r.externalId));
    }

    // US rows: price them at the USD account's running cost-pool rate, then reconcile
    // Dhan's actual cash (its trade API can omit a few cents of charges).
    const usRowsAll = mapped.rows.filter(
      (r) => isUsExchangeSegment(r.exchangeSegment) && r.usdAmount != null,
    );
    if (usRowsAll.length) {
      const ctx = usdContextForProfile(account.profileId, usLinkedAccountIdArg);
      applyUsCostRate(
        mapped.rows,
        ctx.rate,
        usOverridesForProfile(account.profileId, mapped.rows),
      );
      if (ctx.account?.currency === 'USD' && ctx.accountId !== null) {
        try {
          const fund = await getDhanGlobalFundLimit(account);
          const actual = fund.actualCash ?? fund.availableCash;
          if (actual != null && Number.isFinite(actual)) {
            const existingIds = new Set(
              db
                .select({ externalId: investmentTransactions.externalId })
                .from(investmentTransactions)
                .where(eq(investmentTransactions.profileId, account.profileId))
                .all()
                .map((r) => r.externalId)
                .filter((v): v is string => Boolean(v)),
            );
            const allNew = usRowsAll.every((r) => !existingIds.has(r.externalId));
            if (allNew) {
              const effect = usRowsAll.reduce((sum, r) => {
                const fees = r.usdFees ?? 0;
                return sum + (r.action === 'buy' ? -(r.usdAmount! + fees) : r.usdAmount! - fees);
              }, 0);
              const expected = accountBalance(ctx.account, ctx.flows, today()) + effect;
              const gap = expected - Math.round(actual * 100);
              if (gap > 0) {
                const weights = usRowsAll.map((r) => Math.abs(r.usdAmount!));
                const totalWeight = weights.reduce((a, b) => a + b, 0) || 1;
                let handed = 0;
                usRowsAll.forEach((r, i) => {
                  const share =
                    i === usRowsAll.length - 1
                      ? gap - handed
                      : Math.floor((gap * weights[i]!) / totalWeight);
                  handed += share;
                  r.usdFees = (r.usdFees ?? 0) + share;
                });
                applyUsCostRate(mapped.rows, ctx.rate);
                mapped.warnings.push(
                  `Allocated $${(gap / 100).toFixed(2)} of extra Dhan US charges shown in its cash balance.`,
                );
              } else if (gap < 0) {
                mapped.warnings.push(
                  `Dhan US cash is $${(Math.abs(gap) / 100).toFixed(2)} more than these trades explain.`,
                );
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
      const { accountId: linkedAccountId, warning: accountWarning } = resolveSyncAccountId(
        txDb,
        account.profileId,
        linkedAccountIdArg,
      );
      if (accountWarning) warnings.push(accountWarning);

      const hasUsRows = mapped.rows.some((r) => isUsExchangeSegment(r.exchangeSegment));
      let usLinkedAccountId: number | null = null;
      if (hasUsRows) {
        const resolvedUs = resolveUsSyncAccountId(txDb, account.profileId, usLinkedAccountIdArg);
        usLinkedAccountId = resolvedUs.accountId;
        if (resolvedUs.warning) warnings.push(resolvedUs.warning);
      }

      // Group mapped rows by resolved assetId to enforce OversellError safety chronologically
      const byAsset = new Map<number, { assetName: string; rows: typeof mapped.rows }>();
      for (const row of mapped.rows) {
        const resolved = resolveOrCreateAsset(txDb, account.profileId, row.assetKeyTrade, row.date);
        if (resolved.created) assetsCreated++;
        const bucket = byAsset.get(resolved.assetId) ?? { assetName: resolved.assetName, rows: [] };
        bucket.rows.push(row);
        byAsset.set(resolved.assetId, bucket);
      }

      const nowIso = new Date().toISOString();

      for (const [assetId, { assetName, rows: assetRows }] of byAsset) {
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

        const ACTION_ORDER = { buy: 0, intraday: 1, sell: 2 } as const;
        const sorted = [...assetRows].sort((a, b) =>
          a.date < b.date ? -1 : a.date > b.date ? 1 : ACTION_ORDER[a.action] - ACTION_ORDER[b.action],
        );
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
            const inserted = tx
              .insert(investmentTransactions)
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
                fxRate: r.fxRate ?? null,
                usdPrice: r.usdPrice ?? null,
                usdAmount: r.usdAmount ?? null,
                usdFees: r.usdFees ?? null,
                note: r.note,
                platform: `Dhan (${account.clientId})`,
                source: r.source,
                externalId: r.externalId,
                syncStatus: r.syncStatus,
                productType: r.productType,
                exchangeSegment: r.exchangeSegment,
              })
              .returning({ id: investmentTransactions.id })
              .get();
            const rowAccountId = isUsExchangeSegment(r.exchangeSegment)
              ? usLinkedAccountId
              : linkedAccountId;
            if (rowAccountId !== null) {
              upsertLinkedMoneyTxn(
                txDb,
                account.profileId,
                inserted.id,
                assetName,
                r,
                rowAccountId,
                true,
                nowIso,
              );
            }
            imported++;
          } else if (sameAsExisting(r, existing)) {
            skipped++;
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
                fxRate: r.fxRate ?? null,
                usdPrice: r.usdPrice ?? null,
                usdAmount: r.usdAmount ?? null,
                usdFees: r.usdFees ?? null,
                note: r.note,
                platform: `Dhan (${account.clientId})`,
                syncStatus: r.syncStatus,
                productType: r.productType,
                exchangeSegment: r.exchangeSegment,
                updatedAt: nowIso,
              })
              .where(eq(investmentTransactions.id, existing.id))
              .run();
            upsertLinkedMoneyTxn(
              txDb,
              account.profileId,
              existing.id,
              assetName,
              r,
              isUsExchangeSegment(r.exchangeSegment) ? usLinkedAccountId : linkedAccountId,
              existing.action !== r.action,
              nowIso,
            );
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
  approvedExternalIds?: string[];
  accountId?: number | null;
  usAccountId?: number | null;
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

  const approvedSet = input.approvedExternalIds ? new Set(input.approvedExternalIds) : undefined;
  return runSyncForAccount(
    account,
    input.mode ?? 'eod',
    input.fromDate,
    input.toDate,
    approvedSet,
    input.accountId,
    input.usAccountId,
  );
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
    let globalHoldings: DhanGlobalHolding[] = [];
    let globalLoaded = false;
    try {
      globalHoldings = await getDhanGlobalHoldings(account);
      globalLoaded = true;
    } catch {
      // Account may not have US onboarding; Indian reconciliation still works.
    }
    const profileAssets = db
      .select()
      .from(assets)
      .where(eq(assets.profileId, account.profileId))
      .all() as Asset[];

    const deliveryAssets = profileAssets.filter(
      (a) => a.type === 'stock' || a.type === 'etf',
    );
    const hisaabByIsin = new Map<string, { symbol: string; qty: number }>();
    const hisaabByUs = new Map<string, { symbol: string; qty: number }>();

    for (const a of deliveryAssets) {
      const rawTxns = db
        .select()
        .from(investmentTransactions)
        .where(eq(investmentTransactions.assetId, a.id))
        .all()
        .filter((t) => t.action !== 'intraday');
      if (a.currency === 'USD') {
        const qty = computeHolding(rawTxns as HoldingTxn[]).units.toNumber();
        if (qty <= 0) continue;
        const key = (a.symbol ?? a.name).trim().toUpperCase();
        hisaabByUs.set(key, { symbol: key, qty });
        continue;
      }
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

    if (globalLoaded) {
      const seenUs = new Set<string>();
      for (const dh of globalHoldings) {
        const ticker = dh.tradingSymbol.trim().toUpperCase();
        if (!ticker) continue;
        seenUs.add(ticker);
        const h = hisaabByUs.get(ticker);
        const hisaabQty = h?.qty ?? 0;
        const diff = dh.quantity - hisaabQty;
        items.push({
          isin: '',
          symbol: ticker,
          dhanQty: dh.quantity,
          hisaabQty,
          diff,
          status: !h ? 'missing_in_hisaab' : Math.abs(diff) < 1e-6 ? 'match' : 'mismatch',
        });
      }
      for (const [key, h] of hisaabByUs) {
        if (seenUs.has(key)) continue;
        items.push({
          isin: '',
          symbol: key,
          dhanQty: 0,
          hisaabQty: h.qty,
          diff: -h.qty,
          status: 'missing_in_dhan',
        });
      }
    }

    return { ok: true, accountKey: account.key, items };
  } catch (error) {
    return failed(error instanceof Error ? error.message : 'Failed to reconcile Dhan holdings.');
  }
}
