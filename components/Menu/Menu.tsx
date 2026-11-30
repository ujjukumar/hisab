'use client';

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Icon } from '@/components/Icon/Icon';
import styles from './Menu.module.css';

export type MenuItem = {
  label: string;
  onSelect: () => void;
  danger?: boolean;
};

/**
 * The kebab menu on table rows. Uses native `popover="auto"` + CSS Anchor Positioning
 * (with viewport coordinate fallback where `position-area` is unsupported) and
 * `focusgroup="menu nomemory"` with arrow-key fallback.
 */
export function Menu({ label, items }: { label: string; items: MenuItem[] }) {
  const id = useId();
  const triggerId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | undefined>();

  useEffect(() => {
    const group = groupRef.current;
    if (!group || 'focusGroup' in HTMLElement.prototype) return;
    group.setAttribute('role', 'menu');
    group.querySelectorAll('button').forEach((btn) => btn.setAttribute('role', 'menuitem'));
  }, [items]);

  function placeFallback() {
    if (typeof CSS !== 'undefined' && CSS.supports?.('position-area', 'block-end')) {
      setPos(undefined);
      return;
    }
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect) return;
    const width = 200;
    setPos({
      top: Math.min(window.innerHeight - 160, rect.bottom + 6),
      left: Math.min(window.innerWidth - width - 8, Math.max(8, rect.right - width)),
    });
  }

  function onGroupKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if ('focusGroup' in HTMLElement.prototype) return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const buttons = [...(groupRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    if (!buttons.length) return;
    event.preventDefault();
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : event.key === 'ArrowDown'
            ? (current + 1) % buttons.length
            : (current - 1 + buttons.length) % buttons.length;
    buttons[next]?.focus({ preventScroll: true });
  }

  return (
    <span className={styles.wrap}>
      <button
        ref={trigger}
        id={triggerId}
        type="button"
        className={styles.trigger}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        popoverTarget={id}
        onClick={placeFallback}
      >
        <Icon name="kebab" />
      </button>
      <div
        ref={popoverRef}
        id={id}
        popover="auto"
        className={styles.menu}
        style={pos}
        onToggle={(event) => {
          const nextOpen = event.newState === 'open';
          setOpen(nextOpen);
          if (nextOpen) {
            placeFallback();
            const first = groupRef.current?.querySelector<HTMLButtonElement>('button');
            first?.focus({ preventScroll: true });
          }
        }}
      >
        <div
          ref={groupRef}
          className={styles.group}
          aria-labelledby={triggerId}
          onKeyDown={onGroupKeyDown}
          {...({ focusgroup: 'menu nomemory' } as Record<string, string>)}
        >
          {items.map((item) => (
            <button
              key={item.label}
              type="button"
              className={item.danger ? styles.danger : undefined}
              onClick={() => {
                popoverRef.current?.hidePopover?.();
                item.onSelect();
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
      </div>
    </span>
  );
}
