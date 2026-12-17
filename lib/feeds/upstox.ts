import 'server-only';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { Decimal } from 'decimal.js';
import { z } from 'zod';
import { addDays, isValidDate, today, type IsoDate } from '@/lib/domain/dates';

const gunzipAsync = promisify(gunzip);

const UPSTOX_BASE = 'https://api.upstox.com';
const UPSTOX_NSE_INSTRUMENTS =
  'https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz';
const UPSTOX_BSE_INSTRUMENTS =
  'https://assets.upstox.com/market-quote/instruments/exchange/BSE.json.gz';

const TIMEOUT_MS = 20_000;
const INSTRUMENT_TIMEOUT_MS = 45_000;
const LTP_BATCH_SIZE = 500;
const HISTORY_CHUNK_DAYS = 365;
const CACHE_DIR = path.join(process.cwd(), '.cache');

const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}[0-9]$/;
const IST_DATE_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export class UpstoxError extends Error {}
export class UpstoxAuthError extends UpstoxError {}

export type UpstoxLtpQuote = {
  lookupKey: string;
  instrumentToken: string;
  lastPrice: string;
  prevClose: string | null;
  exchange: 'NSE' | 'BSE';
};

export type UpstoxDailyClose = {
  date: IsoDate;
  close: string;
};

type PrunedInstrumentMap = Record<string, string>;

const ltpEntrySchema = z.object({
  last_price: z.number().nullable().optional(),
  cp: z.number().nullable().optional(),
  instrument_token: z.string(),
});

const ltpResponseSchema = z.object({
  status: z.string().optional(),
  data: z.record(z.string(), ltpEntrySchema).optional(),
});

const historyResponseSchema = z.object({
  status: z.string().optional(),
  data: z
    .object({
      candles: z.array(z.array(z.unknown())).optional(),
    })
    .optional(),
});

const rawInstrumentSchema = z.object({
  segment: z.string().optional(),
  trading_symbol: z.string().optional(),
  instrument_key: z.string().optional(),
  expiry: z.number().optional(),
});

function getToken(): string | null {
  const token = process.env.UPSTOX_ANALYTICS_TOKEN?.trim();
  return token ? token : null;
}

export function isUpstoxConfigured(): boolean {
  return getToken() !== null;
}

export function isIsin(value: string): boolean {
  return ISIN_RE.test(value.trim().toUpperCase());
}

function formatPositivePrice(value: number | null | undefined): string | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return null;
  return new Decimal(String(value)).toDecimalPlaces(6).toFixed();
}

function toIstDate(ts: string): IsoDate | null {
  const parsed = new Date(ts);
  if (Number.isNaN(parsed.getTime())) return null;
  const formatted = IST_DATE_FMT.format(parsed);
  return isValidDate(formatted) ? formatted : null;
}

async function upstoxGet(pathname: string, params?: Record<string, string>): Promise<unknown> {
  const token = getToken();
  if (!token) throw new UpstoxAuthError('UPSTOX_ANALYTICS_TOKEN is not configured.');

  const url = new URL(pathname, UPSTOX_BASE);
  if (params) {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  }

  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });

  if (res.status === 401) {
    throw new UpstoxAuthError('Upstox token rejected (401): regenerate Analytics token.');
  }
  if (res.status === 429) {
    throw new UpstoxError('Upstox rate limit reached (429). Try again shortly.');
  }
  if (!res.ok) {
    throw new UpstoxError(`Upstox request failed (${res.status}) for ${pathname}.`);
  }
  return res.json();
}

let memoryInstrumentCache: { date: IsoDate; map: PrunedInstrumentMap } | null = null;
let inflightInstrumentLoad: Promise<PrunedInstrumentMap> | null = null;

async function downloadPrunedExchange(
  url: string,
  preferredSegments: ReadonlySet<string>,
  nowMs: number,
): Promise<PrunedInstrumentMap> {
  const res = await fetch(url, {
    method: 'GET',
    cache: 'no-store',
    signal: AbortSignal.timeout(INSTRUMENT_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new UpstoxError(`Failed to download Upstox instruments (${res.status}).`);
  }
  const gzBuf = Buffer.from(await res.arrayBuffer());
  const rawJson = (await gunzipAsync(gzBuf)).toString('utf8');
  const parsed = JSON.parse(rawJson) as unknown;
  if (!Array.isArray(parsed)) return {};

  const out: PrunedInstrumentMap = {};
  for (const item of parsed) {
    const row = rawInstrumentSchema.safeParse(item);
    if (!row.success) continue;
    const { segment, trading_symbol, instrument_key, expiry } = row.data;
    if (!segment || !trading_symbol || !instrument_key) continue;
    if (!preferredSegments.has(segment)) continue;
    if (typeof expiry === 'number' && expiry > 0 && expiry < nowMs) continue;
    const sym = trading_symbol.trim().toUpperCase();
    if (!(sym in out)) out[sym] = instrument_key;
  }
  return out;
}

async function loadSymbolMap(): Promise<PrunedInstrumentMap> {
  const day = today();
  if (memoryInstrumentCache?.date === day) return memoryInstrumentCache.map;
  if (inflightInstrumentLoad) return inflightInstrumentLoad;

  inflightInstrumentLoad = (async () => {
    const cacheFile = path.join(CACHE_DIR, `upstox-instruments-${day}.json`);
    try {
      const cached = await readFile(cacheFile, 'utf8');
      const map = JSON.parse(cached) as PrunedInstrumentMap;
      memoryInstrumentCache = { date: day, map };
      return map;
    } catch {
      // Cache miss — build from NSE.json.gz + BSE.json.gz
    }

    const nowMs = Date.now();
    const nseSegments = new Set(['NSE_EQ', 'NSE_FO', 'NSE_INDEX']);
    const bseSegments = new Set(['BSE_EQ', 'BSE_FO', 'BSE_INDEX']);

    const [nseMap, bseMap] = await Promise.all([
      downloadPrunedExchange(UPSTOX_NSE_INSTRUMENTS, nseSegments, nowMs),
      downloadPrunedExchange(UPSTOX_BSE_INSTRUMENTS, bseSegments, nowMs).catch(() => ({})),
    ]);

    const merged: PrunedInstrumentMap = { ...bseMap, ...nseMap };
    await mkdir(CACHE_DIR, { recursive: true });
    await writeFile(cacheFile, JSON.stringify(merged), 'utf8');
    memoryInstrumentCache = { date: day, map: merged };
    return merged;
  })().finally(() => {
    inflightInstrumentLoad = null;
  });

  return inflightInstrumentLoad;
}

export async function resolveInstrumentKeys(
  identifiers: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const nonIsins: string[] = [];

  for (const raw of identifiers) {
    const id = raw.trim().toUpperCase();
    if (!id) continue;
    if (id.includes('|')) {
      out.set(id, id);
    } else if (isIsin(id)) {
      out.set(id, `NSE_EQ|${id}`);
    } else {
      nonIsins.push(id);
    }
  }

  if (nonIsins.length) {
    const map = await loadSymbolMap();
    for (const sym of nonIsins) {
      const key = map[sym];
      if (key) out.set(sym, key);
    }
  }
  return out;
}

async function fetchLtpBatch(keys: readonly string[]): Promise<Map<string, UpstoxLtpQuote>> {
  const out = new Map<string, UpstoxLtpQuote>();
  for (let i = 0; i < keys.length; i += LTP_BATCH_SIZE) {
    const batch = keys.slice(i, i + LTP_BATCH_SIZE);
    if (!batch.length) continue;
    const raw = await upstoxGet('/v3/market-quote/ltp', {
      instrument_key: batch.join(','),
    });
    const parsed = ltpResponseSchema.safeParse(raw);
    if (!parsed.success || !parsed.data.data) continue;

    for (const entry of Object.values(parsed.data.data)) {
      const lastPrice = formatPositivePrice(entry.last_price);
      if (!lastPrice) continue;
      const exchange: 'NSE' | 'BSE' = entry.instrument_token.startsWith('BSE') ? 'BSE' : 'NSE';
      out.set(entry.instrument_token, {
        lookupKey: entry.instrument_token,
        instrumentToken: entry.instrument_token,
        lastPrice,
        prevClose: formatPositivePrice(entry.cp),
        exchange,
      });
    }
  }
  return out;
}

/**
 * Fetch latest prices via Upstox `/v3/market-quote/ltp` for ISINs or trading symbols.
 * ISINs query `NSE_EQ|<ISIN>` first and retry unmatched ones on `BSE_EQ|<ISIN>`.
 * Returns a map keyed by normalized uppercase input identifier.
 */
export async function fetchUpstoxLtp(
  identifiers: readonly string[],
): Promise<Map<string, UpstoxLtpQuote>> {
  if (!isUpstoxConfigured() || !identifiers.length) return new Map();

  const resolved = await resolveInstrumentKeys(identifiers);
  const keys = [...new Set(resolved.values())];
  if (!keys.length) return new Map();

  const byToken = await fetchLtpBatch(keys);
  const out = new Map<string, UpstoxLtpQuote>();
  const bseRetry: { id: string; bseKey: string }[] = [];

  for (const [id, key] of resolved) {
    const quote = byToken.get(key);
    if (quote) {
      out.set(id, { ...quote, lookupKey: id });
    } else if (isIsin(id) && key.startsWith('NSE_EQ|')) {
      bseRetry.push({ id, bseKey: `BSE_EQ|${id}` });
    }
  }

  if (bseRetry.length) {
    const bseByToken = await fetchLtpBatch(bseRetry.map((r) => r.bseKey));
    for (const { id, bseKey } of bseRetry) {
      const quote = bseByToken.get(bseKey);
      if (quote) out.set(id, { ...quote, lookupKey: id });
    }
  }

  return out;
}

/**
 * Fetch daily historical closes from Upstox V3 for `fromDate..toDate` (inclusive),
 * chunking by 365 days and normalizing timestamps to IST `YYYY-MM-DD`.
 */
export async function fetchUpstoxDailyHistory(
  instrumentKey: string,
  fromDate: IsoDate,
  toDate: IsoDate,
): Promise<UpstoxDailyClose[]> {
  if (!isUpstoxConfigured() || fromDate > toDate) return [];

  const byDate = new Map<IsoDate, string>();
  let chunkStart = fromDate;

  while (chunkStart <= toDate) {
    const maxEnd = addDays(chunkStart, HISTORY_CHUNK_DAYS - 1);
    const chunkEnd = maxEnd < toDate ? maxEnd : toDate;
    const encoded = encodeURIComponent(instrumentKey);
    const raw = await upstoxGet(
      `/v3/historical-candle/${encoded}/days/1/${chunkEnd}/${chunkStart}`,
    );
    const parsed = historyResponseSchema.safeParse(raw);
    const candles = parsed.success ? (parsed.data.data?.candles ?? []) : [];

    for (const candle of candles) {
      const ts = candle[0];
      const closeVal = candle[4];
      if (typeof ts !== 'string' || typeof closeVal !== 'number') continue;
      const d = toIstDate(ts);
      const close = formatPositivePrice(closeVal);
      if (d && close && d >= fromDate && d <= toDate) {
        byDate.set(d, close);
      }
    }

    chunkStart = addDays(chunkEnd, 1);
  }

  return [...byDate.entries()]
    .map(([date, close]) => ({ date, close }))
    .sort((a, b) => a.date.localeCompare(b.date));
}
