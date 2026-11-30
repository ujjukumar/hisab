import Link from 'next/link';
import { Card } from '@/components/Card/Card';
import { Icon } from '@/components/Icon/Icon';
import { Tag } from '@/components/Tag/Tag';
import { PayCardButton } from '@/components/TransactionDrawer/TransactionDrawer';
import type { AttentionItem } from '@/lib/domain/attention';
import styles from './AttentionStrip.module.css';

/**
 * The Dashboard's "Needs you" rail: each thing the owner can put right, with a single
 * unified secondary action pill. A quiet week renders a slim single-row confirmation.
 */
export function NeedsYou({
  items,
  payFrom,
  span,
}: {
  items: AttentionItem[];
  /** The account a card bill is paid from by default: the first bank account. */
  payFrom: number | null;
  span?: 4;
}) {
  return (
    <Card
      title="Needs you"
      action={items.length > 0 ? <Tag tone="neutral">{items.length}</Tag> : undefined}
      span={span}
      className={styles.rail}
    >
      {items.length === 0 ? (
        <p className={styles.quiet}>
          <span className={styles.quietIcon} aria-hidden="true">
            <Icon name="check" />
          </span>
          <span>All caught up</span>
        </p>
      ) : (
        <ul className={styles.list}>
          {items.map((item) => (
            <li key={item.key}>
              <span className={item.tone === 'neg' ? 'neg' : undefined}>{item.text}</span>
              {item.pay ? (
                <PayCardButton
                  cardId={item.pay.accountId}
                  cardName={item.pay.name}
                  fromId={payFrom}
                  amount={item.pay.amount}
                  className={styles.action}
                />
              ) : (
                <Link className={styles.action} href={item.href}>
                  {item.action}
                  <Icon name="chevRight" />
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
