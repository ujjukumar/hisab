import { isValidSessionTokenFormat } from './tokens.ts';

const PUBLIC_PATHS = new Set(['/login', '/setup', '/sw.js']);
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

/**
 * Allow only relative in-app paths for post-login `next` redirects.
 * Rejects protocol-relative URLs, backslashes, control characters, and auth/API routes.
 */
export function sanitizeNextPath(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || !raw) return '/';
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || CONTROL_CHAR_RE.test(raw)) {
    return '/';
  }
  try {
    const parsed = new URL(raw, 'http://localhost');
    if (parsed.origin !== 'http://localhost') return '/';
    const p = parsed.pathname;
    if (
      p === '/login' ||
      p.startsWith('/login/') ||
      p === '/setup' ||
      p.startsWith('/setup/') ||
      p === '/api' ||
      p.startsWith('/api/')
    ) {
      return '/';
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return '/';
  }
}

/**
 * Resolve the client-facing origin for proxy redirects (e.g. Tailscale Serve HTTPS forwarding
 * to 127.0.0.1:8787) using already-validated Host / X-Forwarded-Host headers.
 */
export function buildPublicOrigin(input: {
  host: string | null | undefined;
  forwardedHost?: string | null;
  forwardedProto?: string | null;
  fallbackUrl: string;
}): string {
  const fallback = new URL(input.fallbackUrl);
  const protoHeader = input.forwardedProto?.split(',')[0]?.trim().toLowerCase();
  const proto =
    protoHeader === 'https' || protoHeader === 'http'
      ? protoHeader
      : fallback.protocol.replace(':', '');
  const forwarded = input.forwardedHost?.split(',')[0]?.trim();
  const rawHost = forwarded || input.host?.trim() || fallback.host;
  return `${proto}://${rawHost}`;
}

export type AuthGateDecision =
  | { action: 'allow' }
  | { action: 'api-unauthorized' }
  | { action: 'redirect-login'; location: string };

/** Lightweight DB-free cookie gate used by `proxy.ts` after `guardRequest` passes. */
export function evaluateAuthGate(input: {
  pathname: string;
  search: string;
  sessionCookie: string | null | undefined;
  host: string | null | undefined;
  forwardedHost?: string | null;
  forwardedProto?: string | null;
  fallbackUrl: string;
}): AuthGateDecision {
  const { pathname, search } = input;
  if (PUBLIC_PATHS.has(pathname)) return { action: 'allow' };

  if (isValidSessionTokenFormat(input.sessionCookie)) {
    return { action: 'allow' };
  }

  if (pathname === '/api' || pathname.startsWith('/api/')) {
    return { action: 'api-unauthorized' };
  }

  const origin = buildPublicOrigin({
    host: input.host,
    forwardedHost: input.forwardedHost,
    forwardedProto: input.forwardedProto,
    fallbackUrl: input.fallbackUrl,
  });
  const target = new URL('/login', origin);
  const fullPath = `${pathname}${search}`;
  if (fullPath !== '/') {
    const safeNext = sanitizeNextPath(fullPath);
    if (safeNext !== '/') target.searchParams.set('next', safeNext);
  }
  return { action: 'redirect-login', location: target.toString() };
}
