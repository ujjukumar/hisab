# Hisaab

A private record of money and investments for one person on one machine. One
SQLite file, no account, no login, no server elsewhere. It binds to `127.0.0.1`.
Amounts are rupees with Indian grouping and Lakh/Crore in headline figures.

## Install and run

Requires Node.js 26+. Drizzle ORM and Kit are pinned to matching 1.0 RCs for
Node's built-in SQLite driver.

```bash
npm install
npx next telemetry disable
Copy-Item .env.example .env        # set DATABASE_PATH=./data/finance.db
npm run seed                       # optional invented sample data
npm run dev                        # http://127.0.0.1:3000
```

`NEXT_TELEMETRY_DISABLED=1` is also in `.env`. The data folder and schema are
created on first connect. New migrations are backed up and applied at startup;
if a pull adds one while `npm run dev` is running, restart it. For everyday use,
build once and serve with `npm run build` then `npm start`.

Requests are only served for `localhost`, `127.0.0.1`, `[::1]` and Tailscale
names ending in `.ts.net`. To use another name, list the exact hostnames in
`HISAAB_ALLOWED_HOSTS`, separated by commas. Any other Host header gets a 403.

## Backup and export

Settings → Back up now saves to `data/backups/` and downloads the file;
`npm run backup` does the same without the download. Both use `VACUUM INTO`, so
they are safe while the app is open. Keep a copy off this computer.

Settings → Restore from backup validates the file, saves current data as
`…-pre-restore.db`, then replaces everything. If the app won't start, stop it,
delete `data/finance.db-wal` and `data/finance.db-shm`, copy a backup over
`data/finance.db` and restart. Backups are also made before migrations, restores,
imports and resets; old ones are pruned per kind (keeping the newest 15 manual
backups, 10 pre-migrate, pre-restore and pre-import copies, and 5 pre-reset
copies). Dates and "today" always use India time (`Asia/Kolkata`, UTC+05:30)
regardless of server timezone.

Settings → Remove sample data and start fresh clears all rows after typing
`DELETE`. `npm run reset -- --yes` does the same from a terminal, without a
backup. Settings → Export everything downloads one CSV per table, amounts in
paise (divide by 100 for rupees).

## Prices and benchmarks

Once a day on open, Hisaab fetches AMFI NAVs and NSE/BSE closing prices for funds,
stocks and ETFs whose Symbol or code is their ISIN. US stocks and ETFs (Currency:
US dollars) are priced by ticker from Yahoo Finance and stored in rupees at that
day's USD/INR rate, with the rate kept so the dollar price shows beside it. Prices
you enter or import are never replaced. Investments → Overview → Returns can compare
with a market index from Settings → Benchmarks, using Yahoo Finance daily closes in
the index's own currency. Settings → Prices can turn downloads off; Fetch past
prices backfills missing weekdays with a resumable, checkpointed run.

## Privacy

- Binds to `127.0.0.1`, never `0.0.0.0`; telemetry off; fonts served locally.
- The only runtime requests are the AMFI, NSE and BSE files, Yahoo Finance
  closes for a chosen benchmark, held US tickers and the USD/INR rate, and
  configured broker/feed calls (Dhan API + scrip master CSVs, Upstox prices; see
  [BROKERS.md](BROKERS.md)).
- `data/`, `*.db*`, `*.db-wal`, `*.db-shm` and `.env*` are never committed.
- Every name and number in `scripts/seed.ts` is invented. No real financial data
  belongs anywhere in this repository.

## Deployment on the VM

`master` deploys to the VM `myvm`; the Raspberry Pi is not used. Connect with
`ssh ujju@myvm -i "C:\Users\ujju\.ssh\myvm_ssh_key.pem"`. The app lives in
`/home/ujju/hisaab`, with `.env` and `data/` outside version control. It runs as
`hisaab.service` on `127.0.0.1:8787` (Node 26 from
`/home/ujju/.local/opt/node26/bin`), proxied tailnet-only by Tailscale Serve at
`https://myvm.tail276cc3.ts.net`. Don't change Tailscale Serve or `tailscaled`.

To deploy, run `scripts/pull-and-deploy-on-linux.bash` on the VM: it pulls,
`npm ci`, builds with `DATABASE_PATH=$HOME/hisaab/data/finance.db` (backing up and
migrating), then restarts `hisaab`. Check the URL afterwards and keep
`.next/cache` between builds. For a UI check use
`npx next dev -H 127.0.0.1 -p 3123` with `DATABASE_PATH` on a temporary copy of the
seed; it writes to
`.next/dev` and leaves the live build alone. Never copy local `data/`, `*.db*` or
`.env*` to the VM, and never inspect the owner's data. Don't run
`npm audit fix --force` without approval.

## Commands

| Command | Does |
|---|---|
| `npm run dev` | Dev server on 127.0.0.1:3000 |
| `npm run build` / `npm start` | Production build, then serve |
| `npm run db:generate` / `npm run db:migrate` | Generate / apply a migration |
| `npm run seed` | Load invented sample data into an empty database |
| `npm run reset -- --yes` | Wipe all data, recreate default categories |
| `npm run backup` | Timestamped backup |
| `npm test` / `npm run test:watch` | Unit tests |
| `npm run lint` / `npm run typecheck` | ESLint / TypeScript |

`/dev/ui` shows shared components in light and dark; it is not served in
production.

## Documentation

- [README.md](README.md): setup, daily use, backups, imports, prices and commands.
- [AGENTS.md](AGENTS.md): coding, privacy and design rules.
- [DESIGN.md](DESIGN.md): the locked visual system.
- [BROKERS.md](BROKERS.md): Dhan sync, order placement and API queries, plus Upstox live & historical price feeds.

```
app/          routes and layouts        lib/db/        schema and migrations
components/   shared UI                 lib/domain/    pure, tested calculations
lib/queries/  database reads            lib/actions/   validated writes
scripts/      seed, reset, backup       styles/        tokens.css, globals.css
```
