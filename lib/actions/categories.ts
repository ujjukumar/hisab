'use server';

import { and, eq, inArray, max, ne } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { AuthError, requireProfileAccess } from '@/lib/auth/session';
import { db } from '@/lib/db/client';
import { budgets, categories, transactions } from '@/lib/db/schema';
import { mergeBudgetRows } from '@/lib/domain/budgets';
import type { IsoMonth } from '@/lib/domain/dates';
import {
  categorySchema,
  failed,
  idSchema,
  invalid,
  type ActionResult,
} from '@/lib/validation/money';

function revalidate() {
  revalidatePath('/money', 'layout');
  revalidatePath('/');
}

/**
 * Add a category (id null) or rename / recolour an existing one.
 * The kind never changes after creation, so existing transactions stay valid.
 */
export async function saveCategory(id: number | null, formData: FormData): Promise<ActionResult> {
  let profileId: number;
  try {
    profileId = (await requireProfileAccess({ write: true })).activeProfile.id;
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const parsed = categorySchema.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return invalid(parsed.error);
  const c = parsed.data;
  const existingId = id === null ? null : idSchema.safeParse(id);
  if (existingId && !existingId.success) return failed('That category no longer exists.');

  const result = db.transaction((tx): ActionResult => {
    const current = existingId
      ? tx
          .select()
          .from(categories)
          .where(and(eq(categories.id, existingId.data), eq(categories.profileId, profileId)))
          .get()
      : undefined;
    if (existingId && !current) return failed('That category no longer exists.');
    const kind = current?.kind ?? c.kind;

    const sameName = and(
      eq(categories.profileId, profileId),
      eq(categories.name, c.name),
      eq(categories.kind, kind),
    );
    const clash = tx
      .select({ id: categories.id })
      .from(categories)
      .where(current ? and(sameName, ne(categories.id, current.id)) : sameName)
      .get();
    if (clash)
      return failed(`There is already a category called “${c.name}”. Choose another name.`, 'name');

    if (current) {
      tx.update(categories)
        .set({ name: c.name, color: c.color, updatedAt: new Date().toISOString() })
        .where(and(eq(categories.id, current.id), eq(categories.profileId, profileId)))
        .run();
      return { ok: true, id: current.id };
    }
    const last = tx
      .select({ n: max(categories.sortOrder) })
      .from(categories)
      .where(eq(categories.profileId, profileId))
      .get();
    const row = tx
      .insert(categories)
      .values({ ...c, profileId, sortOrder: (last?.n ?? -1) + 1 })
      .returning({ id: categories.id })
      .get();
    return { ok: true, id: row.id };
  });

  if (result.ok) revalidate();
  return result;
}

export async function setCategoryArchived(id: number, archived: boolean): Promise<ActionResult> {
  let profileId: number;
  try {
    profileId = (await requireProfileAccess({ write: true })).activeProfile.id;
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const parsedId = idSchema.safeParse(id);
  if (!parsedId.success || typeof archived !== 'boolean')
    return failed('That category no longer exists.');
  const row = db.transaction((tx) =>
    tx
      .update(categories)
      .set({ archived: archived ? 1 : 0, updatedAt: new Date().toISOString() })
      .where(and(eq(categories.id, parsedId.data), eq(categories.profileId, profileId)))
      .returning({ id: categories.id })
      .get(),
  );
  if (!row) return failed('That category no longer exists.');
  revalidate();
  return { ok: true, id: row.id };
}

/** Only a category with no transactions and no budgets can be deleted. */
export async function deleteCategory(id: number): Promise<ActionResult> {
  let profileId: number;
  try {
    profileId = (await requireProfileAccess({ write: true })).activeProfile.id;
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const parsedId = idSchema.safeParse(id);
  if (!parsedId.success) return failed('That category no longer exists.');
  const result = db.transaction((tx): ActionResult => {
    const owned = tx
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.id, parsedId.data), eq(categories.profileId, profileId)))
      .get();
    if (!owned) return failed('That category no longer exists.');

    const used =
      tx
        .select({ id: transactions.id })
        .from(transactions)
        .where(and(eq(transactions.profileId, profileId), eq(transactions.categoryId, parsedId.data)))
        .get() ??
      tx
        .select({ id: budgets.id })
        .from(budgets)
        .where(and(eq(budgets.profileId, profileId), eq(budgets.categoryId, parsedId.data)))
        .get();
    if (used)
      return failed('This category has transactions or budgets, so it can only be archived.');
    tx.delete(categories)
      .where(and(eq(categories.id, parsedId.data), eq(categories.profileId, profileId)))
      .run();
    return { ok: true, id: parsedId.data };
  });
  if (result.ok) revalidate();
  return result;
}

/**
 * Fold one category into another of the same kind: its transactions and budgets
 * move across, then it is deleted. Budgets that overlap are added up.
 */
export async function mergeCategory(fromId: number, intoId: number): Promise<ActionResult> {
  let profileId: number;
  try {
    profileId = (await requireProfileAccess({ write: true })).activeProfile.id;
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const from = idSchema.safeParse(fromId);
  const into = idSchema.safeParse(intoId);
  if (!from.success) return failed('That category no longer exists.');
  if (!into.success) return failed('Pick the category to merge into.', 'into');
  if (from.data === into.data) return failed('Pick a different category to merge into.', 'into');

  const result = db.transaction((tx): ActionResult => {
    const source = tx
      .select()
      .from(categories)
      .where(and(eq(categories.id, from.data), eq(categories.profileId, profileId)))
      .get();
    const target = tx
      .select()
      .from(categories)
      .where(and(eq(categories.id, into.data), eq(categories.profileId, profileId)))
      .get();
    if (!source) return failed('That category no longer exists.');
    if (!target) return failed('That category no longer exists.', 'into');
    if (source.kind !== target.kind)
      return failed('A category can only merge into one of the same kind.', 'into');

    const stamp = new Date().toISOString();
    tx.update(transactions)
      .set({ categoryId: target.id, updatedAt: stamp })
      .where(and(eq(transactions.profileId, profileId), eq(transactions.categoryId, source.id)))
      .run();

    const history = (catId: number) =>
      tx
        .select({ startMonth: budgets.startMonth, amount: budgets.amount })
        .from(budgets)
        .where(and(eq(budgets.profileId, profileId), eq(budgets.categoryId, catId)))
        .all() as { startMonth: IsoMonth; amount: number }[];
    const merged = mergeBudgetRows(history(source.id), history(target.id));
    tx.delete(budgets)
      .where(
        and(eq(budgets.profileId, profileId), inArray(budgets.categoryId, [source.id, target.id])),
      )
      .run();
    for (const row of merged) {
      tx.insert(budgets).values({ profileId, categoryId: target.id, ...row }).run();
    }

    tx.delete(categories)
      .where(and(eq(categories.id, source.id), eq(categories.profileId, profileId)))
      .run();
    return { ok: true, id: target.id };
  });

  if (result.ok) revalidate();
  return result;
}
