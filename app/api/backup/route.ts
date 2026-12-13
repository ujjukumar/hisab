import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { apiAuthErrorResponse, requireAdmin } from '@/lib/auth/session';
import { makeBackup } from '@/lib/queries/settings';

/** A backup writes a whole file and can be triggered from a form; one every 10 seconds is plenty. */
const MIN_INTERVAL_MS = 10_000;
let lastBackupAt = 0;

/** Back up now: save a copy to data/backups and download the same file. POST, since it writes a file. */
export async function POST() {
  try {
    await requireAdmin();
  } catch (error) {
    return apiAuthErrorResponse(error);
  }
  const now = Date.now();
  const retryAfter = Math.ceil((MIN_INTERVAL_MS - (now - lastBackupAt)) / 1000);
  if (now - lastBackupAt < MIN_INTERVAL_MS) {
    return new Response('Wait a few seconds before backing up again.', {
      status: 429,
      headers: { 'Retry-After': String(retryAfter), 'Cache-Control': 'no-store' },
    });
  }
  lastBackupAt = now;
  const file = makeBackup();
  return new Response(readFileSync(file), {
    headers: {
      'Content-Type': 'application/vnd.sqlite3',
      'Content-Disposition': `attachment; filename="${basename(file)}"`,
      'Cache-Control': 'no-store',
    },
  });
}
