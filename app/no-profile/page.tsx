import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { AuthShell } from '@/components/AuthForm/AuthForm';
import styles from '@/components/AuthForm/AuthForm.module.css';
import { Button, ButtonLink } from '@/components/Button/Button';
import { logoutAction } from '@/lib/actions/auth';
import { requirePageSession } from '@/lib/auth/session';

export const metadata: Metadata = {
  title: 'No profile assigned · Hisaab',
};

export default async function NoProfilePage() {
  const session = await requirePageSession();
  if (session.activeProfile) {
    redirect('/');
  }

  return (
    <AuthShell
      title="No profile assigned"
      sub={`You're signed in as @${session.user.username}, but no household profile is currently shared with your account.`}
    >
      <p className={styles.notice}>
        Ask the household admin to assign a profile to your account before viewing accounts,
        transactions, or investments.
      </p>
      <div className={styles.actions}>
        <ButtonLink variant="secondary" href="/settings#account-security">
          Account &amp; security
        </ButtonLink>
        <form action={logoutAction}>
          <Button type="submit" variant="secondary">
            Sign out
          </Button>
        </form>
      </div>
    </AuthShell>
  );
}
