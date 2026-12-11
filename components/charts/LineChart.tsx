'use client';

import { useId, useRef, useState, type PointerEvent } from 'react';
import {
  axisLabel,
  formatDay,
  formatShortINR,
  formatShortINRSigned,
  gainClass,
  niceScale,
  niceStep,
  niceValueRange,
} from '@/lib/domain/format';
import { addDays, daysBetween, type IsoDate } from '@/lib/domain/dates';
import { Segmented } from '@/components/Segmented/Segmented';
import styles from './Chart.module.css';
import { smoothPath } from './smoothPath';
import { LegendInline, LegendKey, Tip, type TipState } from './Tip';
import { useWidth } from './useWidth';

export type LinePoint = {
  date?: IsoDate;
  /** Full label for the tooltip, e.g. 'Sep 2026'. */
  label: string;
  /** Short label for the axis, e.g. 'Sep'. */
  short: string;
  /** Paise. */
  invested: number;
  /** Paise. */
  worth: number;
};

const H = 264;
const M = { l: 50, r: 18, t: 12, b: 28 };

/**
 * Axis labels for rupee values. A narrow delta range can round multiple ticks to the same
 * formatted value, so add decimals only when needed.
 */
function axisLabels(values: number[]): string[] {
  const plain = values.map(axisLabel);
  if (new Set(plain).size === plain.length) return plain;
  for (const digits of [3, 4]) {
    const finer = values.map((v) =>
      Math.abs(v) >= 1e7
        ? `${(v / 1e7).toFixed(digits)} Cr`
        : Math.abs(v) >= 1e5
          ? `${(v / 1e5).toFixed(digits)}L`
          : axisLabel(v),
    );
    if (new Set(finer).size === finer.length) return finer;
  }
  return plain;
}

/** Round step up so Lakh/Crore axis labels stay within 2 decimal places without colliding. */
function cleanUnitStep(rawStep: number, unitQuantum: number): number {
  if (unitQuantum <= 1) return Math.max(1, rawStep);
  if (rawStep < unitQuantum) return unitQuantum;
  const mult = Math.round((rawStep / unitQuantum) * 10) / 10;
  return Math.abs(mult - Math.round(mult)) > 1e-6 ? niceStep(rawStep * 1.1) : rawStep;
}

/**
 * Net worth axis scale: enforces at least 1% midpoint display span and clean Lakh/Crore steps
 * so small fluctuations stay visually honest and labels never fall back to 3–4 decimal places.
 */
function netWorthAxisRange(rawMin: number, rawMax: number) {
  if (rawMin === 0 && rawMax === 0) return { bottom: 0, top: 1, step: 1 };
  const mid = (rawMin + rawMax) / 2;
  const scaleRef = Math.max(Math.abs(mid), Math.abs(rawMax), Math.abs(rawMin));
  const minSpan = scaleRef * 0.01;
  let lo = rawMin;
  let hi = rawMax;
  if (hi - lo < minSpan) {
    lo = mid - minSpan / 2;
    hi = mid + minSpan / 2;
  }
  let sc = niceValueRange(lo, hi, 4);
  const unitQuantum =
    scaleRef >= 1e7 ? 1e5 : scaleRef >= 1e5 ? 1e3 : scaleRef >= 1e3 ? 1e3 : 1;
  const step = cleanUnitStep(sc.step, unitQuantum);
  if (step !== sc.step) {
    const padding = (hi - lo) * 0.1;
    let bottom = Math.floor((lo - padding) / step) * step;
    let top = Math.ceil((hi + padding) / step) * step;
    if (rawMin >= 0 && bottom < 0) bottom = 0;
    if (rawMax <= 0 && top > 0) top = 0;
    while (Math.round((top - bottom) / step) < 3) {
      if (rawMin >= 0 && bottom === 0) {
        top += step;
      } else {
        bottom -= step;
        if (Math.round((top - bottom) / step) < 3) top += step;
      }
    }
    sc = { bottom, top, step };
  }
  return sc;
}

/**
 * Invested against current worth over time, with a crosshair on hover.
 * `compact` drops the net worth range header and view switch, for pages that summarise the range themselves.
 */
export function LineChart({
  points,
  mode = 'portfolio',
  compact = false,
}: {
  points: LinePoint[];
  mode?: 'portfolio' | 'netWorth';
  compact?: boolean;
}) {
  const gradId = useId();
  const box = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const width = useWidth(box);
  const [at, setAt] = useState<number | null>(null);
  const [view, setView] = useState<'netWorth' | 'components'>('netWorth');

  if (points.length === 0) {
    return <div className={styles.empty}>No history to show yet</div>;
  }

  const iw = Math.max(120, width - M.l - M.r);
  const ih = H - M.t - M.b;
  const n = points.length;
  const rangeChange = points[n - 1]!.worth - points[0]!.worth;
  const components = mode === 'netWorth' && view === 'components';
  const value = (point: LinePoint, key: 'invested' | 'worth' | 'investments') => {
    const amount = key === 'investments' ? point.worth - point.invested : point[key];
    if (!components) return amount;
    const initial =
      key === 'investments' ? points[0]!.worth - points[0]!.invested : points[0]![key];
    return amount - initial;
  };
  const peak = Math.max(...points.map((p) => Math.max(p.invested, p.worth))) / 100;
  const values = components
    ? points.flatMap((p) => [value(p, 'invested'), value(p, 'investments')])
    : points.map((p) => p.worth);
  const sc =
    mode === 'netWorth'
      ? components
        ? niceValueRange(Math.min(...values) / 100, Math.max(...values) / 100, 5)
        : netWorthAxisRange(Math.min(...values) / 100, Math.max(...values) / 100)
      : { bottom: 0, ...niceScale(peak, 5) };
  const gridValues = Array.from(
    { length: Math.round((sc.top - sc.bottom) / sc.step) + 1 },
    (_, k) => sc.bottom + sc.step * k,
  );
  const gridLabels = axisLabels(gridValues);
  const start = points.every((point) => point.date) ? points[0]?.date : undefined;
  const span = start && points[n - 1]?.date ? daysBetween(start, points[n - 1]!.date!) : 0;
  const x = (i: number) =>
    M.l +
    (n === 1
      ? iw / 2
      : span && start
        ? (daysBetween(start, points[i]!.date!) / span) * iw
        : (i / (n - 1)) * iw);
  const y = (paise: number) => M.t + ((sc.top - paise / 100) / (sc.top - sc.bottom)) * ih;
  const path = (key: 'invested' | 'worth' | 'investments') =>
    smoothPath(points.map((p, i) => [x(i), y(value(p, key))]));
  const worthPath = path('worth');
  const areaPath =
    !components && n > 1 && worthPath
      ? `${worthPath} L${x(n - 1).toFixed(1)},${(M.t + ih).toFixed(1)} L${x(0).toFixed(1)},${(M.t + ih).toFixed(1)} Z`
      : '';

  // Distribute X-axis tick labels cleanly across the plotted time range without collisions.
  type XTick = { key: string; x: number; label: string; anchor: 'start' | 'middle' | 'end' };
  const maxLabels = width < 480 ? 4 : width < 760 ? 5 : 6;
  const minGap = width < 520 ? 58 : 76;
  const xTicks: XTick[] = [];

  if (start && span >= 3 && (n <= 3 || span <= 14)) {
    // Calendar synthesis guarantees short windows like 1W render 3–4 balanced dates even on sparse points.
    const desired = width < 440 ? 3 : 4;
    const offsets = [...new Set(
      Array.from({ length: desired }, (_, k) => Math.round((k * span) / (desired - 1))),
    )];
    offsets.forEach((offset, idx) => {
      const date = addDays(start, offset);
      xTicks.push({
        key: date,
        x: M.l + (offset / span) * iw,
        label: formatDay(date),
        anchor: idx === 0 ? 'start' : idx === offsets.length - 1 ? 'end' : 'middle',
      });
    });
  } else {
    const labelIndexes = new Set<number>();
    if (n <= maxLabels) {
      let lastX = -Infinity;
      for (let i = 0; i < n; i++) {
        const xi = x(i);
        if (i === n - 1 && xi - lastX < minGap && labelIndexes.size > 0) {
          const prev = [...labelIndexes].at(-1)!;
          if (prev !== 0) labelIndexes.delete(prev);
        }
        if (labelIndexes.size === 0 || xi - lastX >= minGap || i === n - 1) {
          labelIndexes.add(i);
          lastX = xi;
        }
      }
    } else {
      const chosen = [0];
      for (let k = 1; k < maxLabels - 1; k++) {
        const targetX = M.l + (k / (maxLabels - 1)) * iw;
        let best = chosen.at(-1)! + 1;
        let bestDist = Infinity;
        for (let i = chosen.at(-1)! + 1; i < n - 1; i++) {
          const dist = Math.abs(x(i) - targetX);
          if (dist < bestDist) {
            bestDist = dist;
            best = i;
          }
        }
        if (x(best) - x(chosen.at(-1)!) >= minGap && x(n - 1) - x(best) >= minGap) {
          chosen.push(best);
        }
      }
      if (x(n - 1) - x(chosen.at(-1)!) >= minGap) chosen.push(n - 1);
      chosen.forEach((idx) => labelIndexes.add(idx));
    }
    points.forEach((p, i) => {
      if (!labelIndexes.has(i)) return;
      xTicks.push({
        key: `${p.label}-${i}`,
        x: x(i),
        label: p.short,
        anchor: i === 0 && n > 1 ? 'start' : i === n - 1 && n > 1 ? 'end' : 'middle',
      });
    });
  }

  const move = (event: PointerEvent<SVGRectElement>) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return;
    const px = event.clientX - rect.left;
    let nearest = 0;
    for (let i = 1; i < n; i++) {
      if (Math.abs(x(i) - px) < Math.abs(x(nearest) - px)) nearest = i;
    }
    setAt(nearest);
  };

  const active = at === null ? null : points[at];
  const tip: TipState =
    active && at !== null
      ? {
          x: x(at),
          y: M.t + 4,
          title: active.label,
          rows:
            mode === 'netWorth'
              ? components
                ? [
                    {
                      label: 'Net worth change',
                      value: formatShortINRSigned(active.worth - points[0]!.worth),
                    },
                    {
                      color: 'var(--c1)',
                      label: 'Accounts',
                      value: formatShortINRSigned(value(active, 'invested')),
                    },
                    {
                      color: 'var(--c4)',
                      label: 'Investments',
                      value: formatShortINRSigned(value(active, 'investments')),
                    },
                  ]
                : [
                    { color: 'var(--c1)', label: 'Net worth', value: formatShortINR(active.worth) },
                    { label: 'Accounts', value: formatShortINR(active.invested) },
                    {
                      label: 'Investments',
                      value: formatShortINR(active.worth - active.invested),
                    },
                  ]
              : [
                  { color: 'var(--text-3)', label: 'Invested', value: formatShortINR(active.invested) },
                  { color: 'var(--c2)', label: 'Worth', value: formatShortINR(active.worth) },
                  {
                    label: 'Gain',
                    value: formatShortINRSigned(active.worth - active.invested),
                    tone: gainClass(active.worth - active.invested),
                  },
                ],
        }
      : null;

  const lineColor = mode === 'netWorth' ? 'var(--c1)' : 'var(--c2)';

  return (
    <div className={styles.chart} ref={box}>
      {mode === 'netWorth' && !compact && (
        <div className={styles.rangeTools}>
          <div className={styles.rangeChange}>
            <span>Change in range</span>
            <strong className={gainClass(rangeChange)} data-amount>
              {formatShortINRSigned(rangeChange)}
            </strong>
          </div>
          <Segmented
            label="Net worth chart view"
            items={[
              { value: 'netWorth', label: 'Net worth' },
              { value: 'components', label: 'Changes' },
            ]}
            value={view}
            onChange={setView}
          />
        </div>
      )}
      {mode === 'netWorth' && !compact && (
        <LegendInline>
          {components ? (
            <>
              <LegendKey color="var(--c1)">Accounts change</LegendKey>
              <LegendKey color="var(--c4)">Investments change</LegendKey>
            </>
          ) : (
            <LegendKey color="var(--c1)">Net worth</LegendKey>
          )}
        </LegendInline>
      )}
      <svg
        ref={svgRef}
        width={width}
        height={H}
        viewBox={`0 0 ${width} ${H}`}
        role="img"
        aria-label={
          mode === 'netWorth'
            ? components
              ? 'Changes in accounts and investments since the start of the range'
              : 'Net worth over time, including accounts and investments'
            : 'Line chart of amount invested and current worth over time'
        }
        onPointerLeave={() => setAt(null)}
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={lineColor} stopOpacity="0.16" />
            <stop offset="100%" stopColor={lineColor} stopOpacity="0" />
          </linearGradient>
        </defs>

        {gridValues.map((v, k) => {
          const yy = y(v * 100);
          return (
            <g key={`h${k}`}>
              <line
                x1={M.l}
                x2={width - M.r}
                y1={yy}
                y2={yy}
                stroke="var(--grid)"
                strokeDasharray={k === 0 ? undefined : '3 4'}
              />
              <text x={M.l - 8} y={yy + 4} textAnchor="end" data-amount>
                {gridLabels[k]}
              </text>
            </g>
          );
        })}

        {xTicks.map((tick) => (
          <g key={`v-${tick.key}`}>
            <line x1={tick.x} x2={tick.x} y1={M.t + ih} y2={M.t + ih + 4} stroke="var(--line-strong)" />
            <text x={tick.x} y={H - 8} textAnchor={tick.anchor}>
              {tick.label}
            </text>
          </g>
        ))}

        {areaPath && <path d={areaPath} fill={`url(#${gradId})`} />}

        {(mode === 'portfolio' || components) && (
          <path
            d={path('invested')}
            fill="none"
            stroke={components ? 'var(--c1)' : 'var(--text-3)'}
            strokeWidth="2"
            strokeDasharray={components ? undefined : '6 4'}
            strokeLinejoin="round"
          />
        )}
        {components && (
          <path
            d={path('investments')}
            fill="none"
            stroke="var(--c4)"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
        )}
        {!components && (
          <path d={worthPath} fill="none" stroke={lineColor} strokeWidth="2.25" strokeLinejoin="round" />
        )}
        {n === 1 && (
          // A single point draws no line, so mark it.
          <>
            {(mode === 'portfolio' || components) && (
              <circle
                cx={x(0)}
                cy={y(value(points[0]!, 'invested'))}
                r="4"
                fill={components ? 'var(--c1)' : 'var(--text-3)'}
              />
            )}
            {components && (
              <circle cx={x(0)} cy={y(value(points[0]!, 'investments'))} r="4" fill="var(--c4)" />
            )}
            {!components && (
              <circle cx={x(0)} cy={y(points[0]!.worth)} r="4" fill={lineColor} />
            )}
          </>
        )}

        {active && at !== null && (
          <>
            <line
              x1={x(at)}
              x2={x(at)}
              y1={M.t}
              y2={M.t + ih}
              stroke="var(--line-strong)"
              strokeDasharray="3 3"
            />
            {(mode === 'portfolio' || components) && (
              <circle
                cx={x(at)}
                cy={y(value(active, 'invested'))}
                r="4.5"
                fill={components ? 'var(--c1)' : 'var(--text-3)'}
                stroke="var(--surface)"
                strokeWidth="2"
              />
            )}
            {components && (
              <circle
                cx={x(at)}
                cy={y(value(active, 'investments'))}
                r="4.5"
                fill="var(--c4)"
                stroke="var(--surface)"
                strokeWidth="2"
              />
            )}
            {!components && (
              <circle
                cx={x(at)}
                cy={y(active.worth)}
                r="4.5"
                fill={lineColor}
                stroke="var(--surface)"
                strokeWidth="2"
              />
            )}
          </>
        )}

        <rect
          x={M.l}
          y={M.t}
          width={iw}
          height={ih}
          fill="transparent"
          onPointerMove={move}
          onPointerDown={move}
        />
      </svg>
      <Tip state={tip} boxWidth={width} />
    </div>
  );
}
