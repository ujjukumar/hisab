import { formatINR } from '@/lib/domain/format';
import styles from './BudgetBar.module.css';

export type BudgetThreshold = 'normal' | 'warn' | 'danger';

export function budgetThreshold(spent: number, budget: number): BudgetThreshold {
  if (budget <= 0) return spent > 0 ? 'danger' : 'normal';
  const ratio = spent / budget;
  if (ratio >= 0.95) return 'danger';
  if (ratio >= 0.8) return 'warn';
  return 'normal';
}

/** One budget line: name, spent of budget, semantic threshold bar, and remaining/percent badge. */
export function BudgetBar({
  name,
  spent,
  budget,
}: {
  name: string;
  /** Paise. */
  spent: number;
  /** Paise. */
  budget: number;
}) {
  const over = spent > budget;
  const tone = budgetThreshold(spent, budget);
  const pct = budget > 0 ? (spent / budget) * 100 : spent > 0 ? 100 : 0;
  const remaining = budget - spent;
  const tagText = over
    ? `${formatINR(spent - budget)} over`
    : tone !== 'normal' && remaining >= 0
      ? `${formatINR(remaining)} left`
      : `${Math.round(pct)}%`;

  return (
    <div className={styles.budget}>
      <div className={styles.top}>
        <span className={styles.name}>{name}</span>
        <span className={styles.meta}>
          <span className={`${styles.amt} ${over ? styles.over : ''}`} data-amount>
            <b>{formatINR(spent)}</b> of {formatINR(budget)}
          </span>
          <span
            className={`${styles.badge} ${styles[`badge_${tone}`]}`}
            title={`${pct.toFixed(1)}% of budget used`}
            data-amount
          >
            {tagText}
          </span>
        </span>
      </div>
      <Bar spent={spent} budget={budget} />
    </div>
  );
}

/** Just the bar. It is decorative, so callers must show the figures as text too. */
export function Bar({ spent, budget }: { spent: number; budget: number }) {
  const width = budget > 0 ? Math.min(100, (spent / budget) * 100) : spent > 0 ? 100 : 0;
  const tone = budgetThreshold(spent, budget);
  return (
    <div className={`${styles.bar} ${styles[`bar_${tone}`]}`} aria-hidden="true">
      <i style={{ width: `${width}%` }} />
    </div>
  );
}
