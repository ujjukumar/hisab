'use server';

import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { getSession, guardAdmin, requireAdmin } from '@/lib/auth/session';
import { db } from '@/lib/db/client';
import { addDays, today } from '@/lib/domain/dates';
import { settings } from '@/lib/db/schema';
import {
  ABSENT_PRICES_SETTING,
  NO_MARKET_FILE_DATES_SETTING,
  PUBLISH_GRACE_DAYS,
  absentPriceKey,
  pendingPriceNeeds,
  priceWorkKey,
} from '@/lib/domain/priceFeeds';
import { amfiOn } from '@/lib/feeds';
import { isUpstoxConfigured } from '@/lib/feeds/upstox';
import { allPortfolioDataForAdmin, priceGaps } from '@/lib/queries/investments';
import { failed, type ActionFailure } from '@/lib/validation/money';
import { backfillFxRates, backfillUpstoxHistory, backfillUsHistory, fetchAndSave } from './priceDownloads';
import {
  claimPriceJob,
  readPriceJob,
  writePriceJob,
  type PriceJob,
  type PriceJobStatus,
} from './priceJobStore';

const worker = globalThis as typeof globalThis & {
  hisaabPriceWorker?: { id: string; active: boolean };
};
worker.hisaabPriceWorker ??= { id: randomUUID(), active: false };
const DEBUG_FEEDS = process.env.NODE_ENV === 'development' || process.env.HISAAB_PRICE_DEBUG === '1';

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function current(id: string, owner: string): PriceJob | null {
  const job = readPriceJob(db);
  return job?.id === id && job.owner === owner ? job : null;
}

async function runJob(id: string, owner: string): Promise<void> {
  const heartbeat = setInterval(() => {
    const job = current(id, owner);
    if (job?.state === 'running')
      writePriceJob(db, { ...job, heartbeat: new Date().toISOString() });
  }, 10_000);
  try {
    const earlyProblems: string[] = [];
    if (isUpstoxConfigured()) {
      const data = allPortfolioDataForAdmin();
      const upstoxBackfill = await backfillUpstoxHistory(
        data.assets,
        data.txns,
        data.prices,
        today(),
      );
      const jobNow = current(id, owner);
      if (jobNow && upstoxBackfill.updated > 0) {
        writePriceJob(db, {
          ...jobNow,
          updated: jobNow.updated + upstoxBackfill.updated,
        });
      }
    }
    const fxBackfill = await backfillFxRates(today());
    if (fxBackfill.problems.length) earlyProblems.push(...fxBackfill.problems);
    // US tickers come from Yahoo in one request each, so fill their history before the daily loop.
    const usBackfill = await backfillUsHistory(allPortfolioDataForAdmin(), today());
    if (usBackfill.problems.length) earlyProblems.push(...usBackfill.problems);
    const jobAfterUs = current(id, owner);
    if (jobAfterUs && usBackfill.updated > 0) {
      writePriceJob(db, {
        ...jobAfterUs,
        updated: jobAfterUs.updated + usBackfill.updated,
      });
    }
    let asOf = today();
    const initialJob = current(id, owner);
    if (!initialJob) return;
    const attemptedSet = new Set(initialJob.attempted);
    let queue = pendingPriceNeeds(allPortfolioDataForAdmin(), asOf, attemptedSet, priceGaps());
    let qi = 0;
    while (true) {
      const job = current(id, owner);
      if (!job) return;
      if (job.state !== 'running') {
        if (job.state === 'stopping') writePriceJob(db, { ...job, state: 'stopped', date: null });
        return;
      }
      // Refresh once only if the job crossed midnight in India time.
      const nowDate = today();
      if (nowDate !== asOf) {
        asOf = nowDate;
        queue = pendingPriceNeeds(allPortfolioDataForAdmin(), asOf, attemptedSet, priceGaps());
        qi = 0;
      }
      const need = queue[qi++];
      if (!need) {
        const skipped = job.failedDates ?? 0;
        writePriceJob(db, {
          ...job,
          state: 'done',
          date: null,
          total: job.done,
          owner: null,
          pid: null,
          message: [
            earlyProblems.length ? `${earlyProblems.join(' ')}` : '',
            skipped
              ? `${skipped === 1 ? '1 date' : `${skipped} dates`} couldn't be fetched. Retry missing prices to try again.`
              : '',
            job.message,
          ]
            .filter(Boolean)
            .join(' '),
        });
        return;
      }
      const remaining = queue.length - (qi - 1);
      writePriceJob(db, {
        ...job,
        date: need.date,
        total: Math.max(job.total, job.done + remaining),
      });
      // One whole-market AMFI file per date; its size tells a published file from a missing one.
      const result = await fetchAndSave(
        need.linked,
        need.date,
        () => amfiOn(need.date),
        1,
        () => current(id, owner)?.state === 'running',
        true,
      );
      const latest = current(id, owner);
      if (!latest) return;
      if (latest.state !== 'running') continue;
      if (result.noMarketFile && need.date <= addDays(asOf, -PUBLISH_GRACE_DAYS))
        addToListSetting(NO_MARKET_FILE_DATES_SETTING, [need.date]);
      if (result.absent.length)
        addToListSetting(ABSENT_PRICES_SETTING, result.absent.map((assetId) => absentPriceKey(assetId, need.date)));
      if (result.unreachable) {
        writePriceJob(db, {
          ...latest,
          state: 'failed',
          date: null,
          updated: latest.updated + result.updated,
          message: result.problems.join(' '),
        });
        return;
      }
      // A date that failed is left for the next run; the rest of this run carries on.
      const keys = need.linked.map((asset) => priceWorkKey(need, asset.id));
      for (const k of keys) attemptedSet.add(k);
      writePriceJob(db, {
        ...latest,
        attempted: [...latest.attempted, ...keys],
        done: latest.done + 1,
        updated: latest.updated + result.updated,
        failedDates: result.unavailable ? (latest.failedDates ?? 0) + 1 : latest.failedDates,
        message: result.problems.length ? result.problems.join(' ') : latest.message,
      });
    }
  } finally {
    clearInterval(heartbeat);
  }
}

function addToListSetting(key: string, items: string[]): void {
  db.transaction((tx) => {
    const row = tx.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).get();
    let current: string[] = [];
    try {
      const parsed: unknown = JSON.parse(row?.value ?? '[]');
      if (Array.isArray(parsed)) current = parsed.filter((item): item is string => typeof item === 'string');
    } catch {
      // A damaged list is rebuilt from this run.
    }
    const value = JSON.stringify([...new Set([...current, ...items])].sort());
    tx.insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date().toISOString() } })
      .run();
  });
}

function kickJob(): void {
  const local = worker.hisaabPriceWorker!;
  if (local.active) return;
  const job = claimPriceJob(db, local.id, process.pid, new Date().toISOString(), isAlive);
  if (!job) return;
  local.active = true;
  setImmediate(() => {
    void runJob(job.id, local.id)
      .catch((error: unknown) => {
        if (DEBUG_FEEDS) console.error('[price-backfill] worker failed', error);
        const latest = current(job.id, local.id);
        if (latest?.state === 'running') {
          writePriceJob(db, {
            ...latest,
            state: 'failed',
            date: null,
            message: "Past prices couldn't be saved. Try again.",
          });
        }
      })
      .finally(() => {
        local.active = false;
      });
  });
}

export async function priceJobStatus(): Promise<PriceJobStatus | null> {
  const session = await getSession();
  if (!session || session.user.role !== 'admin') return null;
  kickJob();
  const job = readPriceJob(db);
  if (!job) return null;
  return {
    state: job.state,
    done: job.done,
    total: job.total,
    date: job.date,
    updated: job.updated,
    message: job.message,
  };
}

export async function startPriceJob(): Promise<PriceJobStatus | null> {
  await requireAdmin();
  db.transaction((tx) => {
    const previous = readPriceJob(tx);
    if (previous?.state === 'running' || previous?.state === 'stopping') return;
    writePriceJob(tx, {
      id: randomUUID(),
      state: 'running',
      attempted: [],
      done: 0,
      total: 0,
      date: null,
      updated: 0,
      message: '',
      owner: null,
      pid: null,
      heartbeat: new Date().toISOString(),
    });
  });
  return priceJobStatus();
}

export async function stopPriceJob(): Promise<PriceJobStatus | null> {
  await requireAdmin();
  db.transaction((tx) => {
    const job = readPriceJob(tx);
    if (job?.state === 'running') writePriceJob(tx, { ...job, state: 'stopping' });
  });
  revalidatePath('/settings', 'layout');
  return priceJobStatus();
}

/** Forget prices recorded as not published, so the next run looks for them again. */
export async function recheckMissingPrices(): Promise<{ ok: true } | ActionFailure> {
  return guardAdmin(() => {
    const job = readPriceJob(db);
    if (job?.state === 'running' || job?.state === 'stopping')
      return failed('Wait for past prices to finish, then check again.');
    db.transaction((tx) => {
      tx.delete(settings).where(eq(settings.key, ABSENT_PRICES_SETTING)).run();
    });
    revalidatePath('/settings', 'layout');
    return { ok: true as const };
  });
}
