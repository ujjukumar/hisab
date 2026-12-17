'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { AuthError, requireAdmin, requireProfileAccess } from '@/lib/auth/session';
import { backfillUpstoxHistory, fetchAndSave } from '@/lib/actions/priceDownloads';
import { db } from '@/lib/db/client';
import { settings } from '@/lib/db/schema';
import { isValidDate, today, type IsoDate } from '@/lib/domain/dates';
import {
  feedAssets,
  isDue,
  LOOK_BACK_DAYS,
  pastPriceNeeds,
} from '@/lib/domain/priceFeeds';
import { amfiFor, amfiLatest } from '@/lib/feeds';
import { isUpstoxConfigured } from '@/lib/feeds/upstox';
import { portfolio, portfolioData, priceGaps } from '@/lib/queries/investments';
import { autoPrices, priceUpdate, type PriceUpdate } from '@/lib/queries/settings';
import { failed, invalid, type ActionFailure } from '@/lib/validation/money';

export type PriceResult = { ok: true; updated: number } | ActionFailure;

function revalidate() {
  revalidatePath('/investments', 'layout');
  revalidatePath('/money', 'layout');
  revalidatePath('/settings');
  revalidatePath('/');
}

function saveSetting(key: string, value: string) {
  db.insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value, updatedAt: new Date().toISOString() },
    })
    .run();
}

// Two tabs of the same profile opening at once share one download instead of fetching twice.
const runningByProfile = new Map<number, Promise<PriceResult>>();

async function updateForProfile(profileId: number): Promise<PriceResult> {
  const held = new Set(
    portfolio(profileId)
      .filter((r) => !r.sold)
      .map((r) => r.asset.id),
  );
  const linked = feedAssets(portfolioData(profileId).assets, isUpstoxConfigured()).filter((a) =>
    held.has(a.id),
  );
  const date = today();
  const { updated, problems } = linked.length
    ? await fetchAndSave(linked, date, () => amfiLatest())
    : {
        updated: 0,
        problems: ['No investments have an ISIN to update. Add one in each investment.'],
      };
  const status: PriceUpdate = {
    on: date,
    at: new Date().toISOString(),
    ok: problems.length === 0,
    updated,
    message: problems.join(' '),
  };
  saveSetting('price_update', JSON.stringify(status));
  revalidate();
  return status.ok ? { ok: true, updated } : failed(status.message);
}

/**
 * Update prices from AMFI and NSE for the active profile. On open (`force` false) this runs
 * at most once a day and only when automatic prices are on; "Update now" forces it.
 */
export async function refreshPrices(force: boolean): Promise<PriceResult | null> {
  let profileId: number;
  try {
    profileId = (await requireProfileAccess({ write: true })).activeProfile.id;
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const parsed = z.boolean().safeParse(force);
  if (!parsed.success) return invalid(parsed.error);
  if (!parsed.data) {
    const [auto, last] = await Promise.all([autoPrices(), priceUpdate()]);
    if (!auto || !isDue(last?.on ?? null, today())) return null;
  }
  let running = runningByProfile.get(profileId);
  if (!running) {
    running = updateForProfile(profileId).finally(() => {
      runningByProfile.delete(profileId);
    });
    runningByProfile.set(profileId, running);
  }
  return running;
}

const investmentIds = z.array(z.number().int().positive()).min(1).max(500);

export async function fetchInvestmentPrices(ids: number[]): Promise<PriceResult> {
  let profileId: number;
  try {
    profileId = (await requireProfileAccess({ write: true })).activeProfile.id;
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const parsed = investmentIds.safeParse(ids);
  if (!parsed.success) return invalid(parsed.error);
  const selected = new Set(parsed.data);
  const held = new Set(
    portfolio(profileId)
      .filter((row) => !row.sold && selected.has(row.asset.id))
      .map((row) => row.asset.id),
  );
  const linked = feedAssets(portfolioData(profileId).assets, isUpstoxConfigured()).filter((asset) =>
    held.has(asset.id),
  );
  if (!linked.length) return failed('Add a valid ISIN to this investment to fetch its price.');

  const { updated, problems } = await fetchAndSave(linked, today(), () => amfiLatest());
  revalidate();
  if (problems.length) return failed(problems.join(' '));
  return updated
    ? { ok: true, updated }
    : failed('No new prices were found. Try again after the market closes.');
}

export async function setAutoPrices(on: boolean): Promise<PriceResult> {
  try {
    await requireAdmin();
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const parsed = z.boolean().safeParse(on);
  if (!parsed.success) return invalid(parsed.error);
  saveSetting('auto_prices', String(parsed.data));
  revalidate();
  return { ok: true, updated: 0 };
}

const pastSchema = z.string().refine(isValidDate, 'Choose a valid date.');

/**
 * Fill one daily or weekly target for the active profile.
 */
export async function fetchPastPrices(date: string): Promise<PriceResult> {
  let profileId: number;
  try {
    profileId = (await requireProfileAccess({ write: true })).activeProfile.id;
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const parsed = pastSchema.safeParse(date);
  if (!parsed.success) return invalid(parsed.error);
  const day = parsed.data as IsoDate;
  const need = pastPriceNeeds(portfolioData(profileId), today(), priceGaps()).find(
    (n) => n.date === day,
  );
  if (!need) return { ok: true, updated: 0 };
  const lookBackDays = need.cadence === 'daily' ? 1 : LOOK_BACK_DAYS;
  const { updated, problems } = await fetchAndSave(
    need.linked,
    day,
    (isins, earliestDates) => amfiFor(day, isins, lookBackDays, earliestDates),
    lookBackDays,
  );
  revalidate();
  return problems.length ? failed(problems.join(' ')) : { ok: true, updated };
}

/**
 * Fast Upstox-only latest price refresh for held stocks and ETFs in the active profile.
 */
export async function refreshUpstoxPrices(): Promise<PriceResult> {
  let profileId: number;
  try {
    profileId = (await requireProfileAccess({ write: true })).activeProfile.id;
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }
  if (!isUpstoxConfigured()) {
    return failed('UPSTOX_ANALYTICS_TOKEN is not configured in .env.local.');
  }
  const held = new Set(
    portfolio(profileId)
      .filter((r) => !r.sold)
      .map((r) => r.asset.id),
  );
  const linked = feedAssets(portfolioData(profileId).assets, true).filter(
    (a) => a.feed === 'nse' && held.has(a.id),
  );
  if (!linked.length) return { ok: true, updated: 0 };
  const { updated, problems } = await fetchAndSave(linked, today(), async () => new Map());
  revalidate();
  return problems.length ? failed(problems.join(' ')) : { ok: true, updated };
}

/**
 * Backfill historical daily closes via Upstox from each stock/ETF's first buy date.
 */
export async function backfillUpstoxPrices(): Promise<PriceResult> {
  let profileId: number;
  try {
    profileId = (await requireProfileAccess({ write: true })).activeProfile.id;
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }
  if (!isUpstoxConfigured()) {
    return failed('UPSTOX_ANALYTICS_TOKEN is not configured in .env.local.');
  }
  const data = portfolioData(profileId);
  const { updated, problems } = await backfillUpstoxHistory(
    data.assets,
    data.txns,
    data.prices,
    today(),
  );
  revalidate();
  return problems.length ? failed(problems.join(' ')) : { ok: true, updated };
}
