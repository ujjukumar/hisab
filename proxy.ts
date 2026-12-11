import { NextResponse, type NextRequest } from 'next/server';
import { guardRequest } from '@/lib/httpGuard';

/**
 * Reject a request whose Host isn't this machine's, and reject cross-site calls to `/api/*`.
 * Runs before every page and route handler, so the export and backup endpoints can't be read
 * by a page the owner happens to have open elsewhere.
 */
export function proxy(request: NextRequest) {
  const result = guardRequest({
    method: request.method,
    pathname: request.nextUrl.pathname,
    host: request.headers.get('host'),
    forwardedHost: request.headers.get('x-forwarded-host'),
    origin: request.headers.get('origin'),
    secFetchSite: request.headers.get('sec-fetch-site'),
    allowedHosts: (process.env.HISAAB_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((host) => host.trim())
      .filter(Boolean),
  });
  if (!result.ok) {
    return new NextResponse('Request blocked.', {
      status: 403,
      headers: { 'Cache-Control': 'no-store' },
    });
  }
}

export const config = {
  matcher: '/((?!_next/static|_next/image|favicon.ico).*)',
};
