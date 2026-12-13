import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const SCRYPT_N = 32768;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LEN = 64;
const SALT_BYTES = 16;
const MAXMEM = 64 * 1024 * 1024;
const HEX_RE = /^[0-9a-f]+$/i;

export const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/;

export const usernameSchema = z
  .string({ error: 'Enter a username.' })
  .trim()
  .toLowerCase()
  .regex(
    USERNAME_RE,
    'Use 2–32 letters, numbers, dots, underscores, or hyphens, starting with a letter or number.',
  );

export const passwordSchema = z
  .string({ error: 'Enter a password.' })
  .min(8, 'Enter a password of at least 8 characters.')
  .max(128, 'Use a password of 128 characters or fewer.')
  .refine((value) => value.trim().length > 0, 'Enter a non-blank password.');

export const displayNameSchema = z
  .string({ error: 'Enter a display name.' })
  .trim()
  .min(1, 'Enter a display name.')
  .max(60, 'Use a display name of 60 characters or fewer.');

export function normalizeUsername(username: string): string {
  return username.trim().toLowerCase();
}

function deriveKey(
  password: string,
  salt: Buffer,
  keylen: number,
  options: { N: number; r: number; p: number; maxmem: number },
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keylen, options, (error, derived) => {
      if (error) reject(error);
      else resolve(derived);
    });
  });
}

/** Hash a password using Node's scrypt with a fresh 16-byte random salt. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const derived = await deriveKey(password, salt, KEY_LEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: MAXMEM,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('hex')}$${derived.toString('hex')}`;
}

/** Verify a password against a stored `scrypt$N$r$p$salt$hash` string in constant time. */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 6) return false;
  const [alg, nStr, rStr, pStr, saltHex, hashHex] = parts;
  if (alg !== 'scrypt' || !nStr || !rStr || !pStr || !saltHex || !hashHex) return false;
  if (!/^\d+$/.test(nStr) || !/^\d+$/.test(rStr) || !/^\d+$/.test(pStr)) return false;

  const N = Number(nStr);
  const r = Number(rStr);
  const p = Number(pStr);
  if (
    !Number.isSafeInteger(N) ||
    !Number.isSafeInteger(r) ||
    !Number.isSafeInteger(p) ||
    N < 1024 ||
    N > 131072 ||
    (N & (N - 1)) !== 0 ||
    r < 1 ||
    r > 32 ||
    p < 1 ||
    p > 16
  ) {
    return false;
  }

  if (
    saltHex.length < 16 ||
    saltHex.length % 2 !== 0 ||
    hashHex.length < 32 ||
    hashHex.length % 2 !== 0 ||
    !HEX_RE.test(saltHex) ||
    !HEX_RE.test(hashHex)
  ) {
    return false;
  }

  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  try {
    const derived = await deriveKey(password, salt, expected.length, {
      N,
      r,
      p,
      maxmem: Math.max(MAXMEM, 256 * N * r),
    });
    return derived.length === expected.length && timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

let dummyHashPromise: Promise<string> | null = null;

function getDummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword('hisaab-dummy-timing-verification-pass');
  return dummyHashPromise;
}

/**
 * Always run scrypt verification even when the user does not exist or is disabled,
 * so login timing does not leak account existence.
 */
export async function verifyPasswordTimingSafe(
  password: string,
  storedHash: string | null | undefined,
): Promise<boolean> {
  if (!storedHash) {
    await verifyPassword(password, await getDummyHash());
    return false;
  }
  return verifyPassword(password, storedHash);
}
