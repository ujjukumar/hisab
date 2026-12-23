import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

/* Money is INTEGER paise. Units, prices and rates are TEXT decimal strings.
   Dates are TEXT 'YYYY-MM-DD', months 'YYYY-MM', timestamps ISO 8601. */

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;

const stamps = {
  createdAt: text('created_at').notNull().default(now),
  updatedAt: text('updated_at').notNull().default(now),
};

export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  username: text('username').notNull().unique(),
  displayName: text('display_name').notNull(),
  passwordHash: text('password_hash').notNull(),
  role: text('role', { enum: ['admin', 'member'] }).notNull().default('member'),
  isActive: integer('is_active').notNull().default(1),
  ...stamps,
});

export const profiles = sqliteTable('profiles', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  avatarColor: text('avatar_color').notNull(),
  isDefault: integer('is_default').notNull().default(0),
  archived: integer('archived').notNull().default(0),
  ...stamps,
});

export const profileMembers = sqliteTable(
  'profile_members',
  {
    profileId: integer('profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role', { enum: ['owner', 'editor', 'viewer'] }).notNull(),
    ...stamps,
  },
  (t) => [
    primaryKey({ columns: [t.profileId, t.userId] }),
    index('profile_members_user').on(t.userId),
  ],
);

export const sessions = sqliteTable(
  'sessions',
  {
    tokenHash: text('token_hash').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    activeProfileId: integer('active_profile_id').references(() => profiles.id, {
      onDelete: 'set null',
    }),
    expiresAt: text('expires_at').notNull(),
    lastSeenAt: text('last_seen_at').notNull(),
    userAgent: text('user_agent'),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [
    index('sessions_user').on(t.userId),
    index('sessions_expires').on(t.expiresAt),
  ],
);

export const profileSettings = sqliteTable(
  'profile_settings',
  {
    profileId: integer('profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    value: text('value'),
    ...stamps,
  },
  (t) => [primaryKey({ columns: [t.profileId, t.key] })],
);

export const accounts = sqliteTable(
  'accounts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileId: integer('profile_id')
      .notNull()
      .references(() => profiles.id),
    name: text('name').notNull(),
    type: text('type', { enum: ['bank', 'card', 'cash', 'wallet', 'other'] }).notNull(),
    /** The currency amounts in this account are kept in; minor units are paise or cents. */
    currency: text('currency', { enum: ['INR', 'USD'] }).notNull().default('INR'),
    openingBalance: integer('opening_balance').notNull().default(0),
    openingDate: text('opening_date').notNull(),
    note: text('note'),
    /** Day of the month a card's bill is due (1–31); cards only. */
    dueDay: integer('due_day'),
    archived: integer('archived').notNull().default(0),
    sortOrder: integer('sort_order').notNull().default(0),
    ...stamps,
  },
  (t) => [
    unique('accounts_profile_name').on(t.profileId, t.name),
    index('accounts_profile').on(t.profileId),
  ],
);

export const categories = sqliteTable(
  'categories',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileId: integer('profile_id')
      .notNull()
      .references(() => profiles.id),
    name: text('name').notNull(),
    kind: text('kind', { enum: ['income', 'expense'] }).notNull(),
    color: text('color').notNull(),
    archived: integer('archived').notNull().default(0),
    sortOrder: integer('sort_order').notNull().default(0),
    ...stamps,
  },
  (t) => [
    unique('categories_profile_name_kind').on(t.profileId, t.name, t.kind),
    index('categories_profile').on(t.profileId),
  ],
);

export const investmentTransactions = sqliteTable(
  'investment_transactions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileId: integer('profile_id')
      .notNull()
      .references(() => profiles.id),
    assetId: integer('asset_id')
      .notNull()
      .references((): typeof assets.id => assets.id),
    date: text('date').notNull(),
    action: text('action', {
      enum: [
        'buy',
        'sell',
        'intraday',
        'split',
        'deposit',
        'withdrawal',
        'dividend',
        'interest',
        'fee',
      ],
    }).notNull(),
    units: text('units'),
    /** The buy price for an intraday trade. */
    price: text('price'),
    /** Intraday only. */
    sellPrice: text('sell_price'),
    /** For an intraday trade, sale value − purchase value, so negative for a loss. */
    amount: integer('amount'),
    fees: integer('fees').notNull().default(0),
    /** For a USD asset: the INR-per-USD cost rate behind price/amount/fees. */
    fxRate: text('fx_rate'),
    /** For a USD asset: the original dollar unit price. */
    usdPrice: text('usd_price'),
    /** For a USD asset: gross value in USD cents (fees excluded). */
    usdAmount: integer('usd_amount'),
    /** For a USD asset: fees in USD cents. */
    usdFees: integer('usd_fees'),
    splitFrom: integer('split_from'),
    splitTo: integer('split_to'),
    note: text('note'),
    platform: text('platform'),
    source: text('source'),
    externalId: text('external_id'),
    syncStatus: text('sync_status', { enum: ['provisional', 'settled'] }),
    productType: text('product_type'),
    exchangeSegment: text('exchange_segment'),
    ...stamps,
  },
  (t) => [
    index('investment_transactions_asset_date').on(t.assetId, t.date),
    index('investment_transactions_profile_date').on(t.profileId, t.date),
    uniqueIndex('investment_tx_profile_source_ext_idx').on(t.profileId, t.source, t.externalId),
  ],
);

export const transactions = sqliteTable(
  'transactions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileId: integer('profile_id')
      .notNull()
      .references(() => profiles.id),
    date: text('date').notNull(),
    type: text('type', { enum: ['income', 'expense', 'transfer'] }).notNull(),
    /** In the primary account's currency minor units (accountId, else toAccountId). */
    amount: integer('amount').notNull(),
    /** Cross-currency transfer: what the destination account received, in its minor units. */
    toAmount: integer('to_amount'),
    /** INR per USD for a cross-currency row, a USD-account income/expense, or a USD linked row. */
    fxRate: text('fx_rate'),
    accountId: integer('account_id').references(() => accounts.id),
    toAccountId: integer('to_account_id').references(() => accounts.id),
    categoryId: integer('category_id').references(() => categories.id),
    description: text('description').notNull(),
    note: text('note'),
    investmentTxnId: integer('investment_txn_id').references(() => investmentTransactions.id, {
      onDelete: 'cascade',
    }),
    ...stamps,
  },
  (t) => [
    index('transactions_date').on(t.date),
    index('transactions_profile_date').on(t.profileId, t.date),
    index('transactions_account_date').on(t.accountId, t.date),
    index('transactions_to_account_date').on(t.toAccountId, t.date),
    index('transactions_category_date').on(t.categoryId, t.date),
    check('transactions_amount_positive', sql`${t.amount} > 0`),
    check(
      'transactions_shape',
      sql`(
        (${t.type} IN ('income','expense')
          AND ${t.accountId} IS NOT NULL
          AND ${t.categoryId} IS NOT NULL
          AND ${t.toAccountId} IS NULL)
        OR
        (${t.type} = 'transfer'
          AND ${t.categoryId} IS NULL
          AND (${t.accountId} IS NOT NULL OR ${t.toAccountId} IS NOT NULL)
          AND (${t.accountId} IS NOT NULL OR ${t.investmentTxnId} IS NOT NULL)
          AND (${t.toAccountId} IS NOT NULL OR ${t.investmentTxnId} IS NOT NULL)
          AND (${t.accountId} IS NULL OR ${t.toAccountId} IS NULL OR ${t.accountId} != ${t.toAccountId}))
      )`,
    ),
  ],
);

export const budgets = sqliteTable(
  'budgets',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileId: integer('profile_id')
      .notNull()
      .references(() => profiles.id),
    categoryId: integer('category_id')
      .notNull()
      .references(() => categories.id),
    startMonth: text('start_month').notNull(),
    amount: integer('amount').notNull(),
    ...stamps,
  },
  (t) => [
    unique('budgets_category_month').on(t.categoryId, t.startMonth),
    index('budgets_profile_month').on(t.profileId, t.startMonth),
  ],
);

export const assets = sqliteTable(
  'assets',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    profileId: integer('profile_id')
      .notNull()
      .references(() => profiles.id),
    name: text('name').notNull(),
    type: text('type', {
      enum: [
        'mutual_fund',
        'stock',
        'etf',
        'gold',
        'fixed_deposit',
        'ppf',
        'epf',
        'nps',
        'bond',
        'fno',
        'other',
      ],
    }).notNull(),
    assetClass: text('asset_class', { enum: ['equity', 'debt', 'gold', 'other'] }).notNull(),
    taxCategory: text('tax_category', {
      enum: [
        'equity_listed',
        'non_equity_etf',
        'debt_mf',
        'gold_etf',
        'gold_physical',
        'foreign_equity',
        'fno',
        'exempt_or_na',
      ],
    }),
    valuation: text('valuation', { enum: ['units', 'manual', 'fd'] }).notNull(),
    symbol: text('symbol'),
    /** The currency a unit price is quoted in; INR prices come from AMFI/NSE, USD from Yahoo. */
    currency: text('currency', { enum: ['INR', 'USD'] }).notNull().default('INR'),
    navStartDate: text('nav_start_date'),
    accountRef: text('account_ref'),
    interestRate: text('interest_rate'),
    compounding: text('compounding', {
      enum: ['quarterly', 'monthly', 'half_yearly', 'yearly', 'simple'],
    }),
    startDate: text('start_date'),
    maturityDate: text('maturity_date'),
    note: text('note'),
    archived: integer('archived').notNull().default(0),
    ...stamps,
  },
  (t) => [index('assets_profile').on(t.profileId)],
);

export const prices = sqliteTable(
  'prices',
  {
    assetId: integer('asset_id')
      .notNull()
      .references(() => assets.id),
    date: text('date').notNull(),
    price: text('price').notNull(),
    /** Rupees per US dollar on the day, for a USD-quoted asset's converted price. */
    fxRate: text('fx_rate'),
    source: text('source', { enum: ['manual', 'import', 'auto'] })
      .notNull()
      .default('manual'),
    ...stamps,
  },
  (t) => [primaryKey({ columns: [t.assetId, t.date] })],
);

export const fxRates = sqliteTable('fx_rates', {
  date: text('date').primaryKey(),
  /** Rupees per US dollar on that day. */
  rate: text('rate').notNull(),
  source: text('source', { enum: ['auto', 'manual'] }).notNull().default('auto'),
  ...stamps,
});

export const benchmarks = sqliteTable('benchmarks', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  /** A code from BENCHMARK_INDICES. */
  code: text('code').notNull().unique(),
  ...stamps,
});

export const benchmarkPrices = sqliteTable(
  'benchmark_prices',
  {
    benchmarkId: integer('benchmark_id').notNull().references(() => benchmarks.id),
    date: text('date').notNull(),
    /** The index's closing level. */
    price: text('price'),
    ...stamps,
  },
  (table) => [primaryKey({ columns: [table.benchmarkId, table.date] })],
);

export const valuations = sqliteTable(
  'valuations',
  {
    assetId: integer('asset_id')
      .notNull()
      .references(() => assets.id),
    date: text('date').notNull(),
    value: integer('value').notNull(),
    ...stamps,
  },
  (t) => [primaryKey({ columns: [t.assetId, t.date] })],
);

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value'),
  ...stamps,
});

export const brokerSyncRuns = sqliteTable(
  'broker_sync_runs',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    accountKey: text('account_key').notNull(),
    profileId: integer('profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    broker: text('broker').notNull().default('dhan'),
    mode: text('mode', { enum: ['eod', 'live'] }).notNull(),
    fromDate: text('from_date').notNull(),
    toDate: text('to_date').notNull(),
    lastSyncedDate: text('last_synced_date'),
    importedCount: integer('imported_count').notNull().default(0),
    updatedCount: integer('updated_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    assetsCreatedCount: integer('assets_created_count').notNull().default(0),
    warningsJson: text('warnings_json'),
    status: text('status', { enum: ['success', 'error'] }).notNull(),
    errorMessage: text('error_message'),
    ranAt: text('ran_at').notNull().default(now),
  },
  (t) => [index('broker_sync_runs_account_ran').on(t.accountKey, t.ranAt)],
);

export const brokerOrders = sqliteTable(
  'broker_orders',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    accountKey: text('account_key').notNull(),
    profileId: integer('profile_id')
      .notNull()
      .references(() => profiles.id, { onDelete: 'cascade' }),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    broker: text('broker').notNull().default('dhan'),
    orderKind: text('order_kind', { enum: ['regular', 'slice', 'forever', 'super'] }).notNull(),
    action: text('action', { enum: ['place', 'modify', 'cancel'] }).notNull(),
    correlationId: text('correlation_id'),
    dhanOrderId: text('dhan_order_id'),
    securityId: text('security_id'),
    symbol: text('symbol'),
    exchangeSegment: text('exchange_segment'),
    transactionType: text('transaction_type'),
    productType: text('product_type'),
    orderType: text('order_type'),
    orderFlag: text('order_flag'),
    legName: text('leg_name'),
    quantity: integer('quantity'),
    price: text('price'),
    triggerPrice: text('trigger_price'),
    requestJson: text('request_json'),
    responseJson: text('response_json'),
    status: text('status', { enum: ['success', 'error'] }).notNull(),
    orderStatus: text('order_status'),
    errorMessage: text('error_message'),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [
    index('broker_orders_profile_created').on(t.profileId, t.createdAt),
    index('broker_orders_account_created').on(t.accountKey, t.createdAt),
  ],
);

export type User = typeof users.$inferSelect;
export type Profile = typeof profiles.$inferSelect;
export type ProfileMember = typeof profileMembers.$inferSelect;
export type Session = typeof sessions.$inferSelect;
export type ProfileSetting = typeof profileSettings.$inferSelect;
export type Account = typeof accounts.$inferSelect;
export type Category = typeof categories.$inferSelect;
export type Transaction = typeof transactions.$inferSelect;
export type Budget = typeof budgets.$inferSelect;
export type Asset = typeof assets.$inferSelect;
export type InvestmentTransaction = typeof investmentTransactions.$inferSelect;
export type Price = typeof prices.$inferSelect;
export type FxRate = typeof fxRates.$inferSelect;
export type Valuation = typeof valuations.$inferSelect;
export type BrokerSyncRun = typeof brokerSyncRuns.$inferSelect;
export type BrokerOrder = typeof brokerOrders.$inferSelect;

export type UserRole = User['role'];
export type ProfileRole = ProfileMember['role'];
export type AccountType = Account['type'];
export type AssetType = Asset['type'];
export type InvestmentAction = InvestmentTransaction['action'];
