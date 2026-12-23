import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { apiAuthErrorResponse, requireAuth } from '@/lib/auth/session';

/**
 * Serves the self-contained offline diagram from `docs/architecture.html` on demand so it
 * adds zero bundle weight to the rest of the app and stays in sync with the repo doc.
 */
export async function GET() {
  try {
    await requireAuth();
  } catch (error) {
    return apiAuthErrorResponse(error);
  }
  const file = resolve(/*turbopackIgnore: true*/ process.cwd(), 'docs/architecture.html');
  const html = readFileSync(file, 'utf8');
  return new Response(html, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
