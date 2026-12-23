import Link from 'next/link';
import { requireProfilePage } from '@/lib/auth/session';
import { canWriteProfile } from '@/lib/auth/store';
import { AccountsGroups, type AccountFilter } from '@/components/AccountsGroups/AccountsGroups';
import { NeedsYou } from '@/components/AttentionStrip/AttentionStrip';
import { ButtonLink } from '@/components/Button/Button';
import { Card, MoreLink } from '@/components/Card/Card';
import { SegmentedLinks } from '@/components/Chips/Chips';
import {
  AddInvestmentButton,
  InvestmentDrawerProvider,
} from '@/components/InvestmentDrawer/InvestmentDrawer';
import { LiquidityCard } from '@/components/LiquidityCard/LiquidityCard';
import { PageHead } from '@/components/PageHead/PageHead';
import { Rows, type Row } from '@/components/Rows/Rows';
import {
  AddTransactionButton,
  TransactionDrawerProvider,
} from '@/components/TransactionDrawer/TransactionDrawer';
import { attentionItems } from '@/lib/domain/attention';
import {
  addMonths,
  currentMonth,
  daysInMonth,
  monthLabel,
  parts,
  today,
} from '@/lib/domain/dates';
import {
  formatDate,
  formatDay,
  formatINR,
  formatINRSigned,
  formatPercent,
  gainClass,
  MINUS,
} from '@/lib/domain/format';
import {
  investmentPeriodRows,
  netWorthSeries,
  periodRows,
  periodStart,
  periodTotals,
  type Period,
} from '@/lib/domain/performance';
import { totals } from '@/lib/domain/portfolio';
import { feedAssets } from '@/lib/domain/priceFeeds';
import { monthBudgets } from '@/lib/queries/budgets';
import { assetOptions, portfolio, portfolioData } from '@/lib/queries/investments';
import {
  allFlows,
  allFxRates,
  dailySpending,
  listAccounts,
  listCategories,
  listTransactions,
  moneyStrip,
  paramReader,
  parseTxnFilters,
  type Params,
} from '@/lib/queries/money';
import {
  autoPrices,
  defaultCompounding,
  financialYearStartMonth,
  priceUpdate,
} from '@/lib/queries/settings';
import { MonthSoFarCard } from './_dashboard/MonthSoFarCard';
import { NetWorthCard } from './_dashboard/NetWorthCard';
import styles from './page.module.css';

/** The page's one period control. A week suits checking in a few times a week. */
const PAGE_PERIODS = [
  { value: '1d', label: '1D' },
  { value: '1w', label: '1W' },
  { value: '1m', label: '1M' },
  { value: '3m', label: '3M' },
  { value: '1y', label: '1Y' },
] as const satisfies readonly { value: Period; label: string }[];
const DEFAULT_PERIOD = '1w';

const ACCT_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'bank', label: 'Banks' },
  { value: 'card', label: 'Cards' },
  { value: 'wallet', label: 'Wallets' },
] as const satisfies readonly { value: AccountFilter; label: string }[];

const TXN_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'expense', label: 'Spending' },
  { value: 'income', label: 'Income' },
] as const;

type TxnQuickFilter = (typeof TXN_FILTERS)[number]['value'];

export default async function DashboardPage({ searchParams }: { searchParams: Promise<Params> }) {
  const { activeProfile } = await requireProfilePage();
  const profileId = activeProfile.id;
  const readOnly = !canWriteProfile(activeProfile.role);
  const params = paramReader(await searchParams);
  const period: Period =
    PAGE_PERIODS.find((p) => p.value === params.one('period'))?.value ?? DEFAULT_PERIOD;
  const acctFilter: AccountFilter =
    ACCT_FILTERS.find((f) => f.value === params.one('acct'))?.value ?? 'all';
  const txnFilter: TxnQuickFilter =
    TXN_FILTERS.find((f) => f.value === params.one('txn'))?.value ?? 'all';

  const dashHref = (next: { period?: Period; acct?: AccountFilter; txn?: TxnQuickFilter }) => {
    const p = next.period ?? period;
    const a = next.acct ?? acctFilter;
    const t = next.txn ?? txnFilter;
    const q = new URLSearchParams();
    if (p !== DEFAULT_PERIOD) q.set('period', p);
    if (a !== 'all') q.set('acct', a);
    if (t !== 'all') q.set('txn', t);
    const str = q.toString();
    return str ? `/?${str}` : '/';
  };

  const asOf = today();
  const month = currentMonth();
  const monthName = monthLabel(month).split(' ')[0]!;
  const lastMonth = addMonths(month, -1);
  const yearStart = await financialYearStartMonth(profileId);

  const flows = allFlows(profileId);
  const rates = allFxRates();
  const b = monthBudgets(profileId, month);
  const sharedMoney = { flows, rates, budget: b.budget };
  const s = moneyStrip(profileId, month, sharedMoney);
  const allAccounts = listAccounts(profileId, asOf, sharedMoney);
  const accounts = allAccounts.filter((a) => !a.archived);
  const rows = portfolio(profileId, asOf);
  const data = portfolioData(profileId);
  const t = totals(rows, asOf);
  const options = assetOptions(profileId);
  const choices = allAccounts.map(({ id, name, archived, currency }) => ({ id, name, archived, currency }));

  /* ---------- get started, for a brand-new app ---------- */
  const steps = [
    {
      title: 'Add an account',
      text: 'Your bank accounts, cards and cash, each with its balance today.',
      done: accounts.length > 0,
      action: (
        <ButtonLink href="/money/accounts" icon="plus">
          Add account
        </ButtonLink>
      ),
    },
    {
      title: 'Add a transaction',
      text: 'Record what you spend and earn. Budgets and reports are built from these.',
      done: allAccounts.some((a) => a.transactionCount > 0),
      action: <AddTransactionButton />,
    },
    {
      title: 'Add an investment',
      text: 'Mutual funds, stocks, deposits, gold or anything else you hold.',
      done: options.length > 0,
      action: <AddInvestmentButton />,
    },
  ];

  /* ---------- wealth: how net worth moved over the period ---------- */
  const worthFrom = periodStart(period, asOf, 1)!;
  const earlierCash = listAccounts(profileId, worthFrom, sharedMoney)
    .filter((account) => !account.archived && account.openingDate <= worthFrom)
    .reduce((sum, account) => sum + account.balanceInr, 0);
  const earlierInvestments = portfolio(profileId, worthFrom).reduce((sum, row) => sum + row.value, 0);
  const periodRowsNow = investmentPeriodRows(data, period, asOf, yearStart);
  const market = periodTotals(periodRowsNow, asOf).gain;
  // For one day, investments move on each holding's last two prices, not on calendar dates.
  const calendarInvestmentGain =
    period === '1d' ? periodTotals(periodRows(data, worthFrom, asOf), asOf).gain : 0;
  const netWorth = s.bankAndCash + t.value;
  const worthChange =
    netWorth - earlierCash - earlierInvestments + (period === '1d' ? market : 0) - calendarInvestmentGain;

  const chartFrom = periodStart(period === '1d' ? '1w' : period, asOf, 1);
  const worthPoints = netWorthSeries(data, allAccounts, flows, asOf, chartFrom, rates).map((point) => ({
    date: point.date,
    invested: point.accounts,
    worth: point.worth,
  }));

  const moved = periodRowsNow.filter((r) => !r.row.sold && r.gain !== 0);
  const moverRow = (r: (typeof moved)[number]): Row => ({
    key: String(r.row.asset.id),
    name: r.row.asset.name,
    href: `/investments/${r.row.asset.id}`,
    amount:
      r.absolute === null
        ? formatINRSigned(r.gain)
        : `${formatINRSigned(r.gain)} (${formatPercent(r.absolute * 100)})`,
    tone: gainClass(r.gain),
    badge: true,
  });
  const up = moved.filter((r) => r.gain > 0).sort((a, b) => b.gain - a.gain).slice(0, 3).map(moverRow);
  const down = moved.filter((r) => r.gain < 0).sort((a, b) => a.gain - b.gain).slice(0, 3).map(moverRow);

  /* ---------- needs you ---------- */
  const lastPrices = await priceUpdate();
  const attention = steps.some((step) => step.done)
    ? attentionItems({
        today: asOf,
        month,
        isCurrentMonth: true,
        budgets: b,
        accounts: allAccounts,
        holdings: rows.map((r) => ({ name: r.asset.name, stale: r.stale, sold: r.sold })),
        prices: {
          lastOn: lastPrices?.on ?? null,
          ok: lastPrices?.ok ?? false,
          // Nothing to fetch without an ISIN, so there is nothing to nudge about.
          auto:
            (await autoPrices()) &&
            feedAssets(rows.filter((r) => !r.sold).map((r) => r.asset)).length > 0,
        },
      })
    : [];
  const payFrom = accounts.find((a) => a.type === 'bank')?.id ?? null;

  /* ---------- this month so far ---------- */
  const { year, month: m, day } = parts(asOf);
  const monthDays = daysInMonth(year, m);
  const daysLeft = monthDays - day + 1;
  const closest = b.rows
    .filter((r) => r.budget > 0)
    .sort((x, y) => y.spent / y.budget - x.spent / x.budget)
    .slice(0, 5);
  const topDriver = [...b.rows, ...b.without]
    .filter((c) => c.spent > 0)
    .sort((x, y) => y.spent - x.spent)[0];

  /* ---------- accounts and cards ---------- */
  const hasCards = accounts.some((a) => a.type === 'card');

  /* ---------- latest transactions ---------- */
  const latest: Row[] = listTransactions(
    profileId,
    {
      ...parseTxnFilters({}),
      type: txnFilter === 'all' ? null : txnFilter,
      from: '1900-01-01',
      to: asOf,
      limit: 9,
    },
    { skipTotals: true },
  ).rows.map((r) => ({
    key: String(r.id),
    name: r.description,
    category: {
      label: r.type === 'transfer' ? 'Transfer' : (r.categoryName ?? 'Uncategorised'),
      color:
        r.type === 'transfer' || !r.categoryColor
          ? 'var(--c-muted)'
          : `var(--${r.categoryColor})`,
    },
    sub: `${formatDay(r.date)}, ${r.type === 'transfer' ? `to ${r.toAccountName ?? 'Investments'}` : (r.accountName ?? 'Investments')}`,
    amount:
      r.type === 'income'
        ? `+${formatINR(r.amount)}`
        : r.type === 'expense'
          ? `${MINUS}${formatINR(r.amount)}`
          : formatINR(r.amount),
    tone: r.type === 'income' ? 'pos' : r.type === 'transfer' ? 'muted' : '',
  }));

  return (
    <TransactionDrawerProvider accounts={choices} categories={listCategories(profileId)} readOnly={readOnly}>
      <InvestmentDrawerProvider
        options={options}
        accounts={choices}
        compounding={await defaultCompounding(profileId)}
        readOnly={readOnly}
      >
        <PageHead
          title="Dashboard"
          sub={formatDate(asOf)}
          actions={<AddTransactionButton />}
        />

        <div className="wrap page-body">
          <div className="grid">
            {!readOnly && steps.some((step) => !step.done) && (
              <Card
                span={12}
                title="Get started"
                sub="Three steps and the dashboard fills itself in. Everything stays on this computer."
              >
                <ol className={styles.steps}>
                  {steps.map((step) => (
                    <li key={step.title} className={step.done ? styles.done : undefined}>
                      <div>
                        <h3>{step.title}</h3>
                        <p>{step.text}</p>
                      </div>
                      {step.done ? <span className={styles.check}>Done</span> : step.action}
                    </li>
                  ))}
                </ol>
                <p className="footnote">
                  Moving from another computer?{' '}
                  <Link className="linkish" href="/settings/data">
                    Restore a backup in Settings
                  </Link>
                  .
                </p>
              </Card>
            )}

            <NetWorthCard
              period={period}
              periodItems={PAGE_PERIODS.map((p) => ({
                href: dashHref({ period: p.value }),
                label: p.label,
                current: p.value === period,
              }))}
              netWorth={netWorth}
              worthChange={worthChange}
              worthFrom={worthFrom}
              market={market}
              worthPoints={worthPoints}
              chartFrom={chartFrom}
              asOf={asOf}
              hasRows={rows.length > 0}
              up={up}
              down={down}
              readOnly={readOnly}
            />

            <div className={`s4 ${styles.railStack}`}>
              <NeedsYou items={attention} payFrom={payFrom} />
              <LiquidityCard
                total={s.bankAndCash}
                accounts={accounts}
                asOf={asOf}
                periodParam={period === DEFAULT_PERIOD ? undefined : period}
              />
            </div>

            <MonthSoFarCard
              lastMonth={lastMonth}
              monthName={monthName}
              day={day}
              monthDays={monthDays}
              daysLeft={daysLeft}
              spending={s.spending}
              income={s.income}
              saved={s.saved}
              savingsRate={s.savingsRate}
              budget={b.budget}
              closest={closest}
              topDriver={topDriver}
              thisMonthDaily={dailySpending(profileId, month, rates).slice(0, day)}
              lastMonthDaily={dailySpending(profileId, lastMonth, rates)}
            />

            <Card
              id="accounts-cards"
              span={5}
              title="Accounts and cards"
              action={
                accounts.length > 0 ? (
                  <SegmentedLinks
                    label="Filter accounts"
                    items={ACCT_FILTERS.map((f) => ({
                      href: dashHref({ acct: f.value }),
                      label: f.label,
                      current: f.value === acctFilter,
                    }))}
                  />
                ) : undefined
              }
              footer={<MoreLink href="/money/accounts">Manage accounts</MoreLink>}
            >
              <AccountsGroups
                accounts={accounts}
                filter={acctFilter}
                asOf={asOf}
                totalAfterBills={s.bankAndCash}
                hasCards={hasCards}
              />
            </Card>

            <Card
              span={7}
              title="Latest transactions"
              action={
                <SegmentedLinks
                  label="Filter transactions"
                  items={TXN_FILTERS.map((f) => ({
                    href: dashHref({ txn: f.value }),
                    label: f.label,
                    current: f.value === txnFilter,
                  }))}
                />
              }
              footer={<MoreLink href="/money">See all transactions</MoreLink>}
            >
              {latest.length ? (
                <Rows rows={latest} compact />
              ) : (
                <div className={styles.empty}>
                  <p>
                    {txnFilter === 'all'
                      ? 'No transactions yet.'
                      : `No ${txnFilter === 'income' ? 'income' : 'spending'} transactions yet.`}
                  </p>
                  {txnFilter === 'all' ? (
                    <AddTransactionButton />
                  ) : (
                    <ButtonLink href={dashHref({ txn: 'all' })} variant="secondary">
                      Show all transactions
                    </ButtonLink>
                  )}
                </div>
              )}
            </Card>
          </div>
        </div>
      </InvestmentDrawerProvider>
    </TransactionDrawerProvider>
  );
}
