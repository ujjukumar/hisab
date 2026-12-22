'use server';

import { and, eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { AuthError, requireProfileAccess } from '@/lib/auth/session';
import { db } from '@/lib/db/client';
import type { Db } from '@/lib/db/connect';
import {
  accounts,
  assets,
  categories,
  fxRates,
  investmentTransactions,
  transactions,
  type InvestmentTransaction,
} from '@/lib/db/schema';
import { fxForDate, impliedFxRate, usdPoolRate } from '@/lib/domain/fx';
import { unitsProblem } from '@/lib/queries/investments';
import { keepForUndo, takeUndo } from '@/lib/undo';
import {
  failed,
  idSchema,
  invalid,
  transactionSchema,
  type ActionResult,
  type TransactionInput,
} from '@/lib/validation/money';

const LINKED = 'This transaction was created by an investment transaction. Change it there.';

function revalidate() {
  revalidatePath('/money', 'layout');
  revalidatePath('/investments', 'layout');
  revalidatePath('/');
}

/** Checks Zod can't make: the category and accounts exist in `profileId` and fit the type. */
function checkReferences(
  conn: Pick<Db, 'select'>,
  profileId: number,
  t: Pick<TransactionInput, 'type' | 'categoryId' | 'accountId' | 'toAccountId'>,
): ActionResult | null {
  if (t.categoryId) {
    const category = conn
      .select()
      .from(categories)
      .where(and(eq(categories.id, t.categoryId), eq(categories.profileId, profileId)))
      .get();
    if (!category) return failed('That category no longer exists. Choose another.', 'categoryId');
    if (category.kind !== t.type) {
      return failed(
        t.type === 'income' ? 'Choose an income category.' : 'Choose a spending category.',
        'categoryId',
      );
    }
  }
  for (const field of ['accountId', 'toAccountId'] as const) {
    const id = t[field];
    if (
      id &&
      !conn
        .select({ id: accounts.id })
        .from(accounts)
        .where(and(eq(accounts.id, id), eq(accounts.profileId, profileId)))
        .get()
    ) {
      return failed('That account no longer exists. Choose another.', field);
    }
  }
  return null;
}

/** Add a transaction (id null) or change an existing one. */
export async function saveTransaction(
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

  const parsed = transactionSchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return invalid(parsed.error);
  const t = parsed.data;
  const existingId = id === null ? null : idSchema.safeParse(id);
  if (existingId && !existingId.success) return failed('That transaction no longer exists.');

  const result = db.transaction((tx): ActionResult => {
    const problem = checkReferences(tx, profileId, t);
    if (problem) return problem;

    const accountRows = tx
      .select()
      .from(accounts)
      .where(eq(accounts.profileId, profileId))
      .all();
    const byId = new Map(accountRows.map((a) => [a.id, a]));
    const rates = new Map(
      tx
        .select({ date: fxRates.date, rate: fxRates.rate })
        .from(fxRates)
        .all()
        .map((r) => [r.date, r.rate] as const),
    );
    let toAmount: number | null = null;
    let fxRate: string | null = null;
    if (t.type === 'transfer' && t.accountId && t.toAccountId) {
      const from = byId.get(t.accountId);
      const to = byId.get(t.toAccountId);
      if (from && to && from.currency !== to.currency) {
        if (!t.toAmount)
          return failed('Enter the amount received in the destination account.', 'toAmount');
        toAmount = t.toAmount;
        fxRate = impliedFxRate(from.currency, t.amount, toAmount);
      } else if (t.toAmount && from && to && from.currency === to.currency) {
        return failed('Both accounts use the same currency, so leave the received amount empty.', 'toAmount');
      }
    } else if (t.type !== 'transfer' && t.accountId) {
      const acct = byId.get(t.accountId);
      if (acct?.currency === 'USD') {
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
        fxRate =
          usdPoolRate(acct, accountRows, flows, fxForDate(rates, t.date), {
            beforeDate: t.date as never,
          }) ?? fxForDate(rates, t.date);
      }
    }
    const values = { ...t, toAmount, fxRate };

    if (!existingId) {
      const row = tx
        .insert(transactions)
        .values({ ...values, profileId })
        .returning({ id: transactions.id })
        .get();
      return { ok: true, id: row.id };
    }
    const current = tx
      .select()
      .from(transactions)
      .where(and(eq(transactions.id, existingId.data), eq(transactions.profileId, profileId)))
      .get();
    if (!current) return failed('That transaction no longer exists.');
    if (current.investmentTxnId) return failed(LINKED);
    tx.update(transactions)
      .set({ ...values, updatedAt: new Date().toISOString() })
      .where(and(eq(transactions.id, current.id), eq(transactions.profileId, profileId)))
      .run();
    return { ok: true, id: current.id };
  });

  if (result.ok) revalidate();
  return result;
}

/* ---------- delete with undo ---------- */

/** Delete right away and hand back a token for Undo. A linked row takes its investment transaction with it. */
export async function deleteTransaction(id: number): Promise<ActionResult> {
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
    const txn = tx
      .select()
      .from(transactions)
      .where(and(eq(transactions.id, parsedId.data), eq(transactions.profileId, profileId)))
      .get();
    if (!txn) return failed('That transaction was already deleted.');
    let investment: InvestmentTransaction | null = null;
    if (txn.investmentTxnId) {
      investment =
        tx
          .select()
          .from(investmentTransactions)
          .where(
            and(
              eq(investmentTransactions.id, txn.investmentTxnId),
              eq(investmentTransactions.profileId, profileId),
            ),
          )
          .get() ?? null;
      const problem =
        investment && unitsProblem(profileId, investment.assetId, { remove: investment.id });
      if (problem) return failed(problem.message);
      // Deleting the investment side cascades to this row.
      tx.delete(investmentTransactions)
        .where(
          and(
            eq(investmentTransactions.id, txn.investmentTxnId),
            eq(investmentTransactions.profileId, profileId),
          ),
        )
        .run();
    }
    tx.delete(transactions)
      .where(and(eq(transactions.id, txn.id), eq(transactions.profileId, profileId)))
      .run();
    // Put it back exactly as it was, same id included.
    const undo = keepForUndo(() =>
      db.transaction((tx2) => {
        const refProblem = checkReferences(tx2, txn.profileId, txn);
        if (refProblem) throw new Error('missing-reference');
        if (investment) {
          const ownedAsset = tx2
            .select({ id: assets.id })
            .from(assets)
            .where(and(eq(assets.id, investment.assetId), eq(assets.profileId, txn.profileId)))
            .get();
          if (!ownedAsset) throw new Error('missing-asset');
          if (unitsProblem(txn.profileId, investment.assetId, { add: investment })) {
            throw new Error('oversell');
          }
          tx2.insert(investmentTransactions).values(investment).run();
        }
        tx2.insert(transactions).values(txn).run();
      }),
    profileId);
    return { ok: true, id: txn.id, undo };
  });

  if (result.ok) revalidate();
  return result;
}

export async function undoDelete(token: string): Promise<ActionResult> {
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
    // Only possible if something it depends on changed in the meantime.
    return failed(
      'Could not undo: its account or category was deleted, or a later sale now needs those units.',
    );
  }
  revalidate();
  return { ok: true };
}
