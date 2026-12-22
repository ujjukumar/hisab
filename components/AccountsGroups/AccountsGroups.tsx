import { Rows, type Row } from '@/components/Rows/Rows';
import { CARD_DUE_DAYS, nextDueDate } from '@/lib/domain/attention';
import { daysBetween, type IsoDate } from '@/lib/domain/dates';
import { formatDay, formatINR, formatUSD } from '@/lib/domain/format';
import type { Paise } from '@/lib/domain/money';
import type { AccountRow } from '@/lib/queries/money';
import { ACCOUNT_TYPE_LABELS } from '@/lib/validation/money';
import styles from './AccountsGroups.module.css';

export type AccountFilter = 'all' | 'bank' | 'card' | 'wallet';

const DUST_PAISE = 10_000; // ₹100.00

const TYPE_STEMS: Record<AccountRow['type'], string> = {
  bank: 'bank',
  card: 'credit card',
  cash: 'cash',
  wallet: 'wallet',
  other: 'other',
};

function isRedundantType(type: AccountRow['type'], name: string, groupLabel?: string): boolean {
  const stem = TYPE_STEMS[type];
  if (name.toLowerCase().includes(stem)) return true;
  return groupLabel ? groupLabel.toLowerCase().includes(stem) : false;
}

function toAccountRow(a: AccountRow, asOf: IsoDate, groupLabel?: string): Row {
  let pill: Row['pill'];
  const redundant = isRedundantType(a.type, a.name, groupLabel);
  let sub: string | undefined = redundant ? undefined : ACCOUNT_TYPE_LABELS[a.type];
  if (a.type === 'card' && a.dueDay) {
    const due = nextDueDate(asOf, a.dueDay);
    const days = daysBetween(asOf, due);
    if (a.balanceInr < 0 && days <= CARD_DUE_DAYS) {
      pill = {
        label: days === 0 ? 'Due today' : days === 1 ? 'Due tomorrow' : `Due ${formatDay(due)}`,
        tone: 'warn',
      };
    } else {
      sub = redundant
        ? `Bill due ${formatDay(due)}`
        : `${ACCOUNT_TYPE_LABELS[a.type]}, bill due ${formatDay(due)}`;
    }
  }
  return {
    key: String(a.id),
    name: a.name,
    sub,
    pill,
    amount: a.currency === 'USD' ? formatUSD(a.balance / 100) : formatINR(a.balanceInr),
    tone: a.balanceInr < 0 && a.type !== 'card' ? 'neg' : a.type === 'card' && a.balanceInr < 0 ? 'muted' : '',
  };
}

/**
 * Grouped collapsible account sections using native `<details>` + `<summary>`
 * (without headings inside `<summary>` so AT exposes button semantics cleanly).
 */
export function AccountsGroups({
  accounts,
  filter,
  asOf,
  totalAfterBills,
  hasCards,
}: {
  accounts: AccountRow[];
  filter: AccountFilter;
  asOf: IsoDate;
  totalAfterBills: Paise;
  hasCards: boolean;
}) {
  const matchesFilter = (a: AccountRow) => {
    if (filter === 'all') return true;
    if (filter === 'bank') return a.type === 'bank';
    if (filter === 'card') return a.type === 'card';
    return a.type === 'cash' || a.type === 'wallet' || a.type === 'other';
  };

  const filtered = accounts.filter(matchesFilter);
  const isDust = (a: AccountRow) => a.type !== 'card' && Math.abs(a.balanceInr) <= DUST_PAISE;

  const dust = filter === 'all' ? filtered.filter(isDust) : [];
  const active = filter === 'all' ? filtered.filter((a) => !isDust(a)) : filtered;

  const groups = [
    {
      key: 'bank',
      label: 'Banks',
      items: active.filter((a) => a.type === 'bank'),
    },
    {
      key: 'card',
      label: 'Credit cards',
      items: active.filter((a) => a.type === 'card'),
    },
    {
      key: 'wallet',
      label: 'Deposits & wallets',
      items: active.filter((a) => a.type === 'cash' || a.type === 'wallet' || a.type === 'other'),
    },
  ].filter((g) => g.items.length > 0);

  if (filtered.length === 0) {
    return <p className={styles.empty}>No accounts in this view.</p>;
  }

  const dustTotal = dust.reduce((sum, a) => sum + a.balanceInr, 0);
  const filteredTotal = filtered.reduce((sum, a) => sum + a.balanceInr, 0);

  return (
    <div className={styles.wrap}>
      {groups.map((g) => {
        const subtotal = g.items.reduce((sum, a) => sum + a.balanceInr, 0);
        return (
          <details key={g.key} className={styles.group} open>
            <summary className={styles.summary}>
              <span className={styles.summaryLabel}>
                <span>{g.label}</span>
                <span className={styles.count}>({g.items.length})</span>
              </span>
              <span className={styles.subtotal} data-amount>
                {formatINR(subtotal)}
              </span>
            </summary>
            <div className={styles.content}>
              <Rows rows={g.items.map((a) => toAccountRow(a, asOf, g.label))} compact />
            </div>
          </details>
        );
      })}

      {dust.length > 0 && (
        <details className={`${styles.group} ${styles.dust}`}>
          <summary className={styles.summary}>
            <span className={styles.summaryLabel}>
              <span>
                {dust.length} low-balance {dust.length === 1 ? 'account' : 'accounts'}
              </span>
            </span>
            <span className={styles.subtotal} data-amount>
              {formatINR(dustTotal)}
            </span>
          </summary>
          <div className={styles.content}>
            <Rows
              rows={dust.map((a) => toAccountRow(a, asOf, 'low-balance accounts'))}
              compact
            />
          </div>
        </details>
      )}

      <div className={styles.totalRow}>
        <span>{filter === 'all' ? (hasCards ? 'Total after card bills' : 'Total') : 'Subtotal'}</span>
        <span data-amount>{formatINR(filter === 'all' ? totalAfterBills : filteredTotal)}</span>
      </div>
    </div>
  );
}
