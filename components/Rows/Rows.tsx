import Link from 'next/link';
import type { ReactNode } from 'react';
import styles from './Rows.module.css';

export type Row = {
  key: string;
  name: ReactNode;
  /** When set, renders the row name as a clean link without harsh default underlines. */
  href?: string;
  sub?: ReactNode;
  /** A coloured dot before the name, e.g. a category colour. */
  color?: string;
  /** Optional readable category pill before or under the row name. */
  category?: { label: string; color?: string };
  /** Optional status micro-badge beside the name (e.g. 'Due today'). */
  pill?: { label: string; tone?: 'warn' | 'neg' | 'neutral' };
  amount: ReactNode;
  tone?: 'pos' | 'neg' | 'muted' | '';
  /** Renders the amount inside a compact tinted pill badge (used for mover deltas). */
  badge?: boolean;
  /** Draws a rule above the row, for a totals line. */
  total?: boolean;
};

/** The name / amount list used in the account, category and holdings cards. */
export function Rows({ rows, compact = false }: { rows: Row[]; compact?: boolean }) {
  return (
    <ul className={`${styles.rows} ${compact ? styles.compact : ''}`}>
      {rows.map((row) => (
        <li key={row.key} className={row.total ? styles.total : undefined}>
          <span className={styles.main}>
            {row.color && !row.category && (
              <i className="dot" style={{ background: row.color }} aria-hidden="true" />
            )}
            <span className={styles.text}>
              <span className={styles.nameLine}>
                {row.href ? (
                  <Link className={styles.nameLink} href={row.href}>
                    {row.name}
                  </Link>
                ) : (
                  <span className={styles.name}>{row.name}</span>
                )}
                {row.pill && (
                  <span className={`${styles.pill} ${styles[`pill_${row.pill.tone ?? 'neutral'}`]}`}>
                    {row.pill.label}
                  </span>
                )}
              </span>
              {(row.category || row.sub) && (
                <span className={styles.subLine}>
                  {row.category && (
                    <span className={styles.catPill}>
                      {row.category.color && (
                        <i
                          className={styles.catDot}
                          style={{ background: row.category.color }}
                          aria-hidden="true"
                        />
                      )}
                      {row.category.label}
                    </span>
                  )}
                  {row.sub && <span className={styles.sub}>{row.sub}</span>}
                </span>
              )}
            </span>
          </span>
          <span
            className={`${styles.amt} ${row.badge ? styles.amtBadge : ''} ${row.tone ?? ''}`}
            data-amount
          >
            {row.amount}
          </span>
        </li>
      ))}
    </ul>
  );
}
