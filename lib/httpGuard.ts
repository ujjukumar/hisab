/**
 * Local-only request checks. The app binds to 127.0.0.1, but a page on another site can still
 * make the browser reach it (DNS rebinding or a plain form post), so check the Host and the
 * browser's own same-origin signal before answering.
 */

export type GuardInput = {
  method: string;
  pathname: string;
  host: string | null | undefined;
  forwardedHost?: string | null;
  origin?: string | null;
  secFetchSite?: string | null;
  allowedHosts?: readonly string[];
};

export type GuardResult =
  | { ok: true }
  | { ok: false; reason: 'host' | 'origin' | 'fetch-site' };

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1']);
const HOST_NAME = /^[a-z0-9.-]+$/;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

type ParsedHost = { name: string; port: string };

/** Lowercase hostname and port from a Host header, or null when it isn't a plain host. */
function parseHost(value: string | null | undefined): ParsedHost | null {
  if (!value) return null;
  const text = value.trim().toLowerCase();
  if (
    !text ||
    text.includes(',') ||
    text.includes(' ') ||
    text.includes('/') ||
    text.includes('\\') ||
    text.includes('@')
  ) {
    return null;
  }
  if (text.startsWith('[')) {
    const close = text.indexOf(']');
    if (close < 0) return null;
    const name = text.slice(1, close);
    const rest = text.slice(close + 1);
    if (!name.includes(':') || (rest && !/^:\d{1,5}$/.test(rest))) return null;
    return { name, port: rest.slice(1) };
  }
  const colon = text.lastIndexOf(':');
  if (colon !== text.indexOf(':')) return null;
  const name = colon >= 0 ? text.slice(0, colon) : text;
  const port = colon >= 0 ? text.slice(colon + 1) : '';
  if (!name || !HOST_NAME.test(name) || (port && !/^\d{1,5}$/.test(port))) return null;
  return { name, port };
}

function hostText(host: ParsedHost): string {
  const name = host.name.includes(':') ? `[${host.name}]` : host.name;
  return host.port ? `${name}:${host.port}` : name;
}

/** Default ports are left out of the browser's Origin header, so leave them out here too. */
function bareHost(host: string): string {
  return host.replace(/:(?:80|443)$/, '');
}

function isAllowed(name: string, allowed: readonly string[]): boolean {
  if (LOCAL_HOSTS.has(name)) return true;
  if (allowed.length > 0) return allowed.includes(name);
  return name.endsWith('.ts.net') && name.length > '.ts.net'.length;
}

function originHost(origin: string): string | null {
  try {
    const url = new URL(origin);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.host.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * Check a request before it reaches a page or route handler. Pages only need the Host check;
 * `/api/*` also rejects cross-site calls, including cross-site reads of the export files.
 */
export function guardRequest(input: GuardInput): GuardResult {
  const host = parseHost(input.host);
  if (!host) return { ok: false, reason: 'host' };

  const allowed = (input.allowedHosts ?? [])
    .map((entry) => parseHost(entry)?.name)
    .filter((name): name is string => Boolean(name));
  if (!isAllowed(host.name, allowed)) return { ok: false, reason: 'host' };

  let effective = host;
  if (input.forwardedHost) {
    const forwarded = parseHost(input.forwardedHost);
    if (!forwarded || !isAllowed(forwarded.name, allowed)) return { ok: false, reason: 'host' };
    effective = forwarded;
  }

  if (input.pathname !== '/api' && !input.pathname.startsWith('/api/')) return { ok: true };

  const site = input.secFetchSite?.toLowerCase();
  if (site === 'cross-site' || site === 'same-site') return { ok: false, reason: 'fetch-site' };

  const origin = input.origin;
  if (origin === 'null') return { ok: false, reason: 'origin' };
  if (origin) {
    const fromOrigin = originHost(origin);
    if (!fromOrigin || bareHost(fromOrigin) !== bareHost(hostText(effective))) {
      return { ok: false, reason: 'origin' };
    }
  }

  if (SAFE_METHODS.has(input.method.toUpperCase())) return { ok: true };
  if (site === 'same-origin') return { ok: true };
  if (!site && origin) return { ok: true };
  return { ok: false, reason: 'fetch-site' };
}
