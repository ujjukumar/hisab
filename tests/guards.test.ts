import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { evaluateAuthGate, sanitizeNextPath } from '@/lib/auth/redirect';
import { generateSessionToken, SESSION_COOKIE_NAME } from '@/lib/auth/tokens';
import { BodyTooLargeError, readBodyWithin } from '@/lib/byteLimit';
import { guardRequest } from '@/lib/httpGuard';
import { unzipFirst, zip } from '@/lib/zip';
import { proxy } from '@/proxy';

describe('guardRequest', () => {
  it('allows localhost, loopback, Tailscale *.ts.net and configured hosts', () => {
    expect(guardRequest({ method: 'GET', pathname: '/', host: 'localhost:3000' })).toEqual({ ok: true });
    expect(guardRequest({ method: 'GET', pathname: '/', host: '127.0.0.1:8787' })).toEqual({ ok: true });
    expect(guardRequest({ method: 'GET', pathname: '/', host: '[::1]:3000' })).toEqual({ ok: true });
    expect(
      guardRequest({ method: 'GET', pathname: '/', host: 'myvm.tail276cc3.ts.net' }),
    ).toEqual({ ok: true });
    expect(
      guardRequest({
        method: 'GET',
        pathname: '/',
        host: 'hisaab.internal:3000',
        allowedHosts: ['hisaab.internal'],
      }),
    ).toEqual({ ok: true });
  });

  it('rejects evil, malformed, or comma-spoofed Host and X-Forwarded-Host headers', () => {
    expect(guardRequest({ method: 'GET', pathname: '/', host: 'evil.example' })).toEqual({
      ok: false,
      reason: 'host',
    });
    expect(
      guardRequest({ method: 'GET', pathname: '/', host: 'localhost:3000, evil.example' }),
    ).toEqual({ ok: false, reason: 'host' });
    expect(
      guardRequest({
        method: 'GET',
        pathname: '/',
        host: '127.0.0.1:8787',
        forwardedHost: 'evil.example',
      }),
    ).toEqual({ ok: false, reason: 'host' });
  });

  it('rejects cross-site POST /api/backup and Origin: null', () => {
    expect(
      guardRequest({
        method: 'POST',
        pathname: '/api/backup',
        host: 'localhost:3000',
        origin: 'http://evil.example',
        secFetchSite: 'cross-site',
      }),
    ).toEqual({ ok: false, reason: 'fetch-site' });

    expect(
      guardRequest({
        method: 'POST',
        pathname: '/api/backup',
        host: 'localhost:3000',
        origin: 'null',
        secFetchSite: 'same-origin',
      }),
    ).toEqual({ ok: false, reason: 'origin' });

    expect(
      guardRequest({
        method: 'POST',
        pathname: '/api/backup',
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
        secFetchSite: 'same-origin',
      }),
    ).toEqual({ ok: true });

    expect(
      guardRequest({
        method: 'POST',
        pathname: '/api/backup',
        host: '127.0.0.1:3000',
        forwardedHost: 'box.tail.ts.net',
        origin: 'https://box.tail.ts.net',
        secFetchSite: 'same-origin',
      }),
    ).toEqual({ ok: true });
  });

  it('blocks cross-site GET /api/export/all while allowing direct address-bar downloads', () => {
    expect(
      guardRequest({
        method: 'GET',
        pathname: '/api/export/all',
        host: 'localhost:3000',
        secFetchSite: 'cross-site',
      }),
    ).toEqual({ ok: false, reason: 'fetch-site' });

    expect(
      guardRequest({
        method: 'GET',
        pathname: '/api/export/all',
        host: 'localhost:3000',
        secFetchSite: 'same-site',
      }),
    ).toEqual({ ok: false, reason: 'fetch-site' });

    expect(
      guardRequest({
        method: 'GET',
        pathname: '/api/export/all',
        host: 'localhost:3000',
        secFetchSite: 'none',
      }),
    ).toEqual({ ok: true });
  });
});

describe('byte limits', () => {
  it('rejects oversized response bodies via Content-Length and streamed bytes', async () => {
    const withHeader = new Response('hello world', { headers: { 'Content-Length': '100' } });
    await expect(readBodyWithin(withHeader, 50)).rejects.toBeInstanceOf(BodyTooLargeError);

    const streamed = new Response(new Uint8Array(64));
    await expect(readBodyWithin(streamed, 32)).rejects.toBeInstanceOf(BodyTooLargeError);

    const ok = await readBodyWithin(new Response('ok'), 32);
    expect(ok.toString()).toBe('ok');
  });

  it('rejects zip archives exceeding the uncompressed byte cap', () => {
    const archive = zip([{ name: 'big.txt', text: 'a'.repeat(500) }]);
    expect(() => unzipFirst(archive, 100)).toThrow(/too large/i);
    expect(unzipFirst(archive, 1024).toString()).toBe('a'.repeat(500));
  });
});

describe('sanitizeNextPath and auth proxy gating', () => {
  it('allows safe in-app next paths and rejects open redirects or auth/API routes', () => {
    expect(sanitizeNextPath('/')).toBe('/');
    expect(sanitizeNextPath('/investments?tab=1&group=stocks')).toBe('/investments?tab=1&group=stocks');
    expect(sanitizeNextPath('/money/budgets#food')).toBe('/money/budgets#food');
    expect(sanitizeNextPath(undefined)).toBe('/');
    expect(sanitizeNextPath('')).toBe('/');
    expect(sanitizeNextPath('https://evil.com')).toBe('/');
    expect(sanitizeNextPath('//evil.com')).toBe('/');
    expect(sanitizeNextPath('/\\evil.com')).toBe('/');
    expect(sanitizeNextPath('/foo\nbar')).toBe('/');
    expect(sanitizeNextPath('/login')).toBe('/');
    expect(sanitizeNextPath('/login?next=/')).toBe('/');
    expect(sanitizeNextPath('/setup')).toBe('/');
    expect(sanitizeNextPath('/api/backup')).toBe('/');
  });

  it('redirects unauthenticated pages to /login, handles Tailscale headers, and returns 401 on /api/*', async () => {
    const rootRes = proxy(new NextRequest('http://127.0.0.1:3000/', { headers: { host: '127.0.0.1:3000' } }));
    expect(rootRes?.status).toBe(307);
    expect(rootRes?.headers.get('location')).toBe('http://127.0.0.1:3000/login');

    const nestedRes = proxy(
      new NextRequest('http://127.0.0.1:3000/investments?tab=1', {
        headers: { host: '127.0.0.1:3000' },
      }),
    );
    expect(nestedRes?.status).toBe(307);
    expect(nestedRes?.headers.get('location')).toBe(
      'http://127.0.0.1:3000/login?next=%2Finvestments%3Ftab%3D1',
    );

    const tailscaleRes = proxy(
      new NextRequest('http://127.0.0.1:8787/', {
        headers: {
          host: '127.0.0.1:8787',
          'x-forwarded-host': 'myvm.tail276cc3.ts.net',
          'x-forwarded-proto': 'https',
        },
      }),
    );
    expect(tailscaleRes?.status).toBe(307);
    expect(tailscaleRes?.headers.get('location')).toBe('https://myvm.tail276cc3.ts.net/login');

    const apiRes = proxy(
      new NextRequest('http://127.0.0.1:3000/api/backup', {
        method: 'POST',
        headers: {
          host: '127.0.0.1:3000',
          origin: 'http://127.0.0.1:3000',
          'sec-fetch-site': 'same-origin',
        },
      }),
    );
    expect(apiRes?.status).toBe(401);
    expect(apiRes?.headers.get('cache-control')).toBe('no-store');
    expect(await apiRes?.json()).toEqual({ error: 'Authentication required.' });

    // /login and /setup are allowed without cookie
    expect(
      proxy(new NextRequest('http://127.0.0.1:3000/login', { headers: { host: '127.0.0.1:3000' } })),
    ).toBeUndefined();
    expect(
      proxy(new NextRequest('http://127.0.0.1:3000/setup', { headers: { host: '127.0.0.1:3000' } })),
    ).toBeUndefined();

    // Valid-format cookie passes proxy
    const token = generateSessionToken();
    const authed = proxy(
      new NextRequest('http://127.0.0.1:3000/', {
        headers: {
          host: '127.0.0.1:3000',
          cookie: `${SESSION_COOKIE_NAME}=${token}`,
        },
      }),
    );
    expect(authed).toBeUndefined();

    // Malformed cookie does not pass
    const badGate = evaluateAuthGate({
      pathname: '/',
      search: '',
      sessionCookie: 'bad-token',
      host: '127.0.0.1:3000',
      fallbackUrl: 'http://127.0.0.1:3000/',
    });
    expect(badGate.action).toBe('redirect-login');
  });
});
