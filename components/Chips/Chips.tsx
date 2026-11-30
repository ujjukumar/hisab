'use client';

import Link from 'next/link';
import { useEffect, useRef, type KeyboardEvent } from 'react';
import styles from './Chips.module.css';

export type Chip<T extends string> = { value: T; label: string };

/** A small toggle group, used for chart ranges like 6M / 1Y. */
export function Chips<T extends string>({
  items,
  value,
  onChange,
  label,
}: {
  items: Chip<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
}) {
  return (
    <div className={styles.chips} role="group" aria-label={label}>
      {items.map((item) => (
        <button
          key={item.value}
          type="button"
          aria-pressed={item.value === value}
          onClick={() => onChange(item.value)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

/** The same chips as links, for filters kept in the URL. A count follows the label when given. */
export function ChipLinks({
  items,
  label,
}: {
  items: { href: string; label: string; count?: number; current: boolean }[];
  label: string;
}) {
  return (
    <nav className={`${styles.chips} ${styles.links}`} aria-label={label}>
      {items.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          aria-current={item.current ? 'true' : undefined}
          scroll={false}
        >
          {item.label}
          {item.count !== undefined && <span className={styles.count}>{item.count}</span>}
        </Link>
      ))}
    </nav>
  );
}

/**
 * Compact segmented link toolbar (e.g. 1D 1W 1M 3M 1Y) with roving tabindex
 * fallback when native `focusgroup` is unsupported, and CSS Anchor Positioning thumb.
 */
export function SegmentedLinks({
  items,
  label,
}: {
  items: { href: string; label: string; current: boolean }[];
  label: string;
}) {
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const bar = barRef.current;
    if (!bar || 'focusGroup' in HTMLElement.prototype) return;

    const links = [...bar.querySelectorAll<HTMLAnchorElement>('a')];
    const currentIdx = Math.max(
      0,
      links.findIndex((el) => el.getAttribute('aria-current') === 'true'),
    );
    links.forEach((el, i) => {
      el.tabIndex = i === currentIdx ? 0 : -1;
    });

    const onFocusIn = (event: FocusEvent) => {
      const target = event.target;
      if (!(target instanceof HTMLAnchorElement) || !links.includes(target)) return;
      links.forEach((el) => {
        el.tabIndex = el === target ? 0 : -1;
      });
    };
    bar.addEventListener('focusin', onFocusIn);
    return () => bar.removeEventListener('focusin', onFocusIn);
  }, [items]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if ('focusGroup' in HTMLElement.prototype) return;
    const bar = barRef.current;
    if (!bar) return;
    if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return;

    const links = [...bar.querySelectorAll<HTMLAnchorElement>('a')];
    if (!links.length) return;
    const current = links.indexOf(document.activeElement as HTMLAnchorElement);
    if (current < 0) return;

    const rtl = getComputedStyle(bar).direction === 'rtl';
    let next = current;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = links.length - 1;
    else {
      const dir = (event.key === 'ArrowRight' ? 1 : -1) * (rtl ? -1 : 1);
      next = (current + dir + links.length) % links.length;
    }

    event.preventDefault();
    links.forEach((el, i) => {
      el.tabIndex = i === next ? 0 : -1;
    });
    links[next]?.focus();
  }

  return (
    <div
      ref={barRef}
      className={styles.segLinks}
      role="toolbar"
      aria-label={label}
      onKeyDown={onKeyDown}
      {...({ focusgroup: 'toolbar wrap' } as Record<string, string>)}
    >
      {items.map((item) => (
        <Link
          key={item.href}
          href={item.href}
          aria-current={item.current ? 'true' : undefined}
          scroll={false}
        >
          <span>{item.label}</span>
        </Link>
      ))}
    </div>
  );
}
