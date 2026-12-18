# Hisaab: product and calculation reference

Short reference for rules the code depends on. Section numbers stay stable: code
and tests cite 5 and 6, `AGENTS.md` cites 15. See [README.md](README.md) for setup,
[AGENTS.md](AGENTS.md) for coding rules, [DESIGN.md](DESIGN.md) for the visual
system, and Git history for implementation detail.

## 5. Data contracts

- Amounts are positive integer paise; transaction type gives direction. Income and
  spending need an account and category; transfers need two different accounts and
  no category. One transfer side may be empty for a linked investment transaction.
- Budgets apply to spending categories: latest `start_month <= month` carries
  forward, zero switches it off. Archived accounts/categories keep transactions;
  account references are masked. One price row per asset and date; `auto` never
  overwrites `manual` or `import`. Settings are JSON by key.
- Asset kinds, actions and defaults: [lib/domain/assets.ts](lib/domain/assets.ts).
  An intraday trade is one row: buy `price`, `sell_price`, `amount` = sale −
  purchase, and fees. A mutual fund may set `nav_start_date` (NFO); the buy stays
  on its payment date.
- **Linked money:** buy/deposit/fee transfer account → Investments (amount +
  fees), sell/withdrawal the reverse (amount − fees), intraday moves profit in or
  loss out (break-even links nothing), dividend/interest becomes Income. The Money
  row stores `investment_txn_id`; deleting either row removes both, with Undo.

## 6. Calculations (`lib/domain`, pure and unit-tested)

- **Format:** `₹1,63,640`; short `₹21.71 Lakh` / `₹1.25 Cr`; signs `+` and `−`;
  dates `27 Sep 2026`. See [lib/domain/format.ts](lib/domain/format.ts).
- **Money:** balance = opening + income − spending − transfers out + transfers in;
  saved = income − spending; budget left = budget − spent. Net worth = non-archived
  balances (cards negative) + portfolio value; the Dashboard bridge splits change
  into market moves and money in/out.
- **Holdings:** replay by date then id. Buy adds units and cost (price + fees),
  sell removes cost at average cost, split scales units keeping cost, intraday
  realises `amount − fees`, deposit/withdrawal change invested, dividend/interest
  add income, fee adds cost. Zero units count as sold.
  **Vector:** buy 100 @ 50 fee 20, buy 50 @ 62 fee 10, sell 60 @ 70 fee 15 →
  90 units, cost 4,878.00, realised gain 933.00.
- **Value:** units × latest price on or before the date (else last buy price,
  flagged); manual = latest valuation + deposits − withdrawals; FD =
  principal × (1 + r/n)^(n×t), `simple` = principal × (1 + r × t).
  **Vector:** ₹1,00,000 at 7.10% quarterly for a year → ₹1,07,291.28.
- **Returns:** change = end value + money out − start value − money in; percent =
  gain ÷ (start value + money in); one day uses the last two prices. **XIRR:**
  negative buys/deposits/fees/losses, positive sales/withdrawals/dividends/
  profits/current value; Newton–Raphson then bisection, `null` without a sign
  change; under 365 days shows "abs.".
  **Vectors:** −10,000 2008-01-01, +2,750 2008-03-01, +4,250 2008-10-30,
  +3,250 2009-02-15, +2,750 2009-04-01 → ≈ 0.3733625 (±1e-6);
  −10,000 2023-01-01, +11,000 2024-01-01 → 0.10.
- **Performance:** range start and end included, spaced by calendar time; YTD
  follows the financial year. Up to eight owner-chosen benchmarks use Yahoo
  Finance closes in the index's own currency.

## 13. Decisions (settled)

| Topic | Decision |
|---|---|
| Language | TypeScript (Next.js) |
| Hosting | `127.0.0.1` only, tailnet-only proxy on the VM; local username + password auth (`scrypt`, DB-backed `HttpOnly` sessions, `npm run auth:reset-password` recovery CLI) |
| Family & profiles | Single SQLite DB scoped by `profile_id`; household admin + optional member logins (`owner`, `editor`, `viewer`), profile switcher, and read-only `/family` combined view + `/api/export/family` CSV |
| SQLite driver | Node's `node:sqlite` with Drizzle's driver |
| Styling | CSS Modules, no Tailwind |
| Charts | Custom SVG |
| Spending colour | Neutral text with −; red is for losses and overspending |
| Daily change | Last two prices for 1 day; calendar dates otherwise |
| Automatic prices | AMFI, NSE and BSE whole-market files, daily on open, optional backfill |
| Unpublished prices | Missing after three days counts as not published; owner can recheck |
| Cost method | Average cost for holdings |
| Short holdings | Under 365 days show "abs." |
| Investment payments | Optional linked Money transaction |
| FD interest | Quarterly by default, editable |
| PPF / EPF / NPS | Balances from statements |
| Reports year | Financial year (April–March) |
| Delete | Immediate, with Undo |

Get agreement before changing any of these.

## 14. Backlog

- Bank and card statement CSV import with column mapping and duplicate detection.
- Recurring transactions with reminders.
- Inflation-adjusted returns and official index levels.
- Rule-based insights ("Dining is 30% above your 3-month average").
- Split transactions, receipts, multiple currencies.
- Tax estimates with capital gains, added back later.
- Import transactions from email, replacing SMS.
- Upgrade Drizzle ORM and Kit from 1.0 RC to 1.0 GA when released.

## 15. Progress log

| Work | Date | Outcome |
|---|---|---|
| Phases 1–8 | 28 Sep–1 Oct 2026 | Money, budgets, investments, Dashboard, Reports, Settings, import, automatic prices. |
| Prices and charts | 1–6 Oct 2026 | Node SQLite, flow-adjusted periods, BSE fallback, daily backfill, NFO first-NAV dates, adaptive charts. |
| Tables and Dashboard | 7 Oct 2026 | Sortable tables; Dashboard leads with investments and Needs attention. |
| SMS imports | 7–11 Oct 2026 | Encrypted receiver, QR pairing, review, learned rules, transfers, parser v3, History. |
| Investments | 12–13 Oct 2026 | Intraday trades, Returns chart with benchmarks, net-worth chart, wider layout. |
| Unpublished prices | 22 Oct 2026 | Backfill waits for recent files, caches holidays, rechecks settled gaps, skips one bad date. |
| Move and UI polish | 27 Oct 2026 | Hosting moved off the local machine; audit polish on labels, focus and spacing. |
| Dashboard redesign | 28 Oct 2026 | Three jobs: wealth moved, needs action, month on track; charts moved off the Dashboard. |
| Tax tab | 28 Oct 2026 | New-regime estimate with FIFO gains, set-off, salary and TDS, rebate and cess. |
| Refract redesign | 29 Oct 2026 | Full redesign locked in `DESIGN.md`; every link, field and handler kept. |
| SMS protocol v2 | 30 Oct 2026 | Batch receiver and status check, coded errors, 401 on revoked token, 503 without key, re-pair dedup. |
| Modern Web Guidance UI upgrade | 1 Dec 2026 | `light-dark()` tokens, sticky top bar, 3-state theme and privacy toggles, refined Dashboard cards, native overlays, mobile fixes. |
| Docs consolidation | 11 Dec 2026 | `PLAN.md` moved to the root and trimmed; VM handoff folded into `README.md`; three stale docs removed. |
| Plan trim | 11 Dec 2026 | Cut the reference to the rules code depends on; sections 5, 6, 13 and 15 kept. |
| Docs rewrite | 11 Dec 2026 | `README.md` and `PLAN.md` rewritten to essentials; `CLAUDE.md` renamed to `AGENTS.md`. |
| Remove Tax and SMS | 11 Dec 2026 | Both slices removed; migration 15 drops 5 tables; `uqr` removed; about 9,300 lines gone. |
| Hardening and splits (M3) | 11 Dec 2026 | `proxy.ts` Host/Origin guards, backup throttling and retention, `secure_delete`, IST `today()`, feed/zip byte caps, ESLint `lib/db` boundary, and 3-file splits. |
| Privacy, a11y and speed (M4) | 11 Dec 2026 | Chart/AT privacy masking, reduced-motion & tablist arrow-key nav, incremental `returnSeries()` sweep (315ms → 15ms p95 @ 8yr), client bundle & `/dev/ui` prod 404 verified. |
| Auth & multi-profile family | 13 Dec 2026 | Migration 16 (`profile_id` + auth/session/profile tables), `/setup`, `/login`, `proxy.ts`, profile isolation, TopBar switcher, `#profiles` & `#family-members` settings, read-only `/family` combined view & `/api/export/family`, plus `auth:reset-password`. |
| Exact returns chart | 18 Dec 2026 | Performance chart plots every calendar day instead of sampled dates; tooltip shows exact rupees and why invested changed on that day. |

Owner checks still open: an end-to-end import with a real download and real-account
balance verification. The SQLite path was tested on Node 26.7, not Node 24.
