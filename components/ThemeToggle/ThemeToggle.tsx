'use client';

import { useEffect, useId, useRef, useState, useSyncExternalStore, type KeyboardEvent } from 'react';
import { Icon, type IconName } from '@/components/Icon/Icon';
import styles from './ThemeToggle.module.css';

export type Theme = 'light' | 'dark';
export type ThemeChoice = 'system' | Theme;

const STORAGE_KEY = 'hisaab-theme';
const THEME_EVENT = 'hisaab-theme-change';

function readStoredTheme(): Theme | null {
  try {
    const val = localStorage.getItem(STORAGE_KEY);
    return val === 'light' || val === 'dark' ? val : null;
  } catch {
    return null;
  }
}

function writeThemeCookie(choice: ThemeChoice) {
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  if (choice === 'system') {
    document.cookie = `${STORAGE_KEY}=; Path=/; Max-Age=0; SameSite=Lax${secure}`;
  } else {
    document.cookie = `${STORAGE_KEY}=${choice}; Path=/; Max-Age=31536000; SameSite=Lax${secure}`;
  }
}

function applyDocumentTheme(choice: ThemeChoice) {
  const meta = document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
  if (meta) meta.content = choice === 'system' ? 'light dark' : choice;
  if (choice === 'system') {
    delete document.documentElement.dataset.theme;
  } else {
    document.documentElement.dataset.theme = choice;
  }
}

function subscribeTheme(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY) return;
    const next: ThemeChoice =
      event.newValue === 'light' || event.newValue === 'dark' ? event.newValue : 'system';
    applyDocumentTheme(next);
    writeThemeCookie(next);
    onChange();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(THEME_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(THEME_EVENT, onChange);
  };
}

function getThemeSnapshot(): ThemeChoice {
  const stored = readStoredTheme();
  if (stored) return stored;
  const dom = document.documentElement.dataset.theme;
  return dom === 'light' || dom === 'dark' ? dom : 'system';
}

function subscribeSystemScheme(onChange: () => void) {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  mq.addEventListener('change', onChange);
  return () => mq.removeEventListener('change', onChange);
}

function getSystemSchemeSnapshot(): Theme {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

const OPTIONS: readonly { value: ThemeChoice; label: string; icon: IconName }[] = [
  { value: 'system', label: 'System', icon: 'monitor' },
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'dark', label: 'Dark', icon: 'moon' },
];

export function ThemeToggle({ initialTheme }: { initialTheme: Theme | null }) {
  const menuId = useId();
  const triggerId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);

  const choice = useSyncExternalStore<ThemeChoice>(
    subscribeTheme,
    getThemeSnapshot,
    () => initialTheme ?? 'system',
  );
  const systemScheme = useSyncExternalStore<Theme>(
    subscribeSystemScheme,
    getSystemSchemeSnapshot,
    () => 'light',
  );

  const [open, setOpen] = useState(false);
  const [fallbackPos, setFallbackPos] = useState<{ top: number; left: number } | undefined>();

  // Migrate an existing SSR cookie once so cross-tab storage sees the initial override.
  useEffect(() => {
    if (initialTheme && !readStoredTheme()) {
      try {
        localStorage.setItem(STORAGE_KEY, initialTheme);
      } catch {
        // Ignore storage errors (private browsing / blocked storage).
      }
    }
  }, [initialTheme]);

  function selectTheme(next: ThemeChoice) {
    applyDocumentTheme(next);
    writeThemeCookie(next);
    try {
      if (next === 'system') localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, next);
    } catch {
      // Theme still applies to current tab via meta + data-theme.
    }
    window.dispatchEvent(new Event(THEME_EVENT));
    popoverRef.current?.hidePopover?.();
    triggerRef.current?.focus();
  }

  function updateFallbackPosition() {
    if (typeof CSS !== 'undefined' && CSS.supports?.('position-area', 'block-end')) {
      setFallbackPos(undefined);
      return;
    }
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 216;
    setFallbackPos({
      top: rect.bottom + 8,
      left: Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width)),
    });
  }

  function onGroupKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (
      event.key !== 'ArrowDown' &&
      event.key !== 'ArrowUp' &&
      event.key !== 'Home' &&
      event.key !== 'End'
    ) {
      return;
    }
    const radios = [...(popoverRef.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? [])];
    if (!radios.length) return;
    event.preventDefault();
    const index = radios.indexOf(document.activeElement as HTMLButtonElement);
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? radios.length - 1
          : event.key === 'ArrowDown'
            ? (index + 1) % radios.length
            : (index - 1 + radios.length) % radios.length;
    radios[nextIndex]?.focus();
  }

  const activeIcon: IconName =
    choice === 'dark' ? 'moon' : choice === 'light' ? 'sun' : 'monitor';
  const currentLabel =
    choice === 'system'
      ? `Theme: System (${systemScheme})`
      : `Theme: ${choice === 'dark' ? 'Dark' : 'Light'}`;

  return (
    <div className={styles.wrap}>
      <button
        ref={triggerRef}
        id={triggerId}
        type="button"
        className={styles.button}
        popoverTarget={menuId}
        aria-expanded={open}
        aria-label={`${currentLabel}. Change colour theme`}
        title={currentLabel}
        onClick={updateFallbackPosition}
      >
        <Icon name={activeIcon} />
      </button>

      <div
        ref={popoverRef}
        id={menuId}
        popover="auto"
        className={styles.panel}
        style={fallbackPos}
        onToggle={(event) => {
          const nextOpen = event.newState === 'open';
          setOpen(nextOpen);
          if (nextOpen) {
            updateFallbackPosition();
            const checked = popoverRef.current?.querySelector<HTMLButtonElement>(
              '[role="radio"][aria-checked="true"]',
            );
            checked?.focus({ preventScroll: true });
          }
        }}
      >
        <div
          className={styles.group}
          role="radiogroup"
          aria-labelledby={triggerId}
          onKeyDown={onGroupKeyDown}
        >
          {OPTIONS.map((opt) => {
            const selected = choice === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={selected}
                className={styles.option}
                onClick={() => selectTheme(opt.value)}
              >
                <Icon name={opt.icon} />
                <span className={styles.optLabel}>
                  <span>{opt.label}</span>
                  {opt.value === 'system' && (
                    <span className={styles.optSub}>Currently {systemScheme}</span>
                  )}
                </span>
                {selected && <Icon name="check" className={styles.check} />}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
