import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { PageHead } from '@/components/PageHead/PageHead';
import { Tabs, type Tab } from '@/components/Tabs/Tabs';
import { requirePageSession } from '@/lib/auth/session';

export const metadata: Metadata = {
  title: 'Settings · Hisaab',
};

export default async function SettingsLayout({ children }: { children: ReactNode }) {
  const session = await requirePageSession();
  const isAdmin = session.user.role === 'admin';
  const hasProfile = session.activeProfile !== null;

  const tabs: Tab[] = [
    { href: '/settings', label: 'General' },
    { href: '/settings/account', label: 'Account' },
    ...(isAdmin
      ? [
          { href: '/settings/household', label: 'Household' },
          { href: '/settings/market-data', label: 'Market data' },
        ]
      : []),
    ...(isAdmin || hasProfile ? [{ href: '/settings/data', label: 'Data' }] : []),
  ];

  return (
    <>
      <PageHead title="Settings" tabs={<Tabs tabs={tabs} label="Settings sections" />} />
      <div className="wrap page-body">
        <div className="stack">{children}</div>
      </div>
    </>
  );
}
