'use server';

import { and, eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { AuthError, requireAdmin, requireAuth } from '@/lib/auth/session';
import { setSessionActiveProfile } from '@/lib/auth/store';
import { db, sqlite } from '@/lib/db/client';
import { seedProfileDefaults } from '@/lib/db/connect';
import { profileMembers, profiles, sessions } from '@/lib/db/schema';
import { withTransaction } from '@/lib/db/transaction';
import { profileColorSchema, profileNameSchema } from '@/lib/validation/family';
import { failed, idSchema, invalid, type ActionResult } from '@/lib/validation/money';

const createSchema = z.object({
  name: profileNameSchema,
  avatarColor: profileColorSchema,
  switchToNew: z.boolean().optional(),
});

const updateSchema = z.object({
  profileId: idSchema,
  name: profileNameSchema,
  avatarColor: profileColorSchema,
});

function hasDuplicateActiveName(name: string, excludeId?: number): boolean {
  const lower = name.trim().toLowerCase();
  const active = db
    .select({ id: profiles.id, name: profiles.name })
    .from(profiles)
    .where(eq(profiles.archived, 0))
    .all();
  return active.some((p) => p.id !== excludeId && p.name.trim().toLowerCase() === lower);
}

/** Switch the signed-in session's active profile to an authorized, non-archived profile. */
export async function switchProfileAction(profileId: number): Promise<ActionResult> {
  let session;
  try {
    session = await requireAuth();
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const parsed = idSchema.safeParse(profileId);
  if (!parsed.success) return failed('Choose a valid profile.');

  const target = setSessionActiveProfile(db, session.tokenHash, parsed.data);
  if (!target) return failed('That profile is unavailable.');

  revalidatePath('/', 'layout');
  return { ok: true, id: target.id };
}

/** Admin: create a new profile, attach owner membership, and seed default categories & settings. */
export async function createProfileAction(
  input: FormData | { name: string; avatarColor: string; switchToNew?: boolean },
): Promise<ActionResult> {
  let session;
  try {
    session = await requireAdmin();
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const raw =
    input instanceof FormData
      ? {
          name: input.get('name'),
          avatarColor: input.get('avatarColor'),
          switchToNew: input.get('switchToNew') === 'on' || input.get('switchToNew') === 'true',
        }
      : input;

  const parsed = createSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { name, avatarColor, switchToNew } = parsed.data;

  const result = withTransaction(sqlite, (): ActionResult => {
    if (hasDuplicateActiveName(name)) {
      return failed(`There is already an active profile called “${name}”.`, 'name');
    }
    const created = db
      .insert(profiles)
      .values({ name, avatarColor, isDefault: 0, archived: 0 })
      .returning({ id: profiles.id })
      .get();
    db.insert(profileMembers)
      .values({ profileId: created.id, userId: session.user.id, role: 'owner' })
      .onConflictDoNothing()
      .run();
    seedProfileDefaults(sqlite, created.id);
    if (switchToNew) {
      db.update(sessions)
        .set({ activeProfileId: created.id })
        .where(eq(sessions.tokenHash, session.tokenHash))
        .run();
    }
    return { ok: true, id: created.id };
  });

  if (result.ok) revalidatePath('/', 'layout');
  return result;
}

/** Rename or recolor a profile. Allowed for Admin or an explicit `'owner'` of that profile. */
export async function updateProfileAction(
  input: FormData | { profileId: number; name: string; avatarColor: string },
): Promise<ActionResult> {
  let session;
  try {
    session = await requireAuth();
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const raw =
    input instanceof FormData
      ? {
          profileId: input.get('profileId'),
          name: input.get('name'),
          avatarColor: input.get('avatarColor'),
        }
      : input;
  const parsed = updateSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { profileId, name, avatarColor } = parsed.data;

  const isAdmin = session.user.role === 'admin';
  if (!isAdmin) {
    const membership = db
      .select({ role: profileMembers.role })
      .from(profileMembers)
      .where(
        and(eq(profileMembers.profileId, profileId), eq(profileMembers.userId, session.user.id)),
      )
      .get();
    if (!membership || membership.role !== 'owner') {
      return failed('Only an admin or profile owner can edit this profile.');
    }
  }

  const result = withTransaction(sqlite, (): ActionResult => {
    const existing = db.select().from(profiles).where(eq(profiles.id, profileId)).get();
    if (!existing) return failed('That profile no longer exists.');
    if (!isAdmin && existing.archived === 1) {
      return failed('Archived profiles can only be changed by an admin.');
    }
    if (existing.archived === 0 && hasDuplicateActiveName(name, profileId)) {
      return failed(`There is already an active profile called “${name}”.`, 'name');
    }
    db.update(profiles)
      .set({ name, avatarColor, updatedAt: new Date().toISOString() })
      .where(eq(profiles.id, profileId))
      .run();
    return { ok: true, id: profileId };
  });

  if (result.ok) revalidatePath('/', 'layout');
  return result;
}

/** Admin: archive a non-default profile (when >1 active profile remains) and clear stale sessions. */
export async function archiveProfileAction(profileId: number): Promise<ActionResult> {
  try {
    await requireAdmin();
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const parsed = idSchema.safeParse(profileId);
  if (!parsed.success) return failed('That profile no longer exists.');

  const result = withTransaction(sqlite, (): ActionResult => {
    const target = db.select().from(profiles).where(eq(profiles.id, parsed.data)).get();
    if (!target) return failed('That profile no longer exists.');
    if (target.isDefault === 1) return failed('The primary profile cannot be archived.');
    if (target.archived === 1) return failed('That profile is already archived.');

    const activeCount = db
      .select({ id: profiles.id })
      .from(profiles)
      .where(eq(profiles.archived, 0))
      .all().length;
    if (activeCount <= 1) return failed('Keep at least one active profile.');

    db.update(profiles)
      .set({ archived: 1, updatedAt: new Date().toISOString() })
      .where(eq(profiles.id, parsed.data))
      .run();
    db.update(sessions)
      .set({ activeProfileId: null })
      .where(eq(sessions.activeProfileId, parsed.data))
      .run();
    return { ok: true, id: parsed.data };
  });

  if (result.ok) revalidatePath('/', 'layout');
  return result;
}

/** Admin: restore an archived profile if its name does not collide with an active profile. */
export async function unarchiveProfileAction(profileId: number): Promise<ActionResult> {
  try {
    await requireAdmin();
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    throw error;
  }

  const parsed = idSchema.safeParse(profileId);
  if (!parsed.success) return failed('That profile no longer exists.');

  const result = withTransaction(sqlite, (): ActionResult => {
    const target = db.select().from(profiles).where(eq(profiles.id, parsed.data)).get();
    if (!target) return failed('That profile no longer exists.');
    if (target.archived === 0) return { ok: true, id: parsed.data };
    if (hasDuplicateActiveName(target.name, parsed.data)) {
      return failed(
        `An active profile is already called “${target.name}”. Rename it before restoring.`,
      );
    }
    db.update(profiles)
      .set({ archived: 0, updatedAt: new Date().toISOString() })
      .where(eq(profiles.id, parsed.data))
      .run();
    return { ok: true, id: parsed.data };
  });

  if (result.ok) revalidatePath('/', 'layout');
  return result;
}
