import { NextResponse, type NextRequest } from 'next/server';
import { evaluateAuthGate } from '@/lib/auth/redirect';
import { SESSION_COOKIE_NAME } from '@/lib/auth/tokens';
import { guardRequest } from '@/lib/httpGuard';

/**
 * Reject a request whose Host isn't this machine's, reject cross-site calls to `/api/*`,
 * and gate unauthenticated requests before reaching pages or route handlers.
 */
export function proxy(request: NextRequest) {
  const host = request.headers.get('host');
  const forwardedHost = request.headers.get('x-forwarded-host');
  const forwardedProto = request.headers.get('x-forwarded-proto');

  const result = guardRequest({
    method: request.method,
    pathname: request.nextUrl.pathname,
    host,
    forwardedHost,
    origin: request.headers.get('origin'),
    secFetchSite: request.headers.get('sec-fetch-site'),
    allowedHosts: (process.env.HISAAB_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((entry) => entry.trim())
      .filter(Boolean),
  });
  if (!result.ok) {
    return new NextResponse('Request blocked.', {
      status: 403,
      headers: { 'Cache-Control': 'no-store' },
    });
  }

  const gate = evaluateAuthGate({
    pathname: request.nextUrl.pathname,
    search: request.nextUrl.search,
    sessionCookie: request.cookies.get(SESSION_COOKIE_NAME)?.value,
    host,
    forwardedHost,
    forwardedProto,
    fallbackUrl: request.url,
  });

  if (gate.action === 'api-unauthorized') {
    return NextResponse.json(
      { error: 'Authentication required.' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  if (gate.action === 'redirect-login') {
    return NextResponse.redirect(gate.location, {
      status: 307,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
}

export const config = {
  matcher: '/((?!_next/static|_next/image|favicon.ico).*)',
};
