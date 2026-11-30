import Link from 'next/link';
import { AccountsGroups, type AccountFilter } from '@/components/AccountsGroups/AccountsGroups';
import { NeedsYou } from '@/components/AttentionStrip/AttentionStrip';
import { BudgetBar } from '@/components/BudgetBar/BudgetBar';
import { ButtonLink } from '@/components/Button/Button';
import { Card, MoreLink } from '@/components/Card/Card';
import { SegmentedLinks } from '@/components/Chips/Chips';
import { LineChart } from '@/components/charts/LineChart';
import { PaceChart } from '@/components/charts/PaceChart';
import {
  AddInvestmentButton,
  InvestmentDrawerProvider,
} from '@/components/InvestmentDrawer/InvestmentDrawer';
import { LiquidityCard } from '@/components/LiquidityCard/LiquidityCard';
import { PageHead } from '@/components/PageHead/PageHead';
import { Rows, type Row } from '@/components/Rows/Rows';
import { SavedTip } from '@/components/SavedTip/SavedTip';
import { Tag } from '@/components/Tag/Tag';
import {
  AddTransactionButton,
  TransactionDrawerProvider,
} from '@/components/TransactionDrawer/TransactionDrawer';
import { WealthBridge } from '@/components/WealthBridge/WealthBridge';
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
  formatShortINR,
  gainClass,
  MINUS,
} from '@/lib/domain/format';
import {
  investmentPeriodRows,
  linePoints,
  netWorthSeries,
  PERIOD_LABELS,
  periodRows,
  periodStart,
  periodTotals,
  seriesCadence,
  type Period,
} from '@/lib/domain/performance';
import { totals } from '@/lib/domain/portfolio';
import { feedAssets } from '@/lib/domain/priceFeeds';
import { monthBudgets } from '@/lib/queries/budgets';
import { assetOptions, portfolio, portfolioData } from '@/lib/queries/investments';
import {
  allFlows,
  dailySpending,
  listAccounts,
  listCategories,
  listTransactions,
  moneyStrip,
  paramReader,
  parseTxnFilters,
  type Params,
} from '@/lib/queries/money';
import { pendingSmsCount } from '@/lib/queries/sms';
import {
  autoPrices,
  defaultCompounding,
  financialYearStartMonth,
  priceUpdate,
} from '@/lib/queries/settings';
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
  const yearStart = await financialYearStartMonth();

  const s = moneyStrip(month);
  const allAccounts = listAccounts(asOf);
  const accounts = allAccounts.filter((a) => !a.archived);
  const rows = portfolio(asOf);
  const data = portfolioData();
  const t = totals(rows, asOf);
  const options = assetOptions();
  const choices = allAccounts.map(({ id, name, archived }) => ({ id, name, archived }));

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
  const earlierCash = listAccounts(worthFrom)
    .filter((account) => !account.archived && account.openingDate <= worthFrom)
    .reduce((sum, account) => sum + account.balance, 0);
  const earlierInvestments = portfolio(worthFrom).reduce((sum, row) => sum + row.value, 0);
  const periodRowsNow = investmentPeriodRows(data, period, asOf, yearStart);
  const market = periodTotals(periodRowsNow, asOf).gain;
  // For one day, investments move on each holding's last two prices, not on calendar dates.
  const calendarInvestmentGain =
    period === '1d' ? periodTotals(periodRows(data, worthFrom, asOf), asOf).gain : 0;
  const netWorth = s.bankAndCash + t.value;
  const worthChange =
    netWorth - earlierCash - earlierInvestments + (period === '1d' ? market : 0) - calendarInvestmentGain;

  // A one-day line has two points, so the chart shows at least a week.
  const chartFrom = periodStart(period === '1d' ? '1w' : period, asOf, 1);
  const worthPoints = netWorthSeries(data, allAccounts, allFlows(), asOf, chartFrom).map((point) => ({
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
  const up = moved.filter((r) => r.gain > 0).sort((a, b) => b.gain - a.gain).slice(0, 3);
  const down = moved.filter((r) => r.gain < 0).sort((a, b) => a.gain - b.gain).slice(0, 3);

  /* ---------- needs you ---------- */
  const b = monthBudgets(month);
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
        sms: { pending: pendingSmsCount() },
      })
    : [];
  const payFrom = accounts.find((a) => a.type === 'bank')?.id ?? null;

  /* ---------- this month so far ---------- */
  const { year, month: m, day } = parts(asOf);
  const monthDays = daysInMonth(year, m);
  const daysLeft = monthDays - day + 1;
  const left = b.budget - s.spending;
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
  const latest: Row[] = listTransactions({
    ...parseTxnFilters({}),
    type: txnFilter === 'all' ? null : txnFilter,
    from: '1900-01-01',
    to: asOf,
    limit: 9,
  }).rows.map((r) => ({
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
    <TransactionDrawerProvider accounts={choices} categories={listCategories()}>
      <InvestmentDrawerProvider
        options={options}
        accounts={choices}
        compounding={await defaultCompounding()}
      >
        <PageHead
          title="Dashboard"
          sub={formatDate(asOf)}
          actions={<AddTransactionButton />}
        />

        <div className="wrap page-body">
          <div className="grid">
            {steps.some((step) => !step.done) && (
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
                  <Link className="linkish" href="/settings">
                    Restore a backup in Settings
                  </Link>
                  .
                </p>
              </Card>
            )}

            <Card
              span={8}
              className={styles.heroCard}
              title="Net worth"
              action={
                <SegmentedLinks
                  label="Net worth period"
                  items={PAGE_PERIODS.map((p) => ({
                    href: dashHref({ period: p.value }),
                    label: p.label,
                    current: p.value === period,
                  }))}
                />
              }
              footer={<MoreLink href="/investments">See investments</MoreLink>}
            >
              <div className={styles.worth}>
                <strong className={styles.worthValue} data-amount>
                  {formatShortINR(netWorth)}
                </strong>
                <span className={`${styles.worthBadge} ${gainClass(worthChange)}`} data-amount>
                  {formatINRSigned(worthChange)}
                </span>
                <span className={styles.worthOver}>over {PERIOD_LABELS[period]}</span>
              </div>
              <WealthBridge
                start={netWorth - worthChange}
                market={market}
                end={netWorth}
                startLabel={formatDay(worthFrom)}
              />
              <LineChart
                mode="netWorth"
                compact
                points={linePoints(worthPoints, seriesCadence(chartFrom, asOf))}
              />
              {rows.length === 0 ? (
                <div className={styles.empty}>
                  <p>Add an investment to see what markets did to your money.</p>
                  <AddInvestmentButton />
                </div>
              ) : up.length + down.length > 0 ? (
                <div className={styles.moved}>
                  <section aria-labelledby="moved-up">
                    <h3 id="moved-up">Rose most</h3>
                    {up.length ? (
                      <Rows rows={up.map(moverRow)} compact />
                    ) : (
                      <p className={styles.none}>Nothing rose.</p>
                    )}
                  </section>
                  <section aria-labelledby="moved-down" className={styles.movedCol}>
                    <h3 id="moved-down">Fell most</h3>
                    {down.length ? (
                      <Rows rows={down.map(moverRow)} compact />
                    ) : (
                      <p className={styles.none}>Nothing fell.</p>
                    )}
                  </section>
                </div>
              ) : (
                <p className={styles.none}>No holding moved over {PERIOD_LABELS[period]}.</p>
              )}
            </Card>

            <div className={`s4 ${styles.railStack}`}>
              <NeedsYou items={attention} payFrom={payFrom} />
              <LiquidityCard
                total={s.bankAndCash}
                accounts={accounts}
                asOf={asOf}
                periodParam={period === DEFAULT_PERIOD ? undefined : period}
              />
            </div>

            <Card
              span={12}
              title={
                <span className={styles.titleRow}>
                  <span>{monthName} so far</span>
                  <Tag tone="neutral">
                    Day {day} of {monthDays}
                  </Tag>
                </span>
              }
              footer={<MoreLink href="/money/budgets">Manage budgets</MoreLink>}
            >
              <dl className={styles.figures}>
                <div className={styles.figureTile}>
                  <dt>Spent</dt>
                  <dd data-amount>{formatINR(s.spending)}</dd>
                  <dd className={styles.figureSub} data-amount>
                    {b.budget ? `of ${formatINR(b.budget)} budget` : 'No budget set'}
                  </dd>
                </div>
                <div className={styles.figureTile}>
                  <dt>{left >= 0 ? 'Left to spend' : 'Over budget'}</dt>
                  <dd className={left < 0 ? 'neg' : undefined} data-amount>
                    {b.budget ? formatINR(Math.abs(left)) : 'No budget set'}
                  </dd>
                  <dd className={styles.figureSub} data-amount>
                    {b.budget && left > 0
                      ? `About ${formatINR(Math.floor(left / daysLeft))} a day for ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}`
                      : `${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left in ${monthName}`}
                  </dd>
                </div>
                <div className={styles.figureTile}>
                  <dt>Earned</dt>
                  <dd data-amount>{formatINR(s.income)}</dd>
                  <dd className={styles.figureSub}>This month</dd>
                </div>
                <div className={styles.figureTile}>
                  <dt className={styles.savedHead}>
                    <span>Saved</span>
                    {s.saved < 0 && topDriver && (
                      <SavedTip name={topDriver.name} spent={topDriver.spent} />
                    )}
                  </dt>
                  <dd className={gainClass(s.saved)} data-amount>
                    {formatINR(s.saved)}
                  </dd>
                  <dd className={styles.figureSub}>
                    {s.savingsRate === null ? (
                      'No income yet'
                    ) : s.saved < 0 ? (
                      <span className={styles.savedNegPill} data-amount>
                        {Math.round(s.savingsRate)}% of income
                      </span>
                    ) : (
                      <span data-amount>{Math.round(s.savingsRate)}% of income</span>
                    )}
                  </dd>
                </div>
              </dl>
              <div className={styles.month}>
                <section aria-labelledby="pace-title">
                  <h3 id="pace-title">Spending pace</h3>
                  <PaceChart
                    thisMonth={dailySpending(month).slice(0, day)}
                    lastMonth={dailySpending(lastMonth)}
                    daysInMonth={monthDays}
                    budget={b.budget}
                    thisLabel={monthName}
                    lastLabel={monthLabel(lastMonth).split(' ')[0]!}
                  />
                </section>
                <section aria-labelledby="closest-title" className={styles.closestCol}>
                  <h3 id="closest-title">Closest to budget</h3>
                  {closest.length ? (
                    <div className={styles.budgets}>
                      {closest.map((r) => (
                        <BudgetBar key={r.id} name={r.name} spent={r.spent} budget={r.budget} />
                      ))}
                    </div>
                  ) : (
                    <div className={styles.empty}>
                      <p>Set a monthly budget to see how spending compares.</p>
                      <ButtonLink href="/money/budgets" variant="secondary">
                        Set budgets
                      </ButtonLink>
                    </div>
                  )}
                </section>
              </div>
            </Card>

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
