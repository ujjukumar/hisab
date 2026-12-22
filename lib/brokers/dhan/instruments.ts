import type { DhanExchangeSegment } from './orderSchemas';

export type DhanInstrument = {
  securityId: string;
  exchangeSegment: DhanExchangeSegment;
  tradingSymbol: string;
  customSymbol: string;
  instrumentName: string;
  lotSize: number;
  tickSize: number;
};

const EXCHANGE_SEGMENT_MAP: Record<string, DhanExchangeSegment | undefined> = {
  'NSE:E': 'NSE_EQ',
  'BSE:E': 'BSE_EQ',
  'NSE:D': 'NSE_FNO',
  'BSE:D': 'BSE_FNO',
  'NSE:C': 'NSE_CURRENCY',
  'BSE:C': 'BSE_CURRENCY',
  'MCX:M': 'MCX_COMM',
};

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

export function parseScripMasterCsv(csv: string): DhanInstrument[] {
  const lines = csv.split(/\r?\n/);
  if (lines.length < 2) return [];
  const header = splitCsvLine(lines[0] ?? '').map((h) => h.trim());
  const idx = (name: string) => header.indexOf(name);

  const iExch = idx('SEM_EXM_EXCH_ID');
  const iSeg = idx('SEM_SEGMENT');
  const iSecId = idx('SEM_SMST_SECURITY_ID');
  const iInst = idx('SEM_INSTRUMENT_NAME');
  const iSym = idx('SEM_TRADING_SYMBOL');
  const iCustom = idx('SEM_CUSTOM_SYMBOL');
  const iLot = idx('SEM_LOT_UNITS');
  const iTick = idx('SEM_TICK_SIZE');

  if (iExch < 0 || iSeg < 0 || iSecId < 0 || iSym < 0) return [];

  const items: DhanInstrument[] = [];
  for (let r = 1; r < lines.length; r++) {
    const line = lines[r];
    if (!line) continue;
    const cols = splitCsvLine(line);
    const exch = (cols[iExch] ?? '').trim().toUpperCase();
    const seg = (cols[iSeg] ?? '').trim().toUpperCase();
    const exchangeSegment = EXCHANGE_SEGMENT_MAP[`${exch}:${seg}`];
    if (!exchangeSegment) continue;

    const securityId = (cols[iSecId] ?? '').trim();
    const tradingSymbol = (cols[iSym] ?? '').trim();
    if (!securityId || !tradingSymbol) continue;

    const customSymbol = (iCustom >= 0 ? cols[iCustom] ?? '' : '').trim() || tradingSymbol;
    const instrumentName = (iInst >= 0 ? cols[iInst] ?? '' : '').trim();
    const lotRaw = iLot >= 0 ? Number(cols[iLot]) : 1;
    const tickRaw = iTick >= 0 ? Number(cols[iTick]) : 0.05;

    items.push({
      securityId,
      exchangeSegment,
      tradingSymbol,
      customSymbol,
      instrumentName,
      lotSize: Number.isFinite(lotRaw) && lotRaw > 0 ? Math.round(lotRaw) : 1,
      tickSize: Number.isFinite(tickRaw) && tickRaw > 0 ? tickRaw : 0.05,
    });
  }
  return items;
}

export type DhanUsInstrument = {
  securityId: string;
  symbol: string;
  name: string;
  exchange: string;
};

/** Dhan's US (Global Stocks) scrip master: SCRIP_CODE → ticker symbol and display name. */
export function parseUsScripMasterCsv(csv: string): DhanUsInstrument[] {
  const lines = csv.split(/\r?\n/);
  if (lines.length < 2) return [];
  const header = splitCsvLine(lines[0] ?? '').map((h) => h.trim());
  const idx = (name: string) => header.indexOf(name);

  const iSecId = idx('SCRIP_CODE');
  const iSymbol = idx('SYMBOL');
  const iTrading = idx('TRADING_SYMBOL');
  const iExchSymbol = idx('EXCH_SYMBOL');
  const iCustom = idx('CUSTOM_SYMBOL');
  const iName = idx('SYMBOL_NAME');
  const iExchange = idx('CUSTOM_EXCH');
  if (iSecId < 0) return [];

  const items: DhanUsInstrument[] = [];
  for (let r = 1; r < lines.length; r++) {
    const line = lines[r];
    if (!line) continue;
    const cols = splitCsvLine(line);
    const securityId = (cols[iSecId] ?? '').trim();
    const symbol = (
      (iSymbol >= 0 ? cols[iSymbol] ?? '' : '') ||
      (iTrading >= 0 ? cols[iTrading] ?? '' : '') ||
      (iExchSymbol >= 0 ? cols[iExchSymbol] ?? '' : '')
    )
      .trim()
      .toUpperCase();
    if (!securityId || !symbol) continue;
    const name =
      (iCustom >= 0 ? cols[iCustom] ?? '' : '').trim() ||
      (iName >= 0 ? cols[iName] ?? '' : '').trim() ||
      symbol;
    const exchange = (iExchange >= 0 ? cols[iExchange] ?? '' : '').trim();
    items.push({ securityId, symbol, name, exchange });
  }
  return items;
}

export function searchInstruments(
  items: readonly DhanInstrument[],
  query: string,
  exchangeSegment?: DhanExchangeSegment | '',
  limit = 20,
): DhanInstrument[] {
  const q = query.trim().toUpperCase();
  if (!q) return [];
  const exact: DhanInstrument[] = [];
  const prefix: DhanInstrument[] = [];
  const contains: DhanInstrument[] = [];

  for (const item of items) {
    if (exchangeSegment && item.exchangeSegment !== exchangeSegment) continue;
    const sym = item.tradingSymbol.toUpperCase();
    const custom = item.customSymbol.toUpperCase();
    const sec = item.securityId;

    if (sym === q || sec === q) {
      exact.push(item);
    } else if (sym.startsWith(q) || custom.startsWith(q)) {
      if (prefix.length < limit) prefix.push(item);
    } else if (sym.includes(q) || custom.includes(q)) {
      if (contains.length < limit) contains.push(item);
    }
    if (exact.length >= limit) break;
  }

  return [...exact, ...prefix, ...contains].slice(0, limit);
}
