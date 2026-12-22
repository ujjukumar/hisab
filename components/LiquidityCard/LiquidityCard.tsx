import Link from 'next/link';
import { Card, MoreLink } from '@/components/Card/Card';
import { CARD_DUE_DAYS, nextDueDate } from '@/lib/domain/attention';
import { daysBetween, type IsoDate } from '@/lib/domain/dates';
import { formatDay, formatINR } from '@/lib/domain/format';
import type { Paise } from '@/lib/domain/money';
import type { AccountRow } from '@/lib/queries/money';
import styles from './LiquidityCard.module.css';

type BucketKey = 'bank' | 'wallet' | 'card';

/**
 * Right-rail Cash & credit snapshot: surfaces net liquid cash after card dues,
 * a stacked composition bar, and clickable bucket links into Accounts & cards.
 */
export function LiquidityCard({
  total,
  accounts,
  asOf,
  periodParam,
}: {
  total: Paise;
  accounts: Pick<AccountRow, 'id' | 'name' | 'type' | 'balance' | 'balanceInr' | 'dueDay'>[];
  asOf: IsoDate;
  periodParam?: string;
}) {
  const banks = accounts.filter((a) => a.type === 'bank');
  const deposits = accounts.filter(
    (a) => a.type === 'cash' || a.type === 'wallet' || a.type === 'other',
  );
  const cards = accounts.filter((a) => a.type === 'card');

  const bankSum = banks.reduce((sum, a) => sum + a.balanceInr, 0);
  const depositSum = deposits.reduce((sum, a) => sum + a.balanceInr, 0);
  const cardSum = cards.reduce((sum, a) => sum + a.balanceInr, 0);

  // Check if any card with a balance owed is due today or within the reminder window.
  const upcomingCards = cards
    .filter((a) => a.dueDay && a.balanceInr < 0)
    .map((a) => {
      const due = nextDueDate(asOf, a.dueDay!);
      return { balance: -a.balanceInr, due, days: daysBetween(asOf, due) };
    })
    .filter((c) => c.days <= CARD_DUE_DAYS)
    .sort((a, b) => a.days - b.days);

  const dueTodaySum = upcomingCards
    .filter((c) => c.days === 0)
    .reduce((sum, c) => sum + c.balance, 0);
  const nextCard = upcomingCards[0];
  const cardBadge =
    dueTodaySum > 0
      ? `${formatINR(dueTodaySum)} due today`
      : nextCard
        ? `Due ${formatDay(nextCard.due)}`
        : null;

  const positiveBank = Math.max(0, bankSum);
  const positiveDeposit = Math.max(0, depositSum);
  const cardDebt = Math.max(0, -cardSum);
  const barBase = positiveBank + positiveDeposit + cardDebt;
  const pct = (v: number) => (barBase > 0 ? `${(v / barBase) * 100}%` : '0%');

  const bucketHref = (acct: BucketKey) => {
    const q = new URLSearchParams();
    if (periodParam) q.set('period', periodParam);
    q.set('acct', acct);
    return `/?${q.toString()}#accounts-cards`;
  };

  const rows: {
    key: BucketKey;
    label: string;
    count: number;
    amount: Paise;
    dotClass: string | undefined;
    badge?: string | null;
  }[] = [
    {
      key: 'bank',
      label: 'Banks',
      count: banks.length,
      amount: bankSum,
      dotClass: styles.dotBank,
    },
    {
      key: 'wallet',
      label: 'Deposits & wallets',
      count: deposits.length,
      amount: depositSum,
      dotClass: styles.dotDeposit,
    },
    {
      key: 'card',
      label: 'Card dues',
      count: cards.length,
      amount: cardSum,
      dotClass: styles.dotCard,
      badge: cardBadge,
    },
  ];

  return (
    <Card
      title="Cash & credit"
      sub="Total after card bills"
      className={styles.card}
      footer={<MoreLink href="/money/accounts">Manage accounts</MoreLink>}
    >
      <p className={styles.hero} data-amount>
        {formatINR(total)}
      </p>

      {barBase > 0 && (
        <div className={styles.bar} aria-hidden="true">
          {positiveBank > 0 && (
            <span className={styles.segBank} style={{ width: pct(positiveBank) }} />
          )}
          {positiveDeposit > 0 && (
            <span className={styles.segDeposit} style={{ width: pct(positiveDeposit) }} />
          )}
          {cardDebt > 0 && <span className={styles.segCard} style={{ width: pct(cardDebt) }} />}
        </div>
      )}

      <ul className={styles.list}>
        {rows.map((r) => (
          <li key={r.key}>
            <Link className={styles.rowLink} href={bucketHref(r.key)}>
              <span className={styles.left}>
                <i className={`${styles.dot} ${r.dotClass}`} aria-hidden="true" />
                <span className={styles.name}>
                  {r.label}
                  {r.count > 0 && <span className={styles.count}> ({r.count})</span>}
                </span>
                {r.badge && <span className={styles.duePill}>{r.badge}</span>}
              </span>
              <span
                className={`${styles.amt} ${r.key === 'card' && r.amount < 0 ? 'muted' : ''}`}
                data-amount
              >
                {formatINR(r.amount)}
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
