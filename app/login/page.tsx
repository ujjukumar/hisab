import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthShell, LoginForm } from '@/components/AuthForm/AuthForm';
import { sanitizeNextPath } from '@/lib/auth/redirect';
import { getSession, getSetupSummary } from '@/lib/auth/session';

export const metadata: Metadata = {
  title: 'Sign in · Hisaab',
};

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [session, summary, params] = await Promise.all([
    getSession(),
    Promise.resolve(getSetupSummary()),
    searchParams,
  ]);
  if (!summary.hasUsers) {
    redirect('/setup');
  }
  const rawNext = typeof params.next === 'string' ? params.next : undefined;
  const nextPath = sanitizeNextPath(rawNext);
  if (session) {
    redirect(nextPath);
  }

  return (
    <AuthShell title="Sign in" sub="Enter your username and password to open Hisaab.">
      <LoginForm nextPath={nextPath} />
    </AuthShell>
  );
}
