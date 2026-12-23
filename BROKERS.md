# Brokers & Live Market Feeds

Quick reference for interacting with **Dhan** (trade sync, holdings, fund limits, ledger, and order placement) and **Upstox** (live & historical stock/ETF prices) in Hisaab.

> Never commit `.env*`, `.cache/`, or `data/`. On `myvm`, Node 24 is at `/home/ujju/.local/opt/node24/bin/node` and the app lives in `/home/ujju/hisaab`.

---

## 1. Dhan Integration

### Configuration & Auth Caching
- Credentials live in `.env.local` under `DHAN_ACCOUNTS_JSON` (see [.env.example](.env.example)):
  `[{"key":"personal","profileId":1,"label":"My Dhan","clientId":"...","pin":"...","totpSecret":"BASE32..."}]`
- `lib/brokers/dhan/auth.ts` (`getDhanAccessToken`) generates JWT access tokens via:
  `POST https://auth.dhan.co/app/generateAccessToken?dhanClientId=...&pin=...&totp=...`
  using `lib/brokers/dhan/totp.ts` (retrying `[0, +30s, -30s]` for clock skew).
- Tokens are cached in `.cache/dhan-tokens.json` (`0600` on Linux) and reused until 30 minutes before JWT expiry (`~24h` TTL). **Avoid calling `generateAccessToken` manually** when a valid cached token exists — Dhan enforces a **2-minute cooldown** between token generation calls.

### Sync & Holdings in Hisaab (`/investments/import`)
Handled by `lib/actions/dhanSync.ts`, `lib/brokers/dhan/client.ts`, `lib/brokers/dhan/mapper.ts`, `lib/brokers/dhan/usTrades.ts`, and `lib/brokers/dhan/assetResolver.ts`:
- **Sync EOD**: pulls settled trades (`GET /v2/trades/{fromDate}/{toDate}/{page}`, 90-day chunks) including statutory charges (`brokerageCharges`, `stt`, `sebiTax`, `serviceTax`, `exchangeTransactionCharges`, `stampDuty`) and marks rows `settled`.
- **Live trades**: pulls today's fills (`GET /v2/trades`) as `provisional` (`₹0` fees) until replaced by settled EOD sync.
- **US stocks & ETFs**: pulls Dhan Global Stocks trades (`GET /v2/globalstocks/trades`), maps each security ID to its ticker and name from `https://api-global-stocks.dhan.co/api-data/us-stock-scrip-master.csv` (cached in `.cache/dhan-us-scrip-master.csv`, 24h TTL). The linked account (`Dhan USA account`) is kept in dollars, so US trades store their native USD price/amount/fees and convert them to the INR cost basis at the account's running weighted-average transfer cost (the effective rate of money sent in, GST/fees included; Yahoo's trade-date `INR=X` rate is only the fallback when no pool exists). Existing USD assets match by ticker; new ones are created with `currency = 'USD'` and the ticker in `symbol`. Daily USD/INR rates are stored in `fx_rates` and used to value USD account balances in ₹.
- **Custom date range**: previews matched/new/skipped rows before importing.
- **Check holdings**: compares Dhan CNC/MTF quantities (`GET /v2/holdings`) and US holdings (`GET /v2/globalstocks/holdings`) with Hisaab holdings.
- **Money account linking**: Indian trades default to the profile's unarchived `Dhan Wallet` Money account; US trades default to `Dhan USA account`. Both are adjustable in the UI selectors.

### Order Placement (`/investments/orders`)
Handled by `lib/actions/dhanOrders.ts`, `lib/brokers/dhan/orders.ts`, `lib/brokers/dhan/orderSchemas.ts`, and `lib/brokers/dhan/instrumentCache.ts`:
- **Access & safety**: strictly **owner/admin** only, mandatory confirmation dialog before place/cancel, no automatic retries on mutating `POST`/`PUT`/`DELETE` calls (only a single 401/expired-token refresh before execution), and every attempt is logged to `broker_orders`.
- **Order types**:
  - **Regular & Sliced** (`/v2/orders`, `/v2/orders/slicing`): `LIMIT`, `MARKET`, `STOP_LOSS`, `STOP_LOSS_MARKET`; `CNC`, `INTRADAY`, `MARGIN`, `MTF`, `CO`, `BO`; `DAY`/`IOC`; disclosed qty; AMO (`PRE_OPEN`/`OPEN`/`OPEN_30`/`OPEN_60`).
  - **Forever / GTT** (`/v2/forever/orders`): `SINGLE` and `OCO` (Target + SL legs); `CNC`/`MTF`/`MARGIN`; `LIMIT`/`MARKET`; modify/cancel supported.
  - **Super** (`/v2/super/orders`): entry + target + stop-loss + `trailingJump`, with per-leg modify/cancel (`ENTRY_LEG`, `TARGET_LEG`, `STOP_LOSS_LEG`).
- **Pre-trade tools**: live fund limit (`/v2/fundlimit`), static IP check (`/v2/ip/getIP`), margin estimate (`/v2/margincalculator`), and symbol lookup via `https://images.dhan.co/api-data/api-scrip-master.csv` cached in `.cache/dhan-scrip-master.csv` (24h TTL).
- **Prerequisites**: DhanHQ v2 requires a whitelisted static IP for all order APIs (7-day lock period) and DDPI/EDIS for CNC delivery sells.

### Getting the Latest Info Directly from Dhan API
Reuse the cached `accessToken` in `.cache/dhan-tokens.json` (`cache[key].accessToken`) and matching `clientId` from `.env.local` (`DHAN_ACCOUNTS_JSON`) with headers:
- `access-token: <accessToken>`
- `client-id: <clientId>`
- `Accept: application/json`

Useful read-only `GET` endpoints on `https://api.dhan.co`:
| Endpoint | Purpose |
|---|---|
| `/v2/profile` | Token validity and enabled segments |
| `/v2/holdings` | Current demat CNC/MTF holdings |
| `/v2/trades` | Today's live fills |
| `/v2/trades/{fromDate}/{toDate}/{page}` | Settled trades (`YYYY-MM-DD`, 0-indexed page) |
| `/v2/fundlimit` | Wallet cash balance (`sodLimit`, `availabelBalance`, `withdrawableBalance`, `utilizedAmount`) |
| `/v2/ledger?from-date=YYYY-MM-DD&to-date=YYYY-MM-DD` | Cash payins/payouts, DP/DDPI fees, trade settlements |
| `/v2/globalstocks/holdings` | US stock/ETF holdings (ticker, qty, USD LTP/avg cost) |
| `/v2/globalstocks/trades` | US executed trades (USD prices/charges, `tradeDate` in US date) |
| `/v2/globalstocks/fundlimit` | US cash balance (USD) |

Example (run in repo root without printing secrets):
```bash
node --input-type=module -e '
import fs from "node:fs";
const env = fs.readFileSync(".env.local", "utf8");
const json = env.match(/^DHAN_ACCOUNTS_JSON=(.+)$/m)[1].replace(/^'\''|'\''$/g, "");
const acc = JSON.parse(json).find(a => a.key === "personal");
const tok = JSON.parse(fs.readFileSync(".cache/dhan-tokens.json", "utf8"))[acc.key].accessToken;
const res = await fetch("https://api.dhan.co/v2/fundlimit", {
  headers: { "access-token": tok, "client-id": acc.clientId, Accept: "application/json" }
});
console.log(await res.json());
'
```
*(If a token is expired or missing from `.cache/dhan-tokens.json`, click **Check holdings** in `/investments/import` once to refresh `.cache/dhan-tokens.json` safely.)*

---

## 2. Upstox Live & Historical Price Integration

### Configuration & Scope
- Configured via `UPSTOX_ANALYTICS_TOKEN` in `.env.local` (read-only Analytics token; status shown under **Settings → Broker & market feeds**).
- **Stocks & ETFs** (`type` = `stock` or `etf`, `valuation = 'units'`): use **Upstox V3** when `UPSTOX_ANALYTICS_TOKEN` is set (skipping NSE/BSE bhavcopy downloads), supporting both ISINs (`IN...`) and non-ISIN trading symbols (`lib/domain/priceFeeds.ts`, `lib/actions/priceDownloads.ts`). Falls back to NSE/BSE bhavcopy only when Upstox is unconfigured.
- **Mutual funds** (`type` = `mutual_fund`): always continue using **AMFI NAV files** (`NAVAll.txt` / AMFI history), since Upstox does not provide mutual fund NAVs.

### How `lib/feeds/upstox.ts` Works
- **Instrument resolution (`resolveInstrumentKeys`)**:
  - ISINs resolve to `NSE_EQ|<ISIN>`; unmatched ISINs in `fetchUpstoxLtp` automatically retry on `BSE_EQ|<ISIN>`.
  - Trading symbols (without ISINs) resolve from `.cache/upstox-instruments-YYYY-MM-DD.json`, built once per IST day by pruning `NSE.json.gz` (`NSE_EQ`, `NSE_FO`, `NSE_INDEX`) and `BSE.json.gz` (`BSE_EQ`, `BSE_FO`, `BSE_INDEX`).
- **Latest prices (`fetchUpstoxLtp`)**:
  - `GET https://api.upstox.com/v3/market-quote/ltp?instrument_key=...` (`Authorization: Bearer <token>`, batched up to `500` keys).
- **Historical daily closes (`fetchUpstoxDailyHistory` / `backfillUpstoxHistory`)**:
  - `GET https://api.upstox.com/v3/historical-candle/{encodedInstrumentKey}/days/1/{toDate}/{fromDate}` (chunked in `365`-day windows, timestamps converted to IST `YYYY-MM-DD`).
  - Backfill fetches from each stock/ETF's first buy date (`MIN(buy.date)`) up to yesterday and never overwrites existing prices.

### Triggers in the UI (`lib/actions/prices.ts`, `components/Prices/Prices.tsx`)
- **Update prices now** (`refreshPrices`): updates held mutual funds via AMFI and held stocks/ETFs via Upstox LTP (or bhavcopy if Upstox is off). Also runs once per day automatically on open when *Automatic prices* is enabled.
- **Update prices now** (Settings): fetches latest stock/ETF quotes via Upstox (or NSE/BSE bhavcopy if unconfigured) and mutual fund NAVs via AMFI.
- **Backfill Upstox history** (`backfillUpstoxPrices` in Settings, also runs inside **Fetch past prices**): fills missing daily closes from first purchase date via Upstox V3 historical candles.

### US Stocks & ETFs (Yahoo Finance)
- Assets with `currency = 'USD'` (`type` = `stock` or `etf`) use their ticker in `symbol` (`lib/domain/priceFeeds.ts`, feed `'us'`).
- Latest prices and history come from Yahoo Finance's chart endpoint (`lib/feeds.ts`: `usDailyCloses`), one request per held ticker plus one for `INR=X` (USD/INR). Only tickers still held are requested.
- Stored `prices.price` is always INR: `USD close × USD/INR close` for that date (2 decimals), with the rate in `prices.fx_rate` so the UI can show the dollar price too.
- History backfill (`backfillUsHistory`) runs at the start of **Fetch past prices** from each ticker's first buy date to yesterday and skips existing dates.
