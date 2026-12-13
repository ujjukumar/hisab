import { createHash, randomBytes } from 'node:crypto';

export const SESSION_COOKIE_NAME = 'hisaab_session';
export const SESSION_TTL_DAYS = 30;
export const SESSION_TTL_MS = SESSION_TTL_DAYS * 24 * 60 * 60 * 1000;

const TOKEN_BYTES = 32;
const TOKEN_FORMAT_RE = /^[A-Za-z0-9_-]{43}$/;

export function generateSessionToken(): string {
  return randomBytes(TOKEN_BYTES).toString('base64url');
}

export function hashSessionToken(rawToken: string): string {
  return createHash('sha256').update(rawToken).digest('hex');
}

export function isValidSessionTokenFormat(token: string | null | undefined): token is string {
  return typeof token === 'string' && TOKEN_FORMAT_RE.test(token);
}

/**
 * Enable the Secure cookie flag over HTTPS (such as Tailscale Serve) while leaving it
 * off on local `http://127.0.0.1` / `http://localhost` development and tests.
 */
export function shouldUseSecureCookie(input: {
  forwardedProto?: string | null;
  url?: string | null;
}): boolean {
  const proto = input.forwardedProto?.split(',')[0]?.trim().toLowerCase();
  if (proto === 'https') return true;
  if (proto === 'http') return false;
  if (input.url) {
    try {
      return new URL(input.url).protocol === 'https:';
    } catch {
      return false;
    }
  }
  return false;
}
