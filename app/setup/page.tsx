import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthShell, SetupForm } from '@/components/AuthForm/AuthForm';
import { getSession, getSetupSummary } from '@/lib/auth/session';

export const metadata: Metadata = {
  title: 'Set up Hisaab',
};

export default async function SetupPage() {
  const [session, summary] = await Promise.all([getSession(), Promise.resolve(getSetupSummary())]);
  if (summary.hasUsers) {
    redirect(session ? '/' : '/login');
  }

  return (
    <AuthShell
      title="Set up Hisaab"
      sub="Create the household admin account and name your primary profile."
    >
      <SetupForm
        defaultProfileName={summary.profileName}
        hasExistingData={summary.hasExistingData}
      />
    </AuthShell>
  );
}
