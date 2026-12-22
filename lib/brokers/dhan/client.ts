import 'server-only';
import { z } from 'zod';
import { addDays, isValidDate, type IsoDate } from '@/lib/domain/dates';
import { getDhanAccessToken, invalidateDhanToken } from './auth';
import type { DhanAccountConfig } from './config';

const DHAN_API_BASE = 'https://api.dhan.co';
const TIMEOUT_MS = 20_000;
const HISTORY_WINDOW_DAYS = 90;
const PAGE_DELAY_MS = 180;
const MAX_RATE_RETRIES = 3;

const IST_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export class DhanApiError extends Error {}

const dhanProfileSchema = z
  .object({
    dhanClientId: z.string().nullable().optional(),
    tokenValidity: z.string().nullable().optional(),
    activeSegment: z.string().nullable().optional(),
    ddpi: z.string().nullable().optional(),
    mtf: z.string().nullable().optional(),
    dataPlan: z.string().nullable().optional(),
    dataValidity: z.string().nullable().optional(),
  })
  .passthrough();

const dhanHoldingSchema = z
  .object({
    exchange: z.string().nullable().optional(),
    tradingSymbol: z.string(),
    securityId: z.string(),
    isin: z.string().nullable().optional(),
    totalQty: z.number(),
    dpQty: z.number().nullable().optional(),
    t1Qty: z.number().nullable().optional(),
    availableQty: z.number().nullable().optional(),
    avgCostPrice: z.number().nullable().optional(),
    lastTradedPrice: z.number().nullable().optional(),
  })
  .passthrough();

const dhanTradeSchema = z
  .object({
    dhanClientId: z.string().nullable().optional(),
    orderId: z.string(),
    exchangeOrderId: z.string().nullable().optional(),
    exchangeTradeId: z.string().nullable().optional(),
    transactionType: z.string(),
    exchangeSegment: z.string(),
    productType: z.string(),
    orderType: z.string().nullable().optional(),
    tradingSymbol: z.string().nullable().optional(),
    customSymbol: z.string().nullable().optional(),
    securityId: z.string(),
    isin: z.string().nullable().optional(),
    tradedQuantity: z.number(),
    tradedPrice: z.number(),
    createTime: z.string().nullable().optional(),
    updateTime: z.string().nullable().optional(),
    exchangeTime: z.string().nullable().optional(),
    drvExpiryDate: z.string().nullable().optional(),
    drvOptionType: z.string().nullable().optional(),
    drvStrikePrice: z.number().nullable().optional(),
    sebiTax: z.number().nullable().optional(),
    stt: z.number().nullable().optional(),
    brokerageCharges: z.number().nullable().optional(),
    serviceTax: z.number().nullable().optional(),
    exchangeTransactionCharges: z.number().nullable().optional(),
    stampDuty: z.number().nullable().optional(),
  })
  .passthrough();

const dhanGlobalHoldingSchema = z
  .object({
    dhanClientId: z.string().nullable().optional(),
    tradingSymbol: z.string(),
    displayName: z.string().nullable().optional(),
    securityId: z.string(),
    exchange: z.string().nullable().optional(),
    quantity: z.number(),
    avgCostPrice: z.number().nullable().optional(),
    costValue: z.number().nullable().optional(),
    currentValue: z.number().nullable().optional(),
    gainValue: z.number().nullable().optional(),
    ltp: z.number().nullable().optional(),
    prevClose: z.number().nullable().optional(),
    longTermFlag: z.string().nullable().optional(),
    lastUpdated: z.string().nullable().optional(),
  })
  .passthrough();

const dhanGlobalTradeSchema = z
  .object({
    dhanClientId: z.string().nullable().optional(),
    orderId: z.string(),
    exchangeOrderId: z.string().nullable().optional(),
    transactionType: z.string(),
    exchangeSegment: z.string(),
    productType: z.string(),
    orderType: z.string().nullable().optional(),
    tradingSymbol: z.string().nullable().optional(),
    securityId: z.string(),
    tradedQuantity: z.number(),
    tradedPrice: z.number(),
    tradeDate: z.string().nullable().optional(),
    createTime: z.string().nullable().optional(),
    exchangeTime: z.string().nullable().optional(),
    orderStatus: z.string().nullable().optional(),
    brokerage: z.number().nullable().optional(),
    otherCharges: z.number().nullable().optional(),
    tradeValue: z.number().nullable().optional(),
  })
  .passthrough();

const dhanGlobalFundLimitSchema = z
  .object({
    dhanClientId: z.string().nullable().optional(),
    availableCash: z.number().nullable().optional(),
    cashOnAccount: z.number().nullable().optional(),
    actualCash: z.number().nullable().optional(),
    settledCash: z.number().nullable().optional(),
    unsettledCash: z.number().nullable().optional(),
    marginUtilized: z.number().nullable().optional(),
  })
  .passthrough();

export type DhanProfile = z.infer<typeof dhanProfileSchema>;
export type DhanHolding = z.infer<typeof dhanHoldingSchema>;
export type DhanTrade = z.infer<typeof dhanTradeSchema> & {
  istDate: IsoDate | null;
  /** Set on normalised US (Global Stocks) trades. */
  fxRate?: string;
  usdPrice?: number;
  /** Raw USD fees (brokerage + other charges) before any INR conversion. */
  usdFees?: number;
  displayName?: string;
};
export type DhanGlobalHolding = z.infer<typeof dhanGlobalHoldingSchema>;
export type DhanGlobalTrade = z.infer<typeof dhanGlobalTradeSchema>;
export type DhanGlobalFundLimit = z.infer<typeof dhanGlobalFundLimitSchema>;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function normalizeDhanIstDate(raw: string | null | undefined): IsoDate | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed) && isValidDate(trimmed)) return trimmed;

  // Dhan timestamps are typically "YYYY-MM-DD HH:mm:ss" (already IST) or ISO strings.
  const spaceMatch = /^(\d{4}-\d{2}-\d{2})[ T]\d{2}:\d{2}:\d{2}$/.exec(trimmed);
  if (spaceMatch?.[1] && isValidDate(spaceMatch[1])) return spaceMatch[1];

  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  const ist = IST_DATE_FMT.format(parsed);
  return isValidDate(ist) ? ist : null;
}

export type DhanFundLimit = z.infer<typeof dhanFundLimitSchema>;
export type DhanIpStatus = z.infer<typeof dhanIpStatusSchema>;
export type DhanMarginResult = z.infer<typeof dhanMarginResultSchema>;

const dhanFundLimitSchema = z
  .object({
    dhanClientId: z.string().nullable().optional(),
    availabelBalance: z.number().optional(),
    availableBalance: z.number().optional(),
    sodLimit: z.number().optional(),
    collateralAmount: z.number().optional(),
    receiveableAmount: z.number().optional(),
    utilizedAmount: z.number().optional(),
    blockedPayoutAmount: z.number().optional(),
    withdrawableBalance: z.number().optional(),
  })
  .passthrough();

const dhanIpStatusSchema = z
  .object({
    dhanClientId: z.string().nullable().optional(),
    primaryIP: z.string().nullable().optional(),
    secondaryIP: z.string().nullable().optional(),
    modifyDatePrimary: z.string().nullable().optional(),
    modifyDateSecondary: z.string().nullable().optional(),
  })
  .passthrough();

const dhanMarginResultSchema = z
  .object({
    totalMargin: z.number().optional(),
    spanMargin: z.number().optional(),
    exposureMargin: z.number().optional(),
    availableBalance: z.number().optional(),
    variableMargin: z.number().optional(),
    insufficientBalance: z.number().optional(),
    brokerage: z.number().optional(),
    leverage: z.string().or(z.number()).nullable().optional(),
  })
  .passthrough();

function extractDhanError(body: unknown, fallback: string): string {
  if (!body || typeof body !== 'object') return fallback;
  const obj = body as Record<string, unknown>;
  const code = typeof obj.errorCode === 'string' && obj.errorCode.trim() ? `${obj.errorCode.trim()}: ` : '';
  const msg = obj.errorMessage ?? obj.omsErrorDescription ?? obj.message ?? obj.internalErrorMessage;
  return typeof msg === 'string' && msg.trim() ? `${code}${msg.trim()}` : fallback;
}

export async function dhanRequest(
  account: DhanAccountConfig,
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  pathname: string,
  payload?: unknown,
): Promise<unknown> {
  const isRead = method === 'GET';
  const maxAttempts = isRead ? MAX_RATE_RETRIES + 1 : 1;
  let retried401 = false;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const token = await getDhanAccessToken(account);
    const url = new URL(pathname, DHAN_API_BASE);
    const headers: Record<string, string> = {
      'access-token': token,
      'client-id': account.clientId,
      Accept: 'application/json',
    };
    const init: RequestInit = {
      method,
      headers,
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    };
    if (payload !== undefined && method !== 'GET' && method !== 'DELETE') {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(payload);
    }

    const res = await fetch(url, init);

    // Only retry 401/invalid-token once — Dhan rejected auth before executing any order.
    if (res.status === 401 && !retried401) {
      retried401 = true;
      await invalidateDhanToken(account.key);
      attempt--;
      continue;
    }

    if (isRead && res.status === 429 && attempt < maxAttempts - 1) {
      await sleep(500 * 2 ** attempt);
      continue;
    }

    let body: unknown = {};
    try {
      const text = await res.text();
      body = text ? JSON.parse(text) : {};
    } catch {
      body = {};
    }

    if (!res.ok) {
      const msg = extractDhanError(body, res.statusText);
      if (
        !retried401 &&
        res.status === 400 &&
        /invalid token|token expired|unauthorized/i.test(msg)
      ) {
        retried401 = true;
        await invalidateDhanToken(account.key);
        attempt--;
        continue;
      }
      throw new DhanApiError(`Dhan ${method} ${pathname} failed (${res.status}): ${msg}`);
    }

    return body;
  }

  throw new DhanApiError(`Dhan ${method} ${pathname} rate-limited after retries.`);
}

async function dhanGet(account: DhanAccountConfig, pathname: string): Promise<unknown> {
  return dhanRequest(account, 'GET', pathname);
}

export async function getDhanFundLimit(account: DhanAccountConfig): Promise<DhanFundLimit> {
  const raw = await dhanGet(account, '/v2/fundlimit');
  return dhanFundLimitSchema.parse(raw);
}

export async function getDhanIpStatus(account: DhanAccountConfig): Promise<DhanIpStatus | null> {
  try {
    const raw = await dhanGet(account, '/v2/ip/getIP');
    return dhanIpStatusSchema.parse(raw);
  } catch {
    return null;
  }
}

export async function calculateDhanMargin(
  account: DhanAccountConfig,
  payload: {
    exchangeSegment: string;
    transactionType: 'BUY' | 'SELL';
    quantity: number;
    productType: string;
    securityId: string;
    price: number;
    triggerPrice?: number;
  },
): Promise<DhanMarginResult> {
  const raw = await dhanRequest(account, 'POST', '/v2/margincalculator', {
    dhanClientId: account.clientId,
    exchangeSegment: payload.exchangeSegment,
    transactionType: payload.transactionType,
    quantity: payload.quantity,
    productType: payload.productType,
    securityId: payload.securityId,
    price: payload.price,
    ...(payload.triggerPrice !== undefined ? { triggerPrice: payload.triggerPrice } : {}),
  });
  return dhanMarginResultSchema.parse(raw);
}

export async function getDhanProfile(account: DhanAccountConfig): Promise<DhanProfile> {
  const raw = await dhanGet(account, '/v2/profile');
  return dhanProfileSchema.parse(raw);
}

export async function getDhanHoldings(account: DhanAccountConfig): Promise<DhanHolding[]> {
  const raw = await dhanGet(account, '/v2/holdings');
  if (!Array.isArray(raw)) return [];
  return z.array(dhanHoldingSchema).parse(raw);
}

export async function getDhanGlobalHoldings(
  account: DhanAccountConfig,
): Promise<DhanGlobalHolding[]> {
  const raw = await dhanGet(account, '/v2/globalstocks/holdings');
  if (!Array.isArray(raw)) return [];
  return z.array(dhanGlobalHoldingSchema).parse(raw);
}

export async function getDhanGlobalTrades(
  account: DhanAccountConfig,
): Promise<DhanGlobalTrade[]> {
  const raw = await dhanGet(account, '/v2/globalstocks/trades');
  if (!Array.isArray(raw)) return [];
  return z.array(dhanGlobalTradeSchema).parse(raw);
}

export async function getDhanGlobalFundLimit(
  account: DhanAccountConfig,
): Promise<DhanGlobalFundLimit> {
  const raw = await dhanGet(account, '/v2/globalstocks/fundlimit');
  return dhanGlobalFundLimitSchema.parse(raw);
}

function parseTrades(raw: unknown): DhanTrade[] {
  if (!Array.isArray(raw)) return [];
  return z
    .array(dhanTradeSchema)
    .parse(raw)
    .map((t) => ({
      ...t,
      istDate: normalizeDhanIstDate(t.exchangeTime ?? t.updateTime ?? t.createTime),
    }));
}

export async function getDhanTodayTrades(account: DhanAccountConfig): Promise<DhanTrade[]> {
  const raw = await dhanGet(account, '/v2/trades');
  return parseTrades(raw);
}

/**
 * Fetch settled trade history across `fromDate..toDate` (inclusive),
 * chunking by 90 days and paginating `page = 0, 1, 2...` until empty.
 */
export async function getDhanTradeHistory(
  account: DhanAccountConfig,
  fromDate: IsoDate,
  toDate: IsoDate,
): Promise<DhanTrade[]> {
  if (fromDate > toDate) return [];
  const all: DhanTrade[] = [];
  let winStart = fromDate;

  while (winStart <= toDate) {
    const maxEnd = addDays(winStart, HISTORY_WINDOW_DAYS - 1);
    const winEnd = maxEnd < toDate ? maxEnd : toDate;

    for (let page = 0; ; page++) {
      const raw = await dhanGet(account, `/v2/trades/${winStart}/${winEnd}/${page}`);
      const batch = parseTrades(raw);
      if (!batch.length) break;
      all.push(...batch);
      await sleep(PAGE_DELAY_MS);
    }

    winStart = addDays(winEnd, 1);
  }

  return all;
}
