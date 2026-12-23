'use server';

import { and, eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { AuthError, requireProfileAccess } from '@/lib/auth/session';
import { db } from '@/lib/db/client';
import {
  accounts,
  assets,
  categories,
  fxRates,
  investmentTransactions,
  prices,
  transactions,
  valuations,
} from '@/lib/db/schema';
import { Decimal } from 'decimal.js';
import { fxForDate, paiseToUsdCents, usdPoolRate } from '@/lib/domain/fx';
import { ACTION_LABELS, actionsFor } from '@/lib/domain/assets';
import { isValidDate, today } from '@/lib/domain/dates';
import { computeHolding, isSold, linkedMoneyRow } from '@/lib/domain/holdings';
import { parsePaise } from '@/lib/domain/money';
import { unitsProblem } from '@/lib/queries/investments';
import { keepForUndo, takeUndo } from '@/lib/undo';
import { assetSchema, investmentTxnSchema, parseDecimal } from '@/lib/validation/investments';
import { failed, idSchema, invalid, type ActionResult } from '@/lib/validation/money';

function revalidate() {
  revalidatePath('/investments', 'layout');
  revalidatePath('/money', 'layout');
  revalidatePath('/');
}

const now = () => new Date().toISOString();

const GONE = 'That investment no longer exists.';

/* ---------- investment transactions ---------- */

/** Add an investment transaction (id null) or change one. `assetId=new` creates the investment too. */
export async function saveInvestmentTxn(
  id: number | null,
  formData: FormData,
): Promise<ActionResult> {
  let profileId: number;
  try {
    profileId = (await requireProfileAccess({ write: true })).activeProfile.id;
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const fields = Object.fromEntries(formData);
  const parsed = investmentTxnSchema.safeParse(fields);
  // The new investment's fields sit in the same form; its note is the transaction's.
  const newAsset = fields.assetId === 'new' ? assetSchema.safeParse({ ...fields, note: '' }) : null;
  if (!parsed.success || (newAsset && !newAsset.success)) {
    return invalid(
      new z.ZodError([...(newAsset?.error?.issues ?? []), ...(parsed.error?.issues ?? [])]),
    );
  }
  const t = parsed.data;
  const existingId = id === null ? null : idSchema.safeParse(id);
  if (existingId && !existingId.success) return failed('That transaction no longer exists.');

  const result = db.transaction((tx): ActionResult => {
    // Everything is checked before anything is written.
    const asset =
      t.assetId === 'new'
        ? null
        : tx
            .select()
            .from(assets)
            .where(and(eq(assets.id, t.assetId), eq(assets.profileId, profileId)))
            .get();
    if (t.assetId !== 'new' && !asset) return failed(GONE, 'assetId');

    const current = existingId
      ? tx
          .select()
          .from(investmentTransactions)
          .where(
            and(
              eq(investmentTransactions.id, existingId.data),
              eq(investmentTransactions.profileId, profileId),
            ),
          )
          .get()
      : null;
    if (existingId && !current) return failed('That transaction no longer exists.');

    const type = asset?.type ?? newAsset?.data?.type ?? 'mutual_fund';
    // An older entry keeps its action even when its kind no longer offers it.
    const kept = current?.action === t.action && current.assetId === asset?.id;
    if (!kept && !actionsFor(type).includes(t.action)) {
      return failed('Choose something this investment can record.', 'action');
    }

    const values = {
      date: t.date,
      action: t.action,
      units: t.units,
      price: t.price,
      sellPrice: t.sellPrice,
      amount: t.amount,
      fees: t.fees,
      splitFrom: t.splitFrom,
      splitTo: t.splitTo,
      platform: t.platform,
      note: t.note,
    };
    if (asset) {
      const problem =
        unitsProblem(profileId, asset.id, {
          remove: current?.id,
          add: { ...values, id: current?.id ?? Number.MAX_SAFE_INTEGER },
        }) ??
        (current && current.assetId !== asset.id
          ? unitsProblem(profileId, current.assetId, { remove: current.id })
          : null);
      if (problem) return failed(problem.message, problem.field);
    } else if (t.action === 'sell') {
      return failed('You only hold 0 units on that date.', 'units');
    }

    const linkedAccount =
      t.accountId
        ? tx
            .select()
            .from(accounts)
            .where(and(eq(accounts.id, t.accountId), eq(accounts.profileId, profileId)))
            .get()
        : null;
    if (t.accountId && !linkedAccount) {
      return failed('That account no longer exists. Choose another.', 'accountId');
    }

    // USD assets keep INR cost above; also store the native dollars and the cost rate
    // behind them (the USD account's running pool average, else its existing/daily rate).
    const assetCurrency = asset?.currency ?? newAsset?.data?.currency ?? 'INR';
    const isUsd = assetCurrency === 'USD';
    let usdRate: string | null = null;
    let usdPrice: string | null = null;
    let usdAmount: number | null = null;
    let usdFees: number | null = null;
    if (isUsd) {
      const unchanged =
        current &&
        current.fxRate &&
        current.price === t.price &&
        current.amount === t.amount &&
        current.fees === t.fees;
      if (unchanged) {
        usdRate = current.fxRate;
        usdPrice = current.usdPrice;
        usdAmount = current.usdAmount;
        usdFees = current.usdFees;
      } else {
        const rates = new Map(
          tx
            .select({ date: fxRates.date, rate: fxRates.rate })
            .from(fxRates)
            .all()
            .map((r) => [r.date, r.rate] as const),
        );
        const daily = fxForDate(rates, t.date);
        let rate: string | null = null;
        if (linkedAccount?.currency === 'USD') {
          const profileAccounts = tx
            .select()
            .from(accounts)
            .where(eq(accounts.profileId, profileId))
            .all();
          const flows = tx
            .select({
              id: transactions.id,
              date: transactions.date,
              type: transactions.type,
              amount: transactions.amount,
              toAmount: transactions.toAmount,
              fxRate: transactions.fxRate,
              accountId: transactions.accountId,
              toAccountId: transactions.toAccountId,
            })
            .from(transactions)
            .where(eq(transactions.profileId, profileId))
            .all();
          const linkedRow = current
            ? tx
                .select({ id: transactions.id })
                .from(transactions)
                .where(
                  and(
                    eq(transactions.investmentTxnId, current.id),
                    eq(transactions.profileId, profileId),
                  ),
                )
                .get()
            : null;
          rate = usdPoolRate(linkedAccount, profileAccounts, flows, daily, {
            beforeDate: t.date,
            excludeId: linkedRow?.id,
          });
        }
        usdRate = rate ?? current?.fxRate ?? daily;
        if (!usdRate) {
          return failed('No USD/INR rate is stored for this date yet. Fetch past prices first.', 'price');
        }
        usdPrice = t.price
          ? new Decimal(t.price).div(usdRate).toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toFixed()
          : null;
        usdAmount = t.amount != null ? paiseToUsdCents(t.amount, usdRate) : null;
        usdFees = paiseToUsdCents(t.fees, usdRate);
      }
    }
    const finalValues = { ...values, fxRate: usdRate, usdPrice, usdAmount, usdFees };
    let categoryId: number | null = null;
    if (t.accountId && (t.action === 'dividend' || t.action === 'interest')) {
      const name = t.action === 'dividend' ? 'Dividends' : 'Interest';
      categoryId =
        tx
          .select({ id: categories.id })
          .from(categories)
          .where(
            and(
              eq(categories.profileId, profileId),
              eq(categories.name, name),
              eq(categories.kind, 'income'),
            ),
          )
          .get()?.id ?? null;
      if (!categoryId) {
        return failed(
          `Add an income category called ${name} to link this to an account, or leave the account empty.`,
          'accountId',
        );
      }
    }

    // Writes.
    const assetId =
      asset?.id ??
      tx
        .insert(assets)
        .values({ ...newAsset!.data!, profileId })
        .returning({ id: assets.id })
        .get().id;
    const assetName = asset?.name ?? newAsset!.data!.name;

    let invId: number;
    if (current) {
      tx.update(investmentTransactions)
        .set({ ...finalValues, assetId, updatedAt: now() })
        .where(
          and(
            eq(investmentTransactions.id, current.id),
            eq(investmentTransactions.profileId, profileId),
          ),
        )
        .run();
      invId = current.id;
    } else {
      invId = tx
        .insert(investmentTransactions)
        .values({ ...finalValues, profileId, assetId })
        .returning({ id: investmentTransactions.id })
        .get().id;
    }

    const linked = tx
      .select()
      .from(transactions)
      .where(
        and(eq(transactions.investmentTxnId, invId), eq(transactions.profileId, profileId)),
      )
      .get();
    if (!t.accountId) {
      if (linked) {
        tx.delete(transactions)
          .where(and(eq(transactions.id, linked.id), eq(transactions.profileId, profileId)))
          .run();
      }
    } else {
      const native =
        isUsd && linkedAccount?.currency === 'USD' && usdAmount !== null
          ? linkedMoneyRow(
              { action: t.action, amount: usdAmount, fees: usdFees ?? 0 },
              t.accountId,
              categoryId,
            )
          : null;
      const row = {
        ...(native ?? linkedMoneyRow(t, t.accountId, categoryId)),
        date: t.date,
        fxRate: native ? usdRate : null,
        toAmount: null,
      };
      const description = `${ACTION_LABELS[t.action]}, ${assetName}`;
      if (linked) {
        // Keep the owner's wording unless the action changed.
        const keep = current?.action === t.action;
        tx.update(transactions)
          .set({
            ...row,
            description: keep ? linked.description : description,
            updatedAt: now(),
          })
          .where(and(eq(transactions.id, linked.id), eq(transactions.profileId, profileId)))
          .run();
      } else {
        tx.insert(transactions)
          .values({
            profileId,
            ...row,
            description,
            note: t.note,
            investmentTxnId: invId,
          })
          .run();
      }
    }
    return { ok: true, id: invId };
  });

  if (result.ok) revalidate();
  return result;
}

/** Delete right away, with its linked Money row, and hand back a token for Undo. */
export async function deleteInvestmentTxn(id: number): Promise<ActionResult> {
  let profileId: number;
  try {
    profileId = (await requireProfileAccess({ write: true })).activeProfile.id;
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const parsedId = idSchema.safeParse(id);
  if (!parsedId.success) return failed('That transaction no longer exists.');

  const result = db.transaction((tx): ActionResult => {
    const inv = tx
      .select()
      .from(investmentTransactions)
      .where(
        and(
          eq(investmentTransactions.id, parsedId.data),
          eq(investmentTransactions.profileId, profileId),
        ),
      )
      .get();
    if (!inv) return failed('That transaction was already deleted.');
    const problem = unitsProblem(profileId, inv.assetId, { remove: inv.id });
    if (problem) return failed(problem.message);
    const linked = tx
      .select()
      .from(transactions)
      .where(and(eq(transactions.investmentTxnId, inv.id), eq(transactions.profileId, profileId)))
      .get();
    // Cascades to the linked Money row.
    tx.delete(investmentTransactions)
      .where(
        and(eq(investmentTransactions.id, inv.id), eq(investmentTransactions.profileId, profileId)),
      )
      .run();
    const undo = keepForUndo(() =>
      db.transaction((tx2) => {
        const ownedAsset = tx2
          .select({ id: assets.id })
          .from(assets)
          .where(and(eq(assets.id, inv.assetId), eq(assets.profileId, inv.profileId)))
          .get();
        if (!ownedAsset) throw new Error('missing-asset');
        if (unitsProblem(inv.profileId, inv.assetId, { add: inv })) throw new Error('oversell');
        tx2.insert(investmentTransactions).values(inv).run();
        if (linked) {
          for (const acctId of [linked.accountId, linked.toAccountId]) {
            if (
              acctId &&
              !tx2
                .select({ id: accounts.id })
                .from(accounts)
                .where(and(eq(accounts.id, acctId), eq(accounts.profileId, inv.profileId)))
                .get()
            ) {
              throw new Error('missing-account');
            }
          }
          tx2.insert(transactions).values(linked).run();
        }
      }),
    profileId);
    return { ok: true, id: inv.id, undo };
  });

  if (result.ok) revalidate();
  return result;
}

export async function undoInvestmentDelete(token: string): Promise<ActionResult> {
  let profileId: number;
  try {
    profileId = (await requireProfileAccess({ write: true })).activeProfile.id;
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const restore = takeUndo(token, profileId);
  if (!restore) return failed('Too late to undo that delete.');
  try {
    restore();
  } catch {
    return failed(
      'Could not undo: a later sale now needs those units, or its account was deleted.',
    );
  }
  revalidate();
  return { ok: true };
}

/* ---------- investments ---------- */

/** Change an investment's details. Its valuation can't change once it has transactions. */
export async function saveAsset(id: number, formData: FormData): Promise<ActionResult> {
  let profileId: number;
  try {
    profileId = (await requireProfileAccess({ write: true })).activeProfile.id;
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const parsedId = idSchema.safeParse(id);
  if (!parsedId.success) return failed(GONE);
  const parsed = assetSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return invalid(parsed.error);
  const a = parsed.data;

  const result = db.transaction((tx): ActionResult => {
    const current = tx
      .select()
      .from(assets)
      .where(and(eq(assets.id, parsedId.data), eq(assets.profileId, profileId)))
      .get();
    if (!current) return failed(GONE);
    const used = tx
      .select({ id: investmentTransactions.id })
      .from(investmentTransactions)
      .where(
        and(
          eq(investmentTransactions.assetId, current.id),
          eq(investmentTransactions.profileId, profileId),
        ),
      )
      .get();
    if (used && current.valuation !== a.valuation) {
      return failed(
        'This investment has transactions, so pick a kind that is valued the same way.',
        'type',
      );
    }
    tx.update(assets)
      .set({ ...a, updatedAt: now() })
      .where(and(eq(assets.id, current.id), eq(assets.profileId, profileId)))
      .run();
    return { ok: true, id: current.id };
  });

  if (result.ok) revalidate();
  return result;
}

/** Archive a sold investment, or restore it. */
export async function setAssetArchived(id: number, archived: boolean): Promise<ActionResult> {
  let profileId: number;
  try {
    profileId = (await requireProfileAccess({ write: true })).activeProfile.id;
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const parsedId = idSchema.safeParse(id);
  if (!parsedId.success) return failed(GONE);

  const result = db.transaction((tx): ActionResult => {
    const asset = tx
      .select()
      .from(assets)
      .where(and(eq(assets.id, parsedId.data), eq(assets.profileId, profileId)))
      .get();
    if (!asset) return failed(GONE);
    if (archived) {
      const txns = tx
        .select()
        .from(investmentTransactions)
        .where(
          and(
            eq(investmentTransactions.assetId, asset.id),
            eq(investmentTransactions.profileId, profileId),
          ),
        )
        .all();
      if (!isSold(computeHolding(txns), asset.valuation)) {
        return failed('Sell or withdraw everything before archiving this investment.');
      }
    }
    tx.update(assets)
      .set({ archived: archived ? 1 : 0, updatedAt: now() })
      .where(and(eq(assets.id, asset.id), eq(assets.profileId, profileId)))
      .run();
    return { ok: true, id: asset.id };
  });

  if (result.ok) revalidate();
  return result;
}

/* ---------- prices and values ---------- */

/**
 * Save new prices (units assets) and statement values (manual assets) for one date.
 * Fields are `u-<assetId>`; empty ones are skipped.
 */
export async function saveUpdates(formData: FormData): Promise<ActionResult> {
  let profileId: number;
  try {
    profileId = (await requireProfileAccess({ write: true })).activeProfile.id;
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const date = String(formData.get('date') ?? '');
  if (!isValidDate(date)) return failed('Pick the date these are from.', 'date');
  if (date > today()) return failed('Pick today or an earlier date.', 'date');

  const entries = [...formData.entries()].flatMap(([key, value]) => {
    const match = /^u-(\d+)$/.exec(key);
    const text = typeof value === 'string' ? value.trim() : '';
    return match && text ? [{ key, assetId: Number(match[1]), text }] : [];
  });
  if (!entries.length) return failed('Enter at least one new price or value.');

  const result = db.transaction((tx): ActionResult => {
    const fieldErrors: Record<string, string> = {};
    const writes: (() => void)[] = [];
    for (const { key, assetId, text } of entries) {
      const asset = tx
        .select()
        .from(assets)
        .where(and(eq(assets.id, assetId), eq(assets.profileId, profileId)))
        .get();
      if (!asset || asset.valuation === 'fd') {
        fieldErrors[key] = asset ? 'Fixed deposits are valued from their rate.' : GONE;
      } else if (asset.valuation === 'units') {
        const price = parseDecimal(text, 6);
        if (!price || Number(price) <= 0) fieldErrors[key] = 'Enter a price greater than zero.';
        else {
          writes.push(() =>
            tx
              .insert(prices)
              .values({ assetId, date, price, fxRate: null, source: 'manual' })
              .onConflictDoUpdate({
                target: [prices.assetId, prices.date],
                set: { price, fxRate: null, source: 'manual', updatedAt: now() },
              })
              .run(),
          );
        }
      } else {
        const value = parsePaise(text);
        if (!value.ok || value.value < 0) fieldErrors[key] = 'Enter a value of zero or more.';
        else {
          writes.push(() =>
            tx
              .insert(valuations)
              .values({ assetId, date, value: value.value })
              .onConflictDoUpdate({
                target: [valuations.assetId, valuations.date],
                set: { value: value.value, updatedAt: now() },
              })
              .run(),
          );
        }
      }
    }
    const first = Object.values(fieldErrors)[0];
    if (first) return { ok: false, message: first, fieldErrors };
    for (const write of writes) write();
    return { ok: true };
  });

  if (result.ok) revalidate();
  return result;
}
