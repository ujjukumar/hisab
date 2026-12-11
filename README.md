# Hisaab

A private record of money and investments for one person on one machine. One
SQLite file, no account, no login, no server elsewhere. It binds to `127.0.0.1`.
Amounts are rupees with Indian grouping and Lakh/Crore in headline figures.

## Install and run

Requires Node.js 24+. Drizzle ORM and Kit are pinned to matching 1.0 RCs for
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

## Backup and export

Settings → Back up now saves to `data/backups/` and downloads the file;
`npm run backup` does the same without the download. Both use `VACUUM INTO`, so
they are safe while the app is open. Keep a copy off this computer.

Settings → Restore from backup validates the file, saves current data as
`…-pre-restore.db`, then replaces everything. If the app won't start, stop it,
delete `data/finance.db-wal` and `data/finance.db-shm`, copy a backup over
`data/finance.db` and restart. Backups are also made before migrations, restores,
imports and resets; nothing deletes old ones.

Settings → Remove sample data and start fresh clears all rows after typing
`DELETE`. `npm run reset -- --yes` does the same from a terminal, without a
backup. Settings → Export everything downloads one CSV per table, amounts in
paise (divide by 100 for rupees).

## SMS imports

Optional. Set outside the repository:

```text
SMS_ENCRYPTION_KEY=<base64 32-byte key>
SMS_PAIRING_URL=https://<this-pc>.<tailnet>.ts.net
```

Keep the encryption key: changing it makes queued SMS unreadable. Pair a phone in
Money → SMS → Pair a phone with the one-time QR (one use, 10 minutes). The Android
app sends `Authorization: Bearer <token>`, up to 50 SMS at a time to
`POST /api/sms/v2/batch`, and checks `GET /api/sms/v2/status`. The older
single-SMS `/api/sms/inbound` still works. Errors are JSON with a `code`: 400
`invalid_json` / `invalid_batch`, 401 token missing, unknown, revoked or
installation mismatch (pair again), 413 `too_large`, 503 `server_not_configured`.

Exact learned rules auto-import; everything else waits in Money → SMS → Review,
where you edit the proposed transaction. Choose Transfer for money between your
own accounts; a matching transfer within three days is offered for linking rather
than adding a duplicate. History, Rules and Devices hold past decisions, learned
rules and paired phones. Never put real SMS text in tests, seed data, screenshots
or logs.

## Prices and benchmarks

Once a day on open, Hisaab fetches AMFI NAVs and NSE/BSE closing prices for funds,
stocks and ETFs whose Symbol or code is their ISIN. Prices you enter or import are
never replaced. Investments → Overview → Returns can compare with a market index
from Settings → Benchmarks, using Yahoo Finance daily closes in the index's own
currency. Settings → Prices can turn downloads off; Fetch past prices backfills
missing weekdays with a resumable, checkpointed run.

## Privacy

- Binds to `127.0.0.1`, never `0.0.0.0`; telemetry off; fonts served locally.
- The only runtime requests are the AMFI, NSE and BSE files and Yahoo Finance
  closes for a chosen benchmark. All can be switched off.
- `data/`, `*.db*`, `*.db-wal`, `*.db-shm` and `.env*` are never committed.
- Every name and number in `scripts/seed.ts` is invented. No real financial data
  belongs anywhere in this repository.

## Deployment on the VM

`master` deploys to the VM `myvm`; the Raspberry Pi is not used. Connect with
`ssh ujju@myvm -i "C:\Users\ujju\.ssh\myvm_ssh_key.pem"`. The app lives in
`/home/ujju/hisaab`, with `.env` and `data/` outside version control. It runs as
`hisaab.service` on `127.0.0.1:8787` (Node 24 from
`/home/ujju/.local/opt/node24/bin`), proxied tailnet-only by Tailscale Serve at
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
- [PLAN.md](PLAN.md): product rules, calculations, settled decisions and backlog.
- [DESIGN.md](DESIGN.md): the locked visual system.

```
app/          routes and layouts        lib/db/        schema and migrations
components/   shared UI                 lib/domain/    pure, tested calculations
lib/queries/  database reads            lib/actions/   validated writes
scripts/      seed, reset, backup       styles/        tokens.css, globals.css
PLAN.md       product and calculation reference
```
