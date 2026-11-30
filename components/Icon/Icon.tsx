import type { JSX, SVGProps } from 'react';

/** The icon set from the mockup. Hand-drawn paths; nothing here comes from a third party. */

export type IconName =
  | 'plus'
  | 'chevDown'
  | 'chevRight'
  | 'chevLeft'
  | 'kebab'
  | 'search'
  | 'refresh'
  | 'download'
  | 'close'
  | 'user'
  | 'sun'
  | 'moon'
  | 'sort'
  | 'alert'
  | 'monitor'
  | 'check'
  | 'eye'
  | 'eyeOff';

const stroke = (size: number, width: number, join = false) => ({
  width: size,
  height: size,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: width,
  strokeLinecap: 'round' as const,
  ...(join ? { strokeLinejoin: 'round' as const } : {}),
});

const ICONS: Record<IconName, (props: SVGProps<SVGSVGElement>) => JSX.Element> = {
  plus: (p) => (
    <svg aria-hidden="true" {...stroke(16, 2.4)} {...p}>
      <path d="M12 5v14M5 12h14" />
    </svg>
  ),
  chevDown: (p) => (
    <svg aria-hidden="true" {...stroke(20, 2.6, true)} {...p}>
      <path d="m6 9 6 6 6-6" />
    </svg>
  ),
  chevRight: (p) => (
    <svg aria-hidden="true" {...stroke(13, 3.2, true)} {...p}>
      <path d="m9 6 6 6-6 6" />
    </svg>
  ),
  chevLeft: (p) => (
    <svg aria-hidden="true" {...stroke(13, 3.2, true)} {...p}>
      <path d="m15 6-6 6 6 6" />
    </svg>
  ),
  kebab: (p) => (
    <svg aria-hidden="true" width={18} height={18} viewBox="0 0 24 24" fill="currentColor" {...p}>
      <circle cx="12" cy="5" r="2" />
      <circle cx="12" cy="12" r="2" />
      <circle cx="12" cy="19" r="2" />
    </svg>
  ),
  search: (p) => (
    <svg aria-hidden="true" {...stroke(17, 2)} {...p}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  ),
  refresh: (p) => (
    <svg aria-hidden="true" {...stroke(18, 2, true)} {...p}>
      <path d="M20 11a8 8 0 0 0-14.3-4.9L4 8" />
      <path d="M4 4v4h4" />
      <path d="M4 13a8 8 0 0 0 14.3 4.9L20 16" />
      <path d="M20 20v-4h-4" />
    </svg>
  ),
  download: (p) => (
    <svg aria-hidden="true" {...stroke(17, 2, true)} {...p}>
      <path d="M12 4v11" />
      <path d="m7 10 5 5 5-5" />
      <path d="M5 20h14" />
    </svg>
  ),
  close: (p) => (
    <svg aria-hidden="true" {...stroke(20, 2)} {...p}>
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  ),
  user: (p) => (
    <svg aria-hidden="true" {...stroke(18, 2)} {...p}>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 21c1.5-4 4.5-6 8-6s6.5 2 8 6" />
    </svg>
  ),
  sun: (p) => (
    <svg aria-hidden="true" {...stroke(18, 2)} {...p}>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" />
    </svg>
  ),
  moon: (p) => (
    <svg aria-hidden="true" {...stroke(18, 2, true)} {...p}>
      <path d="M20.3 15.1A8.5 8.5 0 0 1 8.9 3.7 8.5 8.5 0 1 0 20.3 15.1Z" />
    </svg>
  ),
  sort: (p) => (
    <svg aria-hidden="true" width={8} height={13} viewBox="0 0 8 13" {...p}>
      <path className="up" d="M4 0 8 5H0z" />
      <path className="dn" d="M4 13 0 8h8z" />
    </svg>
  ),
  alert: (p) => (
    <svg aria-hidden="true" {...stroke(16, 2.2, true)} {...p}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5" />
      <path d="M12 16.4h.01" />
    </svg>
  ),
  monitor: (p) => (
    <svg aria-hidden="true" {...stroke(18, 2, true)} {...p}>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </svg>
  ),
  check: (p) => (
    <svg aria-hidden="true" {...stroke(16, 2.4, true)} {...p}>
      <path d="m5 12 5 5L20 7" />
    </svg>
  ),
  eye: (p) => (
    <svg aria-hidden="true" {...stroke(18, 2, true)} {...p}>
      <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
      <circle cx="12" cy="12" r="2.8" />
    </svg>
  ),
  eyeOff: (p) => (
    <svg aria-hidden="true" {...stroke(18, 2, true)} {...p}>
      <path d="M3 3l18 18" />
      <path d="M10.6 6.2A10.6 10.6 0 0 1 12 6c6.5 0 10 6 10 6a17 17 0 0 1-3.3 4.2" />
      <path d="M6.7 6.7C3.8 8.7 2 12 2 12s3.5 6 10 6c1.8 0 3.3-.4 4.7-1" />
    </svg>
  ),
};

export function Icon({ name, ...props }: { name: IconName } & SVGProps<SVGSVGElement>) {
  return ICONS[name]({ 'aria-hidden': true, focusable: false, ...props });
}
