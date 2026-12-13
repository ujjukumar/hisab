import 'server-only';

import { asc, eq, inArray, min } from 'drizzle-orm';
import { db } from '@/lib/db/client';
import { benchmarkPrices, benchmarks, investmentTransactions } from '@/lib/db/schema';
import { today, type IsoDate } from '@/lib/domain/dates';
import { benchmarkNeedsHistory } from '@/lib/domain/priceFeeds';

export function benchmarkList() {
  return db.select().from(benchmarks).orderBy(asc(benchmarks.id)).all();
}

export function benchmarkHistory(ids: number[]) {
  if (!ids.length) return [];
  return db.select().from(benchmarkPrices)
    .where(inArray(benchmarkPrices.benchmarkId, ids)).all();
}

/** The date of the first investment transaction for `profileId`, where benchmark history has to start. */
export function firstInvestmentDate(profileId: number): IsoDate | null {
  return (
    db
      .select({ first: min(investmentTransactions.date) })
      .from(investmentTransactions)
      .where(eq(investmentTransactions.profileId, profileId))
      .get()?.first as IsoDate | null | undefined
  ) ?? null;
}

/** Earliest investment transaction across all profiles (used when an admin adds a global benchmark). */
export function firstInvestmentDateGlobal(): IsoDate | null {
  return (
    db
      .select({ first: min(investmentTransactions.date) })
      .from(investmentTransactions)
      .get()?.first as IsoDate | null | undefined
  ) ?? null;
}

/** Benchmarks whose stored index levels don't reach `profileId`'s first investment or up to this week. */
export function benchmarksMissingHistory(ids: number[], profileId: number): number[] {
  if (!ids.length) return [];
  const first = firstInvestmentDate(profileId);
  if (!first) return [];
  const rows = db
    .select({
      id: benchmarkPrices.benchmarkId,
      date: benchmarkPrices.date,
      price: benchmarkPrices.price,
    })
    .from(benchmarkPrices)
    .where(inArray(benchmarkPrices.benchmarkId, ids))
    .all();
  const asOf = today();
  return ids.filter((id) =>
    benchmarkNeedsHistory(
      rows
        .filter((row) => row.id === id && row.price !== null)
        .map((row) => row.date as IsoDate),
      first,
      asOf,
    ),
  );
}
