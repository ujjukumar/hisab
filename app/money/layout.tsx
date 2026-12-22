import type { ReactNode } from 'react';
import { requireProfilePage } from '@/lib/auth/session';
import { canWriteProfile } from '@/lib/auth/store';
import { PageHead } from '@/components/PageHead/PageHead';
import { Tabs } from '@/components/Tabs/Tabs';
import {
  AddTransactionButton,
  TransactionDrawerProvider,
} from '@/components/TransactionDrawer/TransactionDrawer';
import { MONEY_TABS } from '@/app/nav';
import { monthLabel } from '@/lib/domain/dates';
import { formatINR } from '@/lib/domain/format';
import { listAccounts, listCategories, moneyStrip } from '@/lib/queries/money';
import { spentAndSaved } from './stats';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export default async function MoneyLayout({ children }: { children: ReactNode }) {
  const { activeProfile } = await requireProfilePage();
  const profileId = activeProfile.id;
  const s = moneyStrip(profileId);
  const month = monthLabel(s.month).split(' ')[0];
  const accounts = listAccounts(profileId).map(({ id, name, archived, currency }) => ({ id, name, archived, currency }));

  return (
    <TransactionDrawerProvider
      accounts={accounts}
      categories={listCategories(profileId)}
      readOnly={!canWriteProfile(activeProfile.role)}
    >
      <PageHead
        title="Money"
        actions={<AddTransactionButton />}
        stats={[
          {
            label: `Income in ${month}`,
            value: formatINR(s.income),
            aside: plural(s.incomeCount, 'payment received', 'payments received'),
          },
          ...spentAndSaved(s),
          {
            label: 'In bank and cash',
            value: formatINR(s.bankAndCash),
            aside: plural(s.accountCount, 'account', 'accounts'),
          },
        ]}
        tabs={<Tabs tabs={MONEY_TABS} label="Money sections" />}
      />
      {children}
    </TransactionDrawerProvider>
  );
}
