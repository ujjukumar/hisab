import { z } from 'zod';

export const PROFILE_COLORS = ['c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8'] as const;
export type ProfileColor = (typeof PROFILE_COLORS)[number];

export const PROFILE_COLOR_LABELS: Record<ProfileColor, string> = {
  c1: 'Ocean blue',
  c2: 'Seafoam',
  c3: 'Terracotta',
  c4: 'Plum',
  c5: 'Ochre',
  c6: 'Slate',
  c7: 'Rose',
  c8: 'Sky',
};

export const profileNameSchema = z
  .string({ error: 'Enter a profile name.' })
  .trim()
  .min(1, 'Enter a profile name.')
  .max(60, 'Use a profile name of 60 characters or fewer.');

export const profileColorSchema = z.enum(PROFILE_COLORS, {
  error: 'Choose a profile colour.',
});

export const profileRoleSchema = z.enum(['owner', 'editor', 'viewer'], {
  error: 'Choose a profile permission.',
});
export type ProfileRole = z.infer<typeof profileRoleSchema>;

export const userRoleSchema = z.enum(['admin', 'member'], {
  error: 'Choose an account role.',
});
export type UserRole = z.infer<typeof userRoleSchema>;
