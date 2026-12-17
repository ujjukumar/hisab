import 'server-only';
import { z } from 'zod';

const dhanAccountSchema = z.object({
  key: z.string().trim().min(1),
  profileId: z.number().int().positive(),
  label: z.string().trim().min(1),
  clientId: z.string().trim().min(1),
  pin: z.string().trim().min(1),
  totpSecret: z.string().trim().min(1),
});

const dhanAccountsArraySchema = z
  .array(dhanAccountSchema)
  .superRefine((accounts, ctx) => {
    const keys = new Set<string>();
    const clientIds = new Set<string>();
    for (const [idx, acc] of accounts.entries()) {
      if (keys.has(acc.key)) {
        ctx.addIssue({
          code: 'custom',
          path: [idx, 'key'],
          message: `Duplicate Dhan account key "${acc.key}".`,
        });
      }
      keys.add(acc.key);

      if (clientIds.has(acc.clientId)) {
        ctx.addIssue({
          code: 'custom',
          path: [idx, 'clientId'],
          message: `Duplicate Dhan clientId "${acc.clientId}".`,
        });
      }
      clientIds.add(acc.clientId);
    }
  });

export type DhanAccountConfig = z.infer<typeof dhanAccountSchema>;

export type DhanAccountSummary = {
  key: string;
  profileId: number;
  label: string;
  maskedClientId: string;
};

function maskClientId(clientId: string): string {
  if (clientId.length <= 4) return '••••';
  return `${'•'.repeat(Math.max(4, clientId.length - 4))}${clientId.slice(-4)}`;
}

export function getDhanAccounts(): DhanAccountConfig[] {
  const raw = process.env.DHAN_ACCOUNTS_JSON?.trim();
  if (!raw) return [];

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    throw new Error('DHAN_ACCOUNTS_JSON is not valid JSON.');
  }

  const result = dhanAccountsArraySchema.safeParse(parsedJson);
  if (!result.success) {
    const first = result.error.issues[0];
    throw new Error(`Invalid DHAN_ACCOUNTS_JSON: ${first?.message ?? 'schema mismatch'}`);
  }
  return result.data;
}

export function getDhanAccountSummaries(): DhanAccountSummary[] {
  return getDhanAccounts().map((acc) => ({
    key: acc.key,
    profileId: acc.profileId,
    label: acc.label,
    maskedClientId: maskClientId(acc.clientId),
  }));
}

export function isDhanConfigured(): boolean {
  try {
    return getDhanAccounts().length > 0;
  } catch {
    return false;
  }
}
