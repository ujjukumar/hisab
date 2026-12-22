import type { ReactNode } from 'react';
import { requireProfilePage } from '@/lib/auth/session';
import { canWriteProfile } from '@/lib/auth/store';
import { InvestmentDrawerProvider } from '@/components/InvestmentDrawer/InvestmentDrawer';
import { assetOptions } from '@/lib/queries/investments';
import { listAccounts } from '@/lib/queries/money';
import { defaultCompounding } from '@/lib/queries/settings';

/** Every investments page shares one drawer, so row menus and head buttons can open it. */
export default async function InvestmentsLayout({ children }: { children: ReactNode }) {
  const { activeProfile } = await requireProfilePage();
  const profileId = activeProfile.id;
  const accounts = listAccounts(profileId).map(({ id, name, archived, currency }) => ({ id, name, archived, currency }));
  return (
    <InvestmentDrawerProvider
      options={assetOptions(profileId)}
      accounts={accounts}
      compounding={await defaultCompounding(profileId)}
      readOnly={!canWriteProfile(activeProfile.role)}
    >
      {children}
    </InvestmentDrawerProvider>
  );
}
