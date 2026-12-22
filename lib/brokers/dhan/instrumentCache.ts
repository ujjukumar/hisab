import 'server-only';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  parseScripMasterCsv,
  parseUsScripMasterCsv,
  searchInstruments,
  type DhanInstrument,
  type DhanUsInstrument,
} from './instruments';
import type { DhanExchangeSegment } from './orderSchemas';

const SCRIP_MASTER_URL = 'https://images.dhan.co/api-data/api-scrip-master.csv';
const CACHE_FILE = path.join(process.cwd(), '.cache', 'dhan-scrip-master.csv');
const US_SCRIP_MASTER_URL =
  'https://api-global-stocks.dhan.co/api-data/us-stock-scrip-master.csv';
const US_CACHE_FILE = path.join(process.cwd(), '.cache', 'dhan-us-scrip-master.csv');
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_CSV_BYTES = 40 * 1024 * 1024;
const US_MAX_CSV_BYTES = 20 * 1024 * 1024;
const TIMEOUT_MS = 30_000;

let cachedItems: DhanInstrument[] | null = null;
let cachedMtimeMs = 0;
let cachedUsItems: Map<string, DhanUsInstrument> | null = null;
let cachedUsMtimeMs = 0;

async function ensureCsvFile(forceRefresh = false): Promise<string> {
  if (!forceRefresh) {
    try {
      const info = await stat(CACHE_FILE);
      if (Date.now() - info.mtimeMs < CACHE_TTL_MS && info.size > 1000) {
        if (cachedItems && cachedMtimeMs === info.mtimeMs) return '';
        return await readFile(CACHE_FILE, 'utf8');
      }
    } catch {
      // Cache miss — download below.
    }
  }

  const res = await fetch(SCRIP_MASTER_URL, {
    headers: { Accept: 'text/csv,*/*' },
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Could not download Dhan scrip master (${res.status}).`);
  }
  const lenHeader = Number(res.headers.get('content-length') ?? '0');
  if (Number.isFinite(lenHeader) && lenHeader > MAX_CSV_BYTES) {
    throw new Error('Dhan scrip master CSV exceeds size limit.');
  }

  const text = await res.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_CSV_BYTES) {
    throw new Error('Dhan scrip master CSV exceeds size limit.');
  }

  try {
    await mkdir(path.dirname(CACHE_FILE), { recursive: true });
    await writeFile(CACHE_FILE, text, 'utf8');
  } catch {
    // Non-fatal: still parsed in memory.
  }
  return text;
}

export async function getDhanInstruments(forceRefresh = false): Promise<DhanInstrument[]> {
  const csv = await ensureCsvFile(forceRefresh);
  if (!csv && cachedItems) return cachedItems;
  const parsed = parseScripMasterCsv(csv);
  cachedItems = parsed;
  try {
    const info = await stat(CACHE_FILE);
    cachedMtimeMs = info.mtimeMs;
  } catch {
    cachedMtimeMs = Date.now();
  }
  return parsed;
}

async function ensureUsCsvFile(forceRefresh = false): Promise<string> {
  if (!forceRefresh) {
    try {
      const info = await stat(US_CACHE_FILE);
      if (Date.now() - info.mtimeMs < CACHE_TTL_MS && info.size > 1000) {
        if (cachedUsItems && cachedUsMtimeMs === info.mtimeMs) return '';
        return await readFile(US_CACHE_FILE, 'utf8');
      }
    } catch {
      // Cache miss — download below.
    }
  }

  const res = await fetch(US_SCRIP_MASTER_URL, {
    headers: { Accept: 'text/csv,*/*' },
    cache: 'no-store',
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`Could not download Dhan US scrip master (${res.status}).`);
  }
  const lenHeader = Number(res.headers.get('content-length') ?? '0');
  if (Number.isFinite(lenHeader) && lenHeader > US_MAX_CSV_BYTES) {
    throw new Error('Dhan US scrip master CSV exceeds size limit.');
  }
  const text = await res.text();
  if (Buffer.byteLength(text, 'utf8') > US_MAX_CSV_BYTES) {
    throw new Error('Dhan US scrip master CSV exceeds size limit.');
  }
  try {
    await mkdir(path.dirname(US_CACHE_FILE), { recursive: true });
    await writeFile(US_CACHE_FILE, text, 'utf8');
  } catch {
    // Non-fatal: still parsed in memory.
  }
  return text;
}

export async function getDhanUsInstruments(
  forceRefresh = false,
): Promise<Map<string, DhanUsInstrument>> {
  const csv = await ensureUsCsvFile(forceRefresh);
  if (!csv && cachedUsItems) return cachedUsItems;
  const parsed = parseUsScripMasterCsv(csv);
  const map = new Map(parsed.map((item) => [item.securityId, item]));
  cachedUsItems = map;
  try {
    const info = await stat(US_CACHE_FILE);
    cachedUsMtimeMs = info.mtimeMs;
  } catch {
    cachedUsMtimeMs = Date.now();
  }
  return map;
}

export async function findDhanInstruments(
  query: string,
  exchangeSegment?: DhanExchangeSegment | '',
  options?: { limit?: number; forceRefresh?: boolean },
): Promise<DhanInstrument[]> {
  if (!query.trim()) return [];
  const items = await getDhanInstruments(options?.forceRefresh ?? false);
  return searchInstruments(items, query, exchangeSegment, options?.limit ?? 20);
}
