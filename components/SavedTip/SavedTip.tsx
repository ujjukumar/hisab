'use client';

import { useId, useRef, useState } from 'react';
import { formatINR } from '@/lib/domain/format';
import type { Paise } from '@/lib/domain/money';
import styles from './SavedTip.module.css';

/**
 * Toggletip beside a negative Saved figure explaining the top spending driver category.
 * Uses native `popover="auto"` + CSS Anchor Positioning with a viewport fallback.
 */
export function SavedTip({ name, spent }: { name: string; spent: Paise }) {
  const tipId = useId();
  const btnRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [fallbackPos, setFallbackPos] = useState<{ top: number; left: number } | undefined>();

  function placeFallback() {
    if (typeof CSS !== 'undefined' && CSS.supports?.('position-area', 'block-start')) {
      setFallbackPos(undefined);
      return;
    }
    const rect = btnRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 230;
    setFallbackPos({
      top: Math.max(8, rect.top - 58),
      left: Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width)),
    });
  }

  return (
    <span className={styles.wrap}>
      <button
        ref={btnRef}
        type="button"
        className={styles.btn}
        popoverTarget={tipId}
        popoverTargetAction="toggle"
        aria-expanded={open}
        aria-label="What drove spending this month"
        onClick={placeFallback}
      >
        ?
      </button>
      <div
        id={tipId}
        popover="auto"
        role="tooltip"
        className={styles.tip}
        style={fallbackPos}
        onToggle={(event) => {
          const next = event.newState === 'open';
          setOpen(next);
          if (next) placeFallback();
        }}
      >
        Top spending category: <strong>{name}</strong> (
        <span data-amount>{formatINR(spent)}</span>)
      </div>
    </span>
  );
}
