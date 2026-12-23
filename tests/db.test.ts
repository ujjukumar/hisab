import { cpSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { migrate } from 'drizzle-orm/node-sqlite/migrator';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { hashPassword } from '@/lib/auth/password';
import { createSession, createUser } from '@/lib/auth/store';
import { SESSION_COOKIE_NAME } from '@/lib/auth/tokens';
import {
  DEFAULT_PROFILE_ID,
  MIGRATIONS_FOLDER,
  TABLES,
  backupTo,
  openDatabase,
  prepareBackup,
  pruneBackups,
  restoreFrom,
  seedProfileDefaults,
  type Connection,
} from '@/lib/db/connect';
import { accounts, assets, categories, investmentTransactions, transactions } from '@/lib/db/schema';

const dir = mkdtempSync(join(tmpdir(), 'hisaab-db-'));
const dbFile = join(dir, 'finance.db');
const cookieJar = new Map<string, { value: string }>();
let conn: Connection;
let deleteTransaction: typeof import('@/lib/actions/transactions').deleteTransaction;
let undoDelete: typeof import('@/lib/actions/transactions').undoDelete;

beforeAll(async () => {
  const prev = process.env.DATABASE_PATH;
  process.env.DATABASE_PATH = dbFile;
  conn = openDatabase();
  process.env.DATABASE_PATH = prev;

  const admin = createUser(conn.db, {
    username: 'dbtestadmin',
    displayName: 'DB Admin',
    passwordHash: await hashPassword('DbTestPass123'),
    role: 'admin',
  });
  const sess = createSession(conn.db, { userId: admin.id, activeProfileId: DEFAULT_PROFILE_ID });
  cookieJar.set(SESSION_COOKIE_NAME, { value: sess.rawToken });

  vi.resetModules();
  vi.doMock('server-only', () => ({}));
  vi.doMock('next/cache', () => ({ revalidatePath: () => {} }));
  vi.doMock('next/headers', () => ({
    cookies: async () => ({
      get: (name: string) => {
        const found = cookieJar.get(name);
        return found ? { name, value: found.value } : undefined;
      },
      set: () => {},
    }),
    headers: async () => new Headers({ host: '127.0.0.1:3000' }),
  }));
  vi.doMock('@/lib/db/client', () => ({ db: conn.db, sqlite: conn.sqlite }));

  ({ deleteTransaction, undoDelete } = await import('@/lib/actions/transactions'));
});

afterAll(() => {
  vi.doUnmock('@/lib/db/client');
  vi.doUnmock('next/headers');
  vi.doUnmock('next/cache');
  vi.doUnmock('server-only');
  vi.resetModules();
  conn?.sqlite.close();
  rmSync(dir, { recursive: true, force: true });
});

const count = (table: string) =>
  (conn.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

function makeAccount(name: string) {
  return conn.db
    .insert(accounts)
    .values({ profileId: DEFAULT_PROFILE_ID, name, type: 'bank', openingDate: '2026-01-01' })
    .returning()
    .get();
}

function makeCategory(name: string) {
  return conn.db
    .insert(categories)
    .values({ profileId: DEFAULT_PROFILE_ID, name, kind: 'expense', color: 'c1' })
    .returning()
    .get();
}

describe('database', () => {
  it('migrates a fresh database without the removed Tax and SMS tables', () => {
    const tables = (
      conn.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {
        name: string;
      }[]
    ).map((row) => row.name);
    expect(tables).not.toContain('tax_years');
    expect(tables.filter((name) => name.startsWith('sms_'))).toEqual([]);
    expect([...TABLES]).toHaveLength(17);
    expect((conn.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }).n).toBe(21);
    const assetCols = (conn.sqlite.prepare('PRAGMA table_info(assets)').all() as { name: string }[]).map((r) => r.name);
    const invCols = (conn.sqlite.prepare('PRAGMA table_info(investment_transactions)').all() as { name: string }[]).map((r) => r.name);
    expect(assetCols).toContain('tax_category');
    expect(invCols).toContain('platform');
  });

  it('deletes a transaction and puts it back with the same id', async () => {
    const account = makeAccount('Undo bank');
    const category = makeCategory('Undo category');
    const row = conn.db
      .insert(transactions)
      .values({
        profileId: DEFAULT_PROFILE_ID,
        date: '2026-02-01',
        type: 'expense',
        amount: 12345,
        accountId: account.id,
        categoryId: category.id,
        description: 'Undo me',
      })
      .returning()
      .get();

    const before = count('transactions');
    const deleted = await deleteTransaction(row.id);
    expect(deleted.ok).toBe(true);
    if (!deleted.ok || !deleted.undo) throw new Error('Expected an undo token');
    expect(count('transactions')).toBe(before - 1);
    const undone = await undoDelete(deleted.undo);
    expect(undone.ok).toBe(true);
    expect(count('transactions')).toBe(before);
    const back = conn.db.select().from(transactions).where(eq(transactions.id, row.id)).get();
    expect(back?.description).toBe('Undo me');
  });

  it('deletes and restores the investment side of a linked transaction', async () => {
    const account = makeAccount('Linked bank');
    const category = makeCategory('Linked category');
    const asset = conn.db
      .insert(assets)
      .values({
        profileId: DEFAULT_PROFILE_ID,
        name: 'Test stock',
        type: 'stock',
        assetClass: 'equity',
        valuation: 'units',
      })
      .returning()
      .get();
    const investment = conn.db
      .insert(investmentTransactions)
      .values({
        profileId: DEFAULT_PROFILE_ID,
        assetId: asset.id,
        date: '2026-03-01',
        action: 'buy',
        units: '10',
        price: '100',
        amount: 100000,
      })
      .returning()
      .get();
    const linked = conn.db
      .insert(transactions)
      .values({
        profileId: DEFAULT_PROFILE_ID,
        date: '2026-03-01',
        type: 'expense',
        amount: 100000,
        accountId: account.id,
        categoryId: category.id,
        description: 'Buy test stock',
        investmentTxnId: investment.id,
      })
      .returning()
      .get();

    const txBefore = count('transactions');
    const invBefore = count('investment_transactions');
    const deleted = await deleteTransaction(linked.id);
    expect(deleted.ok).toBe(true);
    if (!deleted.ok || !deleted.undo) throw new Error('Expected an undo token');
    expect(count('transactions')).toBe(txBefore - 1);
    expect(count('investment_transactions')).toBe(invBefore - 1);

    expect((await undoDelete(deleted.undo)).ok).toBe(true);
    expect(count('transactions')).toBe(txBefore);
    expect(count('investment_transactions')).toBe(invBefore);
    expect(
      conn.db.select().from(investmentTransactions).where(eq(investmentTransactions.id, investment.id)).get()
        ?.id,
    ).toBe(investment.id);
    expect(
      conn.db.select().from(transactions).where(eq(transactions.id, linked.id)).get()?.id,
    ).toBe(linked.id);
  });

  it('backs up, checks and restores every table without resurrecting sessions', async () => {
    const folder = join(dir, 'backups');
    const file = backupTo(conn.sqlite, folder, '-test');
    expect(() => prepareBackup(file)).not.toThrow();

    const bad = join(dir, 'not-a-backup.db');
    writeFileSync(bad, 'hello');
    expect(() => prepareBackup(bad)).toThrow();

    const before = count('transactions');
    conn.sqlite
      .prepare(
        "INSERT INTO users (username, display_name, password_hash, role) VALUES ('restoretest', 'Restore', 'scrypt$32768$8$1$00$00', 'admin')",
      )
      .run();
    const userRow = conn.sqlite
      .prepare("SELECT id FROM users WHERE username = 'restoretest'")
      .get() as { id: number };
    conn.sqlite
      .prepare(
        "INSERT INTO sessions (token_hash, user_id, active_profile_id, expires_at, last_seen_at) VALUES ('stale_token_hash', ?, 1, '2027-01-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z')",
      )
      .run(userRow.id);
    const fileWithSession = backupTo(conn.sqlite, folder, '-session');
    conn.sqlite.prepare('DELETE FROM transactions').run();
    expect(count('transactions')).toBe(0);
    restoreFrom(conn.sqlite, fileWithSession);
    expect(count('transactions')).toBe(before);
    expect(count('sessions')).toBe(0);
    expect(
      (conn.sqlite.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check,
    ).toBe('ok');
  });

  it('upgrades a populated v14 database and keeps a usable pre-migration backup', () => {
    const v14Dir = mkdtempSync(join(tmpdir(), 'hisaab-v14-'));
    const v14Path = join(v14Dir, 'finance.db');
    const migrations = join(v14Dir, 'migrations');
    const v14 = new DatabaseSync(v14Path);

    try {
      v14.exec('PRAGMA journal_mode = WAL');
      v14.exec('PRAGMA foreign_keys = ON');
      mkdirSync(migrations);
      for (const name of readdirSync(MIGRATIONS_FOLDER).filter(
        (name) => name < '20261211073448',
      )) {
        mkdirSync(join(migrations, name));
        cpSync(
          join(MIGRATIONS_FOLDER, name, 'migration.sql'),
          join(migrations, name, 'migration.sql'),
        );
      }
      migrate(drizzle({ client: v14 }), { migrationsFolder: migrations });
      expect(
        (v14.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }).n,
      ).toBe(14);

      const account = v14
        .prepare(
          "INSERT INTO accounts (name, type, opening_date) VALUES ('v14 bank', 'bank', '2026-01-01') RETURNING id",
        )
        .get() as { id: number };
      const category = v14
        .prepare(
          "INSERT INTO categories (name, kind, color) VALUES ('v14 category', 'expense', 'pool') RETURNING id",
        )
        .get() as { id: number };
      const txn = v14
        .prepare(
          "INSERT INTO transactions (date, type, amount, account_id, category_id, description) VALUES ('2026-02-01', 'expense', 5000, ?, ?, 'v14 row') RETURNING id",
        )
        .get(account.id, category.id) as { id: number };
      const asset = v14
        .prepare(
          "INSERT INTO assets (name, type, asset_class, valuation) VALUES ('v14 stock', 'stock', 'equity', 'units') RETURNING id",
        )
        .get() as { id: number };
      v14
        .prepare(
          "INSERT INTO investment_transactions (asset_id, date, action, units, price, amount) VALUES (?, '2026-02-01', 'buy', '10', '100', 100000)",
        )
        .run(asset.id);
      const device = v14
        .prepare("INSERT INTO sms_devices (label) VALUES ('v14 phone') RETURNING id")
        .get() as { id: number };
      v14
        .prepare(
          "INSERT INTO sms_pairing_invites (secret_hash, expires_at, device_id) VALUES ('v14-secret', '2026-02-02T00:00:00.000Z', ?)",
        )
        .run(device.id);
      const rule = v14
        .prepare(
          "INSERT INTO sms_rules (name, sender_pattern, provider_key, template_fingerprint, account_id, expense_category_id) VALUES ('v14 rule', 'BANK', 'bank', 'fp', ?, ?) RETURNING id",
        )
        .get(account.id, category.id) as { id: number };
      v14
        .prepare(
          "INSERT INTO sms_messages (device_id, sender, received_at, content_hash, parser_version, rule_id, amount, transaction_date, proposed_account_id, proposed_category_id, transaction_id) VALUES (?, 'BANK', '2026-02-01T10:00:00.000Z', 'hash', 'v3', ?, 5000, '2026-02-01', ?, ?, ?)",
        )
        .run(device.id, rule.id, account.id, category.id, txn.id);
      v14.prepare('INSERT INTO tax_years (year) VALUES (2026)').run();
    } finally {
      v14.close();
    }

    const previous = process.env.DATABASE_PATH;
    process.env.DATABASE_PATH = v14Path;
    let migrated: ReturnType<typeof openDatabase> | undefined;
    try {
      migrated = openDatabase();
      const names = (
        migrated.sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {
          name: string;
        }[]
      ).map((row) => row.name);
      expect(names).not.toContain('tax_years');
      expect(names.filter((name) => name.startsWith('sms_'))).toEqual([]);
      expect(
        (migrated.sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as {
          n: number;
        }).n,
      ).toBe(21);
      const find = (table: string, column: string, value: string) =>
        (
          migrated!.sqlite
            .prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column} = ?`)
            .get(value) as { n: number }
        ).n;
      expect(find('accounts', 'name', 'v14 bank')).toBe(1);
      expect(find('categories', 'name', 'v14 category')).toBe(1);
      expect(find('transactions', 'description', 'v14 row')).toBe(1);
      expect(find('assets', 'name', 'v14 stock')).toBe(1);
      expect(
        (
          migrated.sqlite
            .prepare('SELECT count(*) AS n FROM investment_transactions')
            .get() as { n: number }
        ).n,
      ).toBe(1);
      expect(migrated.sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(
        (
          migrated.sqlite.prepare('PRAGMA integrity_check').get() as {
            integrity_check: string;
          }
        ).integrity_check,
      ).toBe('ok');

      const backupFile = readdirSync(join(v14Dir, 'backups')).find((name) =>
        name.endsWith('-pre-migrate.db'),
      );
      expect(backupFile).toBeDefined();
      const backup = new DatabaseSync(join(v14Dir, 'backups', backupFile!));
      try {
        const backupNames = (
          backup.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {
            name: string;
          }[]
        ).map((row) => row.name);
        expect(backupNames).toEqual(
          expect.arrayContaining([
            'sms_messages',
            'sms_pairing_invites',
            'sms_rules',
            'sms_devices',
            'tax_years',
          ]),
        );
        expect(
          (backup.prepare('PRAGMA integrity_check').get() as { integrity_check: string })
            .integrity_check,
        ).toBe('ok');
      } finally {
        backup.close();
      }
    } finally {
      migrated?.sqlite.close();
      process.env.DATABASE_PATH = previous;
      rmSync(v14Dir, { recursive: true, force: true });
    }
  });

  it('upgrades a populated v15 database to profile_id = 1 with zero data loss and restores v15 backups', () => {
    const v15Dir = mkdtempSync(join(tmpdir(), 'hisaab-v15-'));
    const v15Path = join(v15Dir, 'finance.db');
    const migrations = join(v15Dir, 'migrations');
    const v15 = new DatabaseSync(v15Path);

    try {
      v15.exec('PRAGMA journal_mode = WAL');
      v15.exec('PRAGMA foreign_keys = ON');
      mkdirSync(migrations);
      for (const name of readdirSync(MIGRATIONS_FOLDER).filter((name) => name < '20261213')) {
        mkdirSync(join(migrations, name));
        cpSync(
          join(MIGRATIONS_FOLDER, name, 'migration.sql'),
          join(migrations, name, 'migration.sql'),
        );
      }
      migrate(drizzle({ client: v15 }), { migrationsFolder: migrations });
      expect(
        (v15.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }).n,
      ).toBe(15);

      const bank1 = v15
        .prepare(
          "INSERT INTO accounts (name, type, opening_date) VALUES ('Salary', 'bank', '2026-01-01') RETURNING id",
        )
        .get() as { id: number };
      const bank2 = v15
        .prepare(
          "INSERT INTO accounts (name, type, opening_date) VALUES ('Savings', 'bank', '2026-01-01') RETURNING id",
        )
        .get() as { id: number };
      const incCat = v15
        .prepare(
          "INSERT INTO categories (name, kind, color) VALUES ('Salary', 'income', 'c1') RETURNING id",
        )
        .get() as { id: number };
      const expCat = v15
        .prepare(
          "INSERT INTO categories (name, kind, color) VALUES ('Food', 'expense', 'c2') RETURNING id",
        )
        .get() as { id: number };
      v15
        .prepare(
          "INSERT INTO budgets (category_id, start_month, amount) VALUES (?, '2026-01', 1500000)",
        )
        .run(expCat.id);
      const asset = v15
        .prepare(
          "INSERT INTO assets (name, type, asset_class, valuation, symbol) VALUES ('Nifty ETF', 'etf', 'equity', 'units', 'INF123456789') RETURNING id",
        )
        .get() as { id: number };
      v15
        .prepare(
          "INSERT INTO prices (asset_id, date, price, source) VALUES (?, '2026-02-01', '250.5', 'manual')",
        )
        .run(asset.id);
      v15
        .prepare("INSERT INTO valuations (asset_id, date, value) VALUES (?, '2026-02-01', 500000)")
        .run(asset.id);
      const invTxn = v15
        .prepare(
          "INSERT INTO investment_transactions (asset_id, date, action, units, price, amount) VALUES (?, '2026-02-01', 'buy', '10', '250', 250000) RETURNING id",
        )
        .get(asset.id) as { id: number };
      v15
        .prepare(
          "INSERT INTO transactions (date, type, amount, account_id, category_id, description) VALUES ('2026-02-01', 'income', 5000000, ?, ?, 'Monthly salary')",
        )
        .run(bank1.id, incCat.id);
      v15
        .prepare(
          "INSERT INTO transactions (date, type, amount, account_id, category_id, description) VALUES ('2026-02-02', 'expense', 25000, ?, ?, 'Lunch')",
        )
        .run(bank1.id, expCat.id);
      v15
        .prepare(
          "INSERT INTO transactions (date, type, amount, account_id, to_account_id, description) VALUES ('2026-02-03', 'transfer', 100000, ?, ?, 'Move to savings')",
        )
        .run(bank1.id, bank2.id);
      v15
        .prepare(
          "INSERT INTO transactions (date, type, amount, account_id, description, investment_txn_id) VALUES ('2026-02-01', 'transfer', 250000, ?, 'Buy Nifty ETF', ?)",
        )
        .run(bank1.id, invTxn.id);
      const bm = v15
        .prepare("INSERT INTO benchmarks (name, code) VALUES ('Nifty 50', 'nifty50') RETURNING id")
        .get() as { id: number };
      v15
        .prepare("INSERT INTO benchmark_prices (benchmark_id, date, price) VALUES (?, '2026-02-01', '24000')")
        .run(bm.id);
      v15
        .prepare(
          "INSERT INTO settings (key, value) VALUES ('financial_year_start_month', '4'), ('default_fd_compounding', '\"monthly\"'), ('auto_prices', 'false')",
        )
        .run();
    } finally {
      v15.close();
    }

    const v15BackupCopy = join(v15Dir, 'v15-backup.db');
    cpSync(v15Path, v15BackupCopy);
    expect(() => prepareBackup(v15BackupCopy)).not.toThrow();

    const previous = process.env.DATABASE_PATH;
    process.env.DATABASE_PATH = v15Path;
    let migrated: ReturnType<typeof openDatabase> | undefined;
    try {
      migrated = openDatabase();
      const s = migrated.sqlite;
      expect(
        (s.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }).n,
      ).toBe(21);
      expect(s.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
      expect(
        (s.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check,
      ).toBe('ok');

      const backupFile = readdirSync(join(v15Dir, 'backups')).find((n) =>
        n.endsWith('-pre-migrate.db'),
      );
      expect(backupFile).toBeDefined();

      const rowCount = (t: string) =>
        (s.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
      expect(rowCount('accounts')).toBe(2);
      expect(rowCount('categories')).toBe(2);
      expect(rowCount('budgets')).toBe(1);
      expect(rowCount('assets')).toBe(1);
      expect(rowCount('prices')).toBe(1);
      expect(rowCount('valuations')).toBe(1);
      expect(rowCount('investment_transactions')).toBe(1);
      expect(rowCount('transactions')).toBe(4);
      expect(rowCount('benchmarks')).toBe(1);
      expect(rowCount('benchmark_prices')).toBe(1);

      for (const tbl of [
        'accounts',
        'categories',
        'budgets',
        'assets',
        'investment_transactions',
        'transactions',
      ]) {
        expect(
          (s.prepare(`SELECT count(*) AS n FROM ${tbl} WHERE profile_id != 1`).get() as { n: number })
            .n,
        ).toBe(0);
      }

      const fy = s
        .prepare(
          "SELECT value FROM profile_settings WHERE profile_id = 1 AND key = 'financial_year_start_month'",
        )
        .get() as { value: string };
      const comp = s
        .prepare(
          "SELECT value FROM profile_settings WHERE profile_id = 1 AND key = 'default_fd_compounding'",
        )
        .get() as { value: string };
      expect(fy.value).toBe('4');
      expect(comp.value).toBe('"monthly"');

      const p2 = s
        .prepare("INSERT INTO profiles (name, avatar_color) VALUES ('Family', 'c2') RETURNING id")
        .get() as { id: number };
      expect(p2.id).toBe(2);
      seedProfileDefaults(s, p2.id);
      expect(
        (s.prepare('SELECT count(*) AS n FROM categories WHERE profile_id = 2').get() as { n: number })
          .n,
      ).toBeGreaterThan(0);

      expect(() =>
        s
          .prepare(
            "INSERT INTO accounts (profile_id, name, type, opening_date) VALUES (2, 'Salary', 'bank', '2026-01-01')",
          )
          .run(),
      ).not.toThrow();
      expect(() =>
        s
          .prepare(
            "INSERT INTO accounts (profile_id, name, type, opening_date) VALUES (1, 'Salary', 'bank', '2026-01-01')",
          )
          .run(),
      ).toThrow();
      expect(() =>
        s
          .prepare(
            "INSERT INTO categories (profile_id, name, kind, color) VALUES (2, 'Food', 'expense', 'c2')",
          )
          .run(),
      ).not.toThrow();
      expect(() =>
        s
          .prepare(
            "INSERT INTO categories (profile_id, name, kind, color) VALUES (1, 'Food', 'expense', 'c2')",
          )
          .run(),
      ).toThrow();

      expect(() =>
        s
          .prepare(
            "INSERT INTO accounts (name, type, opening_date) VALUES ('NoProfile', 'bank', '2026-01-01')",
          )
          .run(),
      ).toThrow(/NOT NULL/);
      expect(() =>
        s
          .prepare("INSERT INTO categories (name, kind, color) VALUES ('NoProfile', 'expense', 'c1')")
          .run(),
      ).toThrow(/NOT NULL/);
      expect(() =>
        s
          .prepare(
            "INSERT INTO assets (name, type, asset_class, valuation) VALUES ('NoProfile', 'stock', 'equity', 'units')",
          )
          .run(),
      ).toThrow(/NOT NULL/);
      expect(() =>
        s
          .prepare(
            "INSERT INTO transactions (date, type, amount, account_id, category_id, description) VALUES ('2026-02-01', 'expense', 100, 1, 2, 'NoProfile')",
          )
          .run(),
      ).toThrow(/NOT NULL/);

      s.prepare('DELETE FROM transactions').run();
      expect(rowCount('transactions')).toBe(0);
      restoreFrom(s, v15BackupCopy);
      expect(rowCount('transactions')).toBe(4);
      expect(s.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    } finally {
      migrated?.sqlite.close();
      process.env.DATABASE_PATH = previous;
      rmSync(v15Dir, { recursive: true, force: true });
    }
  });

  it('prunes excess manual backups without removing pre-migrate snapshots', () => {
    const folder = mkdtempSync(join(tmpdir(), 'hisaab-prune-'));
    try {
      for (let i = 1; i <= 18; i++) {
        const day = String(i).padStart(2, '0');
        writeFileSync(join(folder, `finance-202601${day}-120000.db`), 'x');
      }
      for (let i = 1; i <= 3; i++) {
        writeFileSync(join(folder, `finance-2026010${i}-090000-pre-migrate.db`), 'x');
      }
      const removed = pruneBackups(folder);
      expect(removed).toBe(3);
      const remaining = readdirSync(folder).sort();
      expect(remaining.filter((n) => n.endsWith('-pre-migrate.db'))).toHaveLength(3);
      expect(remaining.filter((n) => !n.includes('-pre-'))).toHaveLength(15);
      expect(remaining).not.toContain('finance-20260101-120000.db');
      expect(remaining).toContain('finance-20260118-120000.db');
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
