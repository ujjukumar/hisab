import 'server-only';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import type { DhanAccountConfig } from './config';
import { generateTotp } from './totp';

const DHAN_AUTH_URL = 'https://auth.dhan.co/app/generateAccessToken';
const TIMEOUT_MS = 15_000;
const REFRESH_BUFFER_MS = 30 * 60 * 1000; // 30 minutes before expiry
const FALLBACK_TTL_MS = 23 * 60 * 60 * 1000;
const TOKEN_CACHE_FILE = path.join(process.cwd(), '.cache', 'dhan-tokens.json');

export class DhanAuthError extends Error {}

type CachedToken = {
  accessToken: string;
  expiresAtMs: number;
};

const tokenCache = new Map<string, CachedToken>();
const inFlightAuth = new Map<string, Promise<string>>();

const diskCacheSchema = z.record(
  z.string(),
  z.object({
    accessToken: z.string().min(1),
    expiresAtMs: z.number(),
  }),
);

async function readDiskTokens(): Promise<Record<string, CachedToken>> {
  try {
    const raw = await readFile(TOKEN_CACHE_FILE, 'utf8');
    const parsed = diskCacheSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

async function writeDiskTokens(data: Record<string, CachedToken>): Promise<void> {
  try {
    const dir = path.dirname(TOKEN_CACHE_FILE);
    await mkdir(dir, { recursive: true });
    const tmp = `${TOKEN_CACHE_FILE}.tmp`;
    await writeFile(tmp, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
    await rename(tmp, TOKEN_CACHE_FILE);
    if (process.platform !== 'win32') await chmod(TOKEN_CACHE_FILE, 0o600);
  } catch {
    // Non-fatal: in-memory cache still works
  }
}

const authSuccessSchema = z
  .object({
    accessToken: z.string().min(1),
    expiryTime: z.string().optional(),
  })
  .passthrough();

function parseJwtExpiryMs(token: string): number | null {
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
    const payload = JSON.parse(payloadJson) as { exp?: unknown };
    if (typeof payload.exp === 'number' && Number.isFinite(payload.exp)) {
      return payload.exp * 1000;
    }
  } catch {
    return null;
  }
  return null;
}

function parseExpiryMs(accessToken: string, expiryTime?: string): number {
  const jwtExp = parseJwtExpiryMs(accessToken);
  if (jwtExp !== null) return jwtExp;
  if (expiryTime) {
    const parsed = Date.parse(expiryTime);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return Date.now() + FALLBACK_TTL_MS;
}

function extractErrorMsg(data: unknown): string {
  if (data && typeof data === 'object') {
    const obj = data as Record<string, unknown>;
    const msg = obj.errorMessage ?? obj.message ?? obj.internalErrorMessage ?? obj.errorCode;
    if (typeof msg === 'string' && msg.trim()) return msg.trim();
  }
  return 'Authentication failed.';
}

async function mintAccessToken(account: DhanAccountConfig): Promise<CachedToken> {
  let lastStatus = 0;
  let lastMsg = 'Authentication failed.';

  for (const offsetSec of [0, 30, -30]) {
    let otp: string;
    try {
      otp = generateTotp(account.totpSecret, Date.now() + offsetSec * 1000);
    } catch (error) {
      throw new DhanAuthError(
        `Invalid TOTP secret for Dhan account "${account.key}": ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }

    const url = new URL(DHAN_AUTH_URL);
    url.searchParams.set('dhanClientId', account.clientId);
    url.searchParams.set('pin', account.pin);
    url.searchParams.set('totp', otp);

    const res = await fetch(url, {
      method: 'POST',
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    let body: unknown = {};
    try {
      body = await res.json();
    } catch {
      body = {};
    }

    const parsed = authSuccessSchema.safeParse(body);
    if (res.ok && parsed.success) {
      const { accessToken, expiryTime } = parsed.data;
      return {
        accessToken,
        expiresAtMs: parseExpiryMs(accessToken, expiryTime),
      };
    }

    lastStatus = res.status;
    lastMsg = extractErrorMsg(body);
    if (!lastMsg.toLowerCase().includes('invalid totp')) break;
  }

  throw new DhanAuthError(
    `Dhan auth failed for "${account.key}" (${lastStatus}): ${lastMsg}`,
  );
}

export function invalidateDhanToken(accountKey: string): void {
  tokenCache.delete(accountKey);
  void readDiskTokens().then((disk) => {
    if (accountKey in disk) {
      delete disk[accountKey];
      return writeDiskTokens(disk);
    }
  });
}

export async function getDhanAccessToken(account: DhanAccountConfig): Promise<string> {
  const cached = tokenCache.get(account.key);
  if (cached && cached.expiresAtMs - Date.now() > REFRESH_BUFFER_MS) {
    return cached.accessToken;
  }

  const disk = await readDiskTokens();
  const diskEntry = disk[account.key];
  if (diskEntry && diskEntry.expiresAtMs - Date.now() > REFRESH_BUFFER_MS) {
    tokenCache.set(account.key, diskEntry);
    return diskEntry.accessToken;
  }

  const existingFlight = inFlightAuth.get(account.key);
  if (existingFlight) return existingFlight;

  const flight = mintAccessToken(account)
    .then(async (fresh) => {
      tokenCache.set(account.key, fresh);
      const latestDisk = await readDiskTokens();
      latestDisk[account.key] = fresh;
      await writeDiskTokens(latestDisk);
      return fresh.accessToken;
    })
    .finally(() => {
      inFlightAuth.delete(account.key);
    });

  inFlightAuth.set(account.key, flight);
  return flight;
}
