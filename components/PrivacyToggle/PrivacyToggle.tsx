'use client';

import { useSyncExternalStore } from 'react';
import { Icon } from '@/components/Icon/Icon';
import styles from './PrivacyToggle.module.css';

const STORAGE_KEY = 'hisaab-privacy';
const PRIVACY_EVENT = 'hisaab-privacy-change';

function subscribe(onChange: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY) return;
    applyPrivacy(event.newValue === 'masked');
    onChange();
  };
  window.addEventListener('storage', onStorage);
  window.addEventListener(PRIVACY_EVENT, onChange);
  return () => {
    window.removeEventListener('storage', onStorage);
    window.removeEventListener(PRIVACY_EVENT, onChange);
  };
}

function getSnapshot(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'masked';
  } catch {
    return document.documentElement.dataset.privacy === 'masked';
  }
}

function applyPrivacy(masked: boolean) {
  if (masked) document.documentElement.dataset.privacy = 'masked';
  else delete document.documentElement.dataset.privacy;
}

/** Reactive client read of privacy mode; always false during SSR for zero hydration mismatch. */
export function usePrivacyMasked(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}

/** Masks rupee amounts across the UI without altering underlying formatted text or SSR. */
export function PrivacyToggle() {
  const masked = usePrivacyMasked();

  function toggle() {
    const next = !masked;
    applyPrivacy(next);
    try {
      if (next) localStorage.setItem(STORAGE_KEY, 'masked');
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Masking still applies in this tab via data-privacy.
    }
    window.dispatchEvent(new Event(PRIVACY_EVENT));
  }

  return (
    <button
      type="button"
      className={styles.button}
      aria-pressed={masked}
      aria-label={masked ? 'Show amounts' : 'Hide amounts'}
      title={masked ? 'Show amounts' : 'Hide amounts'}
      onClick={toggle}
    >
      <Icon name={masked ? 'eyeOff' : 'eye'} />
    </button>
  );
}
