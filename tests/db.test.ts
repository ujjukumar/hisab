import { cpSync, mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-sqlite';
import { migrate } from 'drizzle-orm/node-sqlite/migrator';
import { afterAll, describe, expect, it, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'hisaab-db-'));
process.env.DATABASE_PATH = join(dir, 'finance.db');

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: () => {} }));

const { backupTo, prepareBackup, pruneBackups, restoreFrom, openDatabase, MIGRATIONS_FOLDER, TABLES } =
  await import('@/lib/db/connect');
const { db, sqlite } = await import('@/lib/db/client');
const { accounts, assets, categories, investmentTransactions, transactions } = await import(
  '@/lib/db/schema'
);
const { deleteTransaction, undoDelete } = await import('@/lib/actions/transactions');

afterAll(() => {
  sqlite.close();
  rmSync(dir, { recursive: true, force: true });
});

const count = (table: string) =>
  (sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n;

function makeAccount(name: string) {
  return db
    .insert(accounts)
    .values({ name, type: 'bank', openingDate: '2026-01-01' })
    .returning()
    .get();
}

function makeCategory(name: string) {
  return db
    .insert(categories)
    .values({ name, kind: 'expense', color: 'pool' })
    .returning()
    .get();
}

describe('database', () => {
  it('migrates a fresh database without the removed Tax and SMS tables', () => {
    const tables = (
      sqlite.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as {
        name: string;
      }[]
    ).map((row) => row.name);
    expect(tables).not.toContain('tax_years');
    expect(tables.filter((name) => name.startsWith('sms_'))).toEqual([]);
    expect([...TABLES]).toHaveLength(11);
    expect((sqlite.prepare('SELECT count(*) AS n FROM __drizzle_migrations').get() as { n: number }).n).toBe(15);
  });

  it('deletes a transaction and puts it back with the same id', async () => {
    const account = makeAccount('Undo bank');
    const category = makeCategory('Undo category');
    const row = db
      .insert(transactions)
      .values({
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
    const back = db.select().from(transactions).where(eq(transactions.id, row.id)).get();
    expect(back?.description).toBe('Undo me');
  });

  it('deletes and restores the investment side of a linked transaction', async () => {
    const account = makeAccount('Linked bank');
    const category = makeCategory('Linked category');
    const asset = db
      .insert(assets)
      .values({
        name: 'Test stock',
        type: 'stock',
        assetClass: 'equity',
        valuation: 'units',
      })
      .returning()
      .get();
    const investment = db
      .insert(investmentTransactions)
      .values({
        assetId: asset.id,
        date: '2026-03-01',
        action: 'buy',
        units: '10',
        price: '100',
        amount: 100000,
      })
      .returning()
      .get();
    const linked = db
      .insert(transactions)
      .values({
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
      db.select().from(investmentTransactions).where(eq(investmentTransactions.id, investment.id)).get()
        ?.id,
    ).toBe(investment.id);
    expect(
      db.select().from(transactions).where(eq(transactions.id, linked.id)).get()?.id,
    ).toBe(linked.id);
  });

  it('backs up, checks and restores every table', async () => {
    const folder = join(dir, 'backups');
    const file = backupTo(sqlite, folder, '-test');
    expect(() => prepareBackup(file)).not.toThrow();

    const bad = join(dir, 'not-a-backup.db');
    writeFileSync(bad, 'hello');
    expect(() => prepareBackup(bad)).toThrow();

    const before = count('transactions');
    sqlite.prepare('DELETE FROM transactions').run();
    expect(count('transactions')).toBe(0);
    restoreFrom(sqlite, file);
    expect(count('transactions')).toBe(before);
    expect((sqlite.prepare('PRAGMA integrity_check').get() as { integrity_check: string }).integrity_check).toBe('ok');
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
      ).toBe(15);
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
