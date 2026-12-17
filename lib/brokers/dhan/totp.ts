import 'server-only';
import { createHmac } from 'node:crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function extractSecret(rawSecret: string): string {
  let raw = rawSecret.trim().replace(/^["']|["']$/g, '');
  if (raw.toLowerCase().startsWith('otpauth://')) {
    try {
      const url = new URL(raw);
      raw = url.searchParams.get('secret') ?? '';
    } catch {
      raw = '';
    }
  }
  const clean = raw.replace(/[\s=-]+/g, '').toUpperCase();
  if (!clean) throw new Error('Empty TOTP secret.');
  if (/^\d{1,8}$/.test(clean)) {
    throw new Error('Expected Base32 TOTP secret key, not a numeric OTP code.');
  }
  return clean;
}

function decodeBase32(clean: string): Buffer {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (const ch of clean) {
    const idx = BASE32_ALPHABET.indexOf(ch);
    if (idx === -1) throw new Error('Invalid Base32 character in TOTP secret.');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/**
 * Compute RFC 6238 HMAC-SHA1 6-digit TOTP code from a Base32 secret or `otpauth://` URI.
 */
export function generateTotp(secret: string, nowMs: number = Date.now(), stepSec = 30): string {
  const key = decodeBase32(extractSecret(secret));
  const counter = Math.floor(nowMs / 1000 / stepSec);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter), 0);

  const digest = createHmac('sha1', key).update(msg).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const code =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);

  return String(code % 1_000_000).padStart(6, '0');
}
