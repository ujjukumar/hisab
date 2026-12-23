'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useId, useRef, useState, useTransition } from 'react';
import { Button } from '@/components/Button/Button';
import { Icon } from '@/components/Icon/Icon';
import { PriceJobProgress } from '@/components/Prices/Prices';
import { PrivacyToggle } from '@/components/PrivacyToggle/PrivacyToggle';
import { ThemeToggle, type Theme } from '@/components/ThemeToggle/ThemeToggle';
import { useToast } from '@/components/Toast/Toast';
import { logoutAction } from '@/lib/actions/auth';
import { switchProfileAction } from '@/lib/actions/profiles';
import styles from './TopBar.module.css';

export type TopBarUser = {
  displayName: string;
  username: string;
  role: 'admin' | 'member';
};

export type TopBarProfile = {
  id: number;
  name: string;
  avatarColor: string;
  isDefault: boolean;
  role: 'owner' | 'editor' | 'viewer';
};

const NAV = [
  { href: '/', label: 'Dashboard' },
  { href: '/money', label: 'Money' },
  { href: '/investments', label: 'Investments' },
  { href: '/reports', label: 'Reports' },
  { href: '/settings', label: 'Settings' },
  { href: '/site-map', label: 'Site map' },
];

const ROLE_LABELS: Record<TopBarProfile['role'], string> = {
  owner: 'Owner',
  editor: 'Editor',
  viewer: 'View-only',
};

function isCurrent(pathname: string, href: string): boolean {
  return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}

function initialOf(name: string): string {
  return name.trim().charAt(0).toUpperCase() || 'H';
}

export function TopBar({
  sampleData = false,
  theme,
  user,
  profiles,
  activeProfile,
}: {
  sampleData?: boolean;
  theme: Theme | null;
  user: TopBarUser;
  profiles: TopBarProfile[];
  activeProfile: TopBarProfile | null;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const toast = useToast();
  const infoId = useId();
  const avatarRef = useRef<HTMLButtonElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [fallbackPos, setFallbackPos] = useState<{ top: number; left: number } | undefined>();
  const [switching, startSwitch] = useTransition();

  function placeFallback() {
    if (typeof CSS !== 'undefined' && CSS.supports?.('position-area', 'block-end')) {
      setFallbackPos(undefined);
      return;
    }
    const rect = avatarRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 284;
    setFallbackPos({
      top: rect.bottom + 8,
      left: Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width)),
    });
  }

  function closePopover() {
    popRef.current?.hidePopover?.();
  }

  function handleSwitch(targetId: number) {
    if (switching) {
      closePopover();
      return;
    }
    if (!isFamilyView && targetId === activeProfile?.id) {
      closePopover();
      return;
    }
    if (isFamilyView && targetId === activeProfile?.id) {
      closePopover();
      router.push('/');
      return;
    }
    startSwitch(async () => {
      const result = await switchProfileAction(targetId);
      closePopover();
      if (!result.ok) {
        toast(result.message);
        return;
      }
      if (isFamilyView || pathname === '/no-profile') {
        router.push('/');
      } else if (/^\/investments\/\d+/.test(pathname)) {
        router.push('/investments');
      } else {
        router.refresh();
      }
    });
  }

  const isFamilyView = pathname === '/family' || pathname.startsWith('/family/');
  const canShowFamily = profiles.length >= 2;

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
                className={styles.profileBtn}
                popoverTarget={infoId}
                aria-expanded={infoOpen}
                aria-label={`Profile menu: ${isFamilyView ? 'All family' : activeProfile ? activeProfile.name : 'No profile'}`}
                title={`${isFamilyView ? 'All family' : activeProfile ? activeProfile.name : 'No profile'} · ${user.displayName}`}
                onClick={placeFallback}
              >
                {isFamilyView ? (
                  <span className={styles.familyDots} aria-hidden="true">
                    <span style={{ background: `var(--${profiles[0]?.avatarColor ?? 'c1'})` }} />
                    <span style={{ background: `var(--${profiles[1]?.avatarColor ?? 'c2'})` }} />
                  </span>
                ) : (
                  <span
                    className={styles.profileDot}
                    style={{ background: `var(--${activeProfile?.avatarColor ?? 'c1'})` }}
                    aria-hidden="true"
                  >
                    {initialOf(activeProfile?.name ?? user.displayName)}
                  </span>
                )}
                <span className={styles.profileName}>
                  {isFamilyView ? 'All family' : activeProfile ? activeProfile.name : 'No profile'}
                </span>
                {(isFamilyView || activeProfile?.role === 'viewer') && (
                  <span className={styles.viewTag}>{isFamilyView ? 'Read-only' : 'View-only'}</span>
                )}
                <Icon name="chevDown" className={styles.profileChev} />
              </button>
              <div
                ref={popRef}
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
                <div className={styles.popSection}>
                  <span className={styles.popEyebrow}>Profiles</span>
                  {profiles.length > 0 ? (
                    <ul className={styles.profileList}>
                      {canShowFamily && (
                        <li>
                          <Link
                            href="/family"
                            className={`${styles.profileOption} ${isFamilyView ? styles.profileOptionActive : ''}`}
                            aria-current={isFamilyView ? 'true' : undefined}
                            onClick={closePopover}
                          >
                            <span className={styles.familyDots} aria-hidden="true">
                              <span style={{ background: `var(--${profiles[0]?.avatarColor ?? 'c1'})` }} />
                              <span style={{ background: `var(--${profiles[1]?.avatarColor ?? 'c2'})` }} />
                            </span>
                            <span className={styles.profileOptionText}>
                              <span className={styles.profileOptionName}>All family</span>
                              <span className={styles.profileOptionRole}>
                                {profiles.length} profiles · Read-only
                              </span>
                            </span>
                            {isFamilyView && <Icon name="check" className={styles.profileCheck} />}
                          </Link>
                        </li>
                      )}
                      {profiles.map((p) => {
                        const isActive = !isFamilyView && p.id === activeProfile?.id;
                        return (
                          <li key={p.id}>
                            <button
                              type="button"
                              className={`${styles.profileOption} ${isActive ? styles.profileOptionActive : ''}`}
                              aria-current={isActive ? 'true' : undefined}
                              disabled={switching}
                              onClick={() => handleSwitch(p.id)}
                            >
                              <span
                                className={styles.profileDot}
                                style={{ background: `var(--${p.avatarColor})` }}
                                aria-hidden="true"
                              >
                                {initialOf(p.name)}
                              </span>
                              <span className={styles.profileOptionText}>
                                <span className={styles.profileOptionName}>{p.name}</span>
                                {user.role === 'member' && (
                                  <span className={styles.profileOptionRole}>
                                    {ROLE_LABELS[p.role]}
                                  </span>
                                )}
                              </span>
                              {isActive && <Icon name="check" className={styles.profileCheck} />}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : (
                    <p className={styles.popEmpty}>No profiles assigned yet.</p>
                  )}
                  {user.role === 'admin' && (
                    <Link
                      className={styles.popLink}
                      href="/settings#profiles"
                      onClick={closePopover}
                    >
                      Manage profiles &amp; family
                    </Link>
                  )}
                </div>

                <div className={styles.popFooter}>
                  <div className={styles.popHeader}>
                    <strong>{user.displayName}</strong>
                    <span className={styles.popRole}>
                      {user.role === 'admin' ? 'Admin' : 'Member'}
                    </span>
                  </div>
                  <p className={styles.popMeta}>
                    @{user.username}
                    {sampleData ? ' · Sample data active' : ''}
                  </p>
                  <div className={styles.popActions}>
                    <Link
                      className={styles.popLink}
                      href="/settings#account-security"
                      onClick={closePopover}
                    >
                      Account &amp; security
                    </Link>
                    <form action={logoutAction}>
                      <Button type="submit" variant="secondary">
                        Sign out
                      </Button>
                    </form>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
        {isFamilyView && canShowFamily ? (
          <div className={styles.viewerBar} role="status">
            <div className="wrap">
              Viewing <strong>All family</strong> ({profiles.length} accessible profiles) in
              read-only mode
            </div>
          </div>
        ) : activeProfile?.role === 'viewer' ? (
          <div className={styles.viewerBar} role="status">
            <div className="wrap">
              Viewing <strong>{activeProfile.name}</strong> in read-only mode
            </div>
          </div>
        ) : null}
        <PriceJobProgress />
      </div>
    </header>
  );
}
