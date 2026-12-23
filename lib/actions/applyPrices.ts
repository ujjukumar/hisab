import { eq, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '@/lib/db/connect';
import { benchmarkPrices, fxRates, prices } from '@/lib/db/schema';
import type { IsoDate } from '@/lib/domain/dates';

const CHUNK = 200;

/**
 * Save downloaded prices in one transaction (PLAN section 11, phase 8). A price the owner typed
 * in or imported for the same day is never replaced; an earlier automatic one is.
 * Kept apart from the 'use server' file so tests can call it with their own database.
 */
export function applyFeedPrices(
  db: Db,
  rows: { assetId: number; date: IsoDate; price: string; fxRate?: string | null }[],
): number {
  if (!rows.length) return 0;
  const now = new Date().toISOString();
  return db.transaction((tx) => {
    let saved = 0;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const batch = rows.slice(i, i + CHUNK).map((r) => ({
        ...r,
        fxRate: r.fxRate ?? null,
        source: 'auto' as const,
      }));
      saved += tx
        .insert(prices)
        .values(batch)
        .onConflictDoUpdate({
          target: [prices.assetId, prices.date],
          set: { price: sql`excluded.price`, fxRate: sql`excluded.fx_rate`, updatedAt: now },
          setWhere: eq(prices.source, 'auto'),
        })
        .run().changes as number;
    }
    return saved;
  });
}

/** Save downloaded USD/INR daily rates; a manual rate is never replaced. */
export function applyFxRates(db: Db, rates: ReadonlyMap<IsoDate, string>): number {
  if (!rates.size) return 0;
  const now = new Date().toISOString();
  const rows = [...rates].map(([date, rate]) => ({ date, rate, source: 'auto' as const }));
  return db.transaction((tx) => {
    let saved = 0;
    for (let i = 0; i < rows.length; i += CHUNK) {
      saved += tx
        .insert(fxRates)
        .values(rows.slice(i, i + CHUNK))
        .onConflictDoUpdate({
          target: fxRates.date,
          set: { rate: sql`excluded.rate`, updatedAt: now },
          setWhere: eq(fxRates.source, 'auto'),
        })
        .run().changes as number;
    }
    return saved;
  });
}

export function applyBenchmarkPrices(
  db: Db,
  rows: { benchmarkId: number; date: IsoDate; price: string | null }[],
): number {
  if (!rows.length) return 0;
  const now = new Date().toISOString();
  return db.transaction((tx) => {
    let saved = 0;
    for (let i = 0; i < rows.length; i += CHUNK) {
      saved += tx
        .insert(benchmarkPrices)
        .values(rows.slice(i, i + CHUNK))
        .onConflictDoUpdate({
          target: [benchmarkPrices.benchmarkId, benchmarkPrices.date],
          set: { price: sql`excluded.price`, updatedAt: now },
          setWhere: or(isNull(benchmarkPrices.price), sql`excluded.price IS NOT NULL`),
        })
        .run().changes as number;
    }
    return saved;
  });
}
