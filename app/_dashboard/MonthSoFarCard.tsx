import { BudgetBar } from '@/components/BudgetBar/BudgetBar';
import { ButtonLink } from '@/components/Button/Button';
import { Card, MoreLink } from '@/components/Card/Card';
import { PaceChart } from '@/components/charts/PaceChart';
import { SavedTip } from '@/components/SavedTip/SavedTip';
import { Tag } from '@/components/Tag/Tag';
import { monthLabel, type IsoMonth } from '@/lib/domain/dates';
import { formatINR, gainClass } from '@/lib/domain/format';
import type { Paise } from '@/lib/domain/money';
import styles from '../page.module.css';

type BudgetRow = { id: number; name: string; spent: Paise; budget: Paise };

export function MonthSoFarCard({
  lastMonth,
  monthName,
  day,
  monthDays,
  daysLeft,
  spending,
  income,
  saved,
  savingsRate,
  budget,
  closest,
  topDriver,
  thisMonthDaily,
  lastMonthDaily,
}: {
  lastMonth: IsoMonth;
  monthName: string;
  day: number;
  monthDays: number;
  daysLeft: number;
  spending: Paise;
  income: Paise;
  saved: Paise;
  savingsRate: number | null;
  budget: Paise;
  closest: BudgetRow[];
  topDriver?: { name: string; spent: Paise };
  thisMonthDaily: number[];
  lastMonthDaily: number[];
}) {
  const left = budget - spending;
  return (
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
          <dd data-amount>{formatINR(spending)}</dd>
          <dd className={styles.figureSub} data-amount>
            {budget ? `of ${formatINR(budget)} budget` : 'No budget set'}
          </dd>
        </div>
        <div className={styles.figureTile}>
          <dt>{left >= 0 ? 'Left to spend' : 'Over budget'}</dt>
          <dd className={left < 0 ? 'neg' : undefined} data-amount>
            {budget ? formatINR(Math.abs(left)) : 'No budget set'}
          </dd>
          <dd className={styles.figureSub} data-amount>
            {budget && left > 0
              ? `About ${formatINR(Math.floor(left / daysLeft))} a day for ${daysLeft} ${daysLeft === 1 ? 'day' : 'days'}`
              : `${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left in ${monthName}`}
          </dd>
        </div>
        <div className={styles.figureTile}>
          <dt>Earned</dt>
          <dd data-amount>{formatINR(income)}</dd>
          <dd className={styles.figureSub}>This month</dd>
        </div>
        <div className={styles.figureTile}>
          <dt className={styles.savedHead}>
            <span>Saved</span>
            {saved < 0 && topDriver && <SavedTip name={topDriver.name} spent={topDriver.spent} />}
          </dt>
          <dd className={gainClass(saved)} data-amount>
            {formatINR(saved)}
          </dd>
          <dd className={styles.figureSub}>
            {savingsRate === null ? (
              'No income yet'
            ) : saved < 0 ? (
              <span className={styles.savedNegPill} data-amount>
                {Math.round(savingsRate)}% of income
              </span>
            ) : (
              <span data-amount>{Math.round(savingsRate)}% of income</span>
            )}
          </dd>
        </div>
      </dl>
      <div className={styles.month}>
        <section aria-labelledby="pace-title">
          <h3 id="pace-title">Spending pace</h3>
          <PaceChart
            thisMonth={thisMonthDaily}
            lastMonth={lastMonthDaily}
            daysInMonth={monthDays}
            budget={budget}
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
  );
}
