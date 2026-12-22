import { eq, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '@/lib/db/connect';
import { benchmarkPrices, fxRates, prices } from '@/lib/db/schema';
import type { IsoDate } from '@/lib/domain/dates';

/**
 * Save downloaded prices in one transaction (PLAN section 11, phase 8). A price the owner typed
 * in or imported for the same day is never replaced; an earlier automatic one is.
 * Kept apart from the 'use server' file so tests can call it with their own database.
 */
export function applyFeedPrices(
  db: Db,
  rows: { assetId: number; date: IsoDate; price: string; fxRate?: string | null }[],
): number {
  const now = new Date().toISOString();
  return db.transaction((tx) => {
    let saved = 0;
    for (const row of rows) {
      saved += tx
        .insert(prices)
        .values({ ...row, fxRate: row.fxRate ?? null, source: 'auto' })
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
  const now = new Date().toISOString();
  return db.transaction((tx) => {
    let saved = 0;
    for (const [date, rate] of rates) {
      saved += tx
        .insert(fxRates)
        .values({ date, rate, source: 'auto' })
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
  const now = new Date().toISOString();
  return db.transaction((tx) => {
    let saved = 0;
    for (const row of rows) {
      saved += tx.insert(benchmarkPrices).values(row).onConflictDoUpdate({
        target: [benchmarkPrices.benchmarkId, benchmarkPrices.date],
        set: { price: sql`excluded.price`, updatedAt: now },
        setWhere: or(isNull(benchmarkPrices.price), sql`excluded.price IS NOT NULL`),
      }).run().changes as number;
    }
    return saved;
  });
}
