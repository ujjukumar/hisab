import { describe, expect, it } from 'vitest';
import { BodyTooLargeError, readBodyWithin } from '@/lib/byteLimit';
import { guardRequest } from '@/lib/httpGuard';
import { unzipFirst, zip } from '@/lib/zip';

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
