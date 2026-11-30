'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useId, useRef, useState } from 'react';
import { Icon } from '@/components/Icon/Icon';
import { PriceJobProgress } from '@/components/Prices/Prices';
import { PrivacyToggle } from '@/components/PrivacyToggle/PrivacyToggle';
import { ThemeToggle, type Theme } from '@/components/ThemeToggle/ThemeToggle';
import styles from './TopBar.module.css';

const NAV = [
  { href: '/', label: 'Dashboard' },
  { href: '/money', label: 'Money' },
  { href: '/investments', label: 'Investments' },
  { href: '/reports', label: 'Reports' },
  { href: '/tax', label: 'Tax' },
  { href: '/settings', label: 'Settings' },
];

function isCurrent(pathname: string, href: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}

export function TopBar({ sampleData = false, theme }: { sampleData?: boolean; theme: Theme | null }) {
  const pathname = usePathname();
  const infoId = useId();
  const avatarRef = useRef<HTMLButtonElement>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [fallbackPos, setFallbackPos] = useState<{ top: number; left: number } | undefined>();

  function placeFallback() {
    if (typeof CSS !== 'undefined' && CSS.supports?.('position-area', 'block-end')) {
      setFallbackPos(undefined);
      return;
    }
    const rect = avatarRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 236;
    setFallbackPos({
      top: rect.bottom + 8,
      left: Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width)),
    });
  }

  return (
    <header className={styles.topbar}>
      <div className={styles.barSurface}>
        <div className={`wrap ${styles.inner}`}>
          <Link className={styles.brand} href="/" aria-label="Hisaab, go to dashboard">
            hisaab
            <i aria-hidden="true" />
          </Link>
          <nav className={styles.nav} aria-label="Main">
            {NAV.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                aria-current={isCurrent(pathname, item.href) ? 'page' : undefined}
              >
                {item.label}
              </Link>
            ))}
          </nav>
          <div className={styles.actions}>
            <PrivacyToggle />
            <ThemeToggle initialTheme={theme} />
            {sampleData && <span className={styles.pill}>Sample data</span>}
            <div className={styles.utilityWrap}>
              <button
                ref={avatarRef}
                type="button"
                className={styles.avatar}
                popoverTarget={infoId}
                aria-expanded={infoOpen}
                aria-label="Local ledger status"
                title="Local ledger status"
                onClick={placeFallback}
              >
                <Icon name="user" />
              </button>
              <div
                id={infoId}
                popover="auto"
                className={styles.infoPop}
                style={fallbackPos}
                onToggle={(event) => {
                  const nextOpen = event.newState === 'open';
                  setInfoOpen(nextOpen);
                  if (nextOpen) placeFallback();
                }}
              >
                <strong>Local ledger</strong>
                <p>
                  Everything stays on this device in one SQLite database.
                  {sampleData ? ' Sample data mode is currently active.' : ''}
                </p>
              </div>
            </div>
          </div>
        </div>
        <PriceJobProgress />
      </div>
    </header>
  );
}
