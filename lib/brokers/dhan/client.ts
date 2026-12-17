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

export type DhanProfile = z.infer<typeof dhanProfileSchema>;
export type DhanHolding = z.infer<typeof dhanHoldingSchema>;
export type DhanTrade = z.infer<typeof dhanTradeSchema> & { istDate: IsoDate | null };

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

async function dhanGet(account: DhanAccountConfig, pathname: string): Promise<unknown> {
  let retried401 = false;

  for (let attempt = 0; attempt <= MAX_RATE_RETRIES; attempt++) {
    const token = await getDhanAccessToken(account);
    const url = new URL(pathname, DHAN_API_BASE);
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'access-token': token,
        'client-id': account.clientId,
        Accept: 'application/json',
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (res.status === 401 && !retried401) {
      retried401 = true;
      await invalidateDhanToken(account.key);
      attempt--;
      continue;
    }

    if (res.status === 429 && attempt < MAX_RATE_RETRIES) {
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
      const msg =
        body && typeof body === 'object'
          ? String(
              (body as Record<string, unknown>).errorMessage ??
                (body as Record<string, unknown>).message ??
                res.statusText,
            )
          : res.statusText;
      if (!retried401 && res.status === 400 && /token|expired|unauthorized/i.test(msg)) {
        retried401 = true;
        await invalidateDhanToken(account.key);
        attempt--;
        continue;
      }
      throw new DhanApiError(`Dhan GET ${pathname} failed (${res.status}): ${msg}`);
    }

    return body;
  }

  throw new DhanApiError(`Dhan GET ${pathname} rate-limited after retries.`);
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
