'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { KeyboardEvent } from 'react';
import styles from './Tabs.module.css';

export type Tab = {
  href: string;
  label: string;
  /** A small badge after the label. Hidden at zero. */
  count?: number;
  /** Read after the count by screen readers, e.g. 'waiting for review'. */
  countLabel?: string;
};

/**
 * The underlined tab row at the bottom of a page head. Each tab is a real link.
 * `view` is the smaller uppercase row that switches views inside one section.
 */
export function Tabs({
  tabs,
  label = 'Sections',
  variant = 'page',
}: {
  tabs: Tab[];
  label?: string;
  variant?: 'page' | 'view';
}) {
  const pathname = usePathname();

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const list = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]'));
    const idx = list.indexOf(document.activeElement as HTMLElement);
    if (idx < 0 || list.length === 0) return;
    event.preventDefault();
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? list.length - 1
          : (idx + (event.key === 'ArrowRight' ? 1 : -1) + list.length) % list.length;
    list[next]?.focus();
  }

  return (
    <nav
      className={`${styles.tabs} ${variant === 'view' ? styles.view : ''}`}
      aria-label={label}
      role="tablist"
      onKeyDown={onKeyDown}
    >
      {tabs.map((tab) => {
        const selected = pathname === tab.href;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            role="tab"
            aria-selected={selected}
            aria-current={selected ? 'page' : undefined}
          >
            {tab.label}
            {tab.count ? (
              <span className={styles.count}>
                <span aria-hidden="true">{tab.count}</span>
                <span className="sr-only">
                  {`, ${tab.count}${tab.countLabel ? ` ${tab.countLabel}` : ''}`}
                </span>
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
