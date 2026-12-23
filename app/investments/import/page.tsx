import { ButtonLink } from '@/components/Button/Button';
import { Card } from '@/components/Card/Card';
import { DhanSyncPanel } from '@/components/Investments/DhanSyncPanel';
import { PageHead } from '@/components/PageHead/PageHead';
import { getDhanSyncStatus } from '@/lib/actions/dhanSync';
import { requireProfilePage } from '@/lib/auth/session';
import { canWriteProfile } from '@/lib/auth/store';
import { isUpstoxConfigured } from '@/lib/feeds/upstox';
import { listAccounts } from '@/lib/queries/money';
import { listProfilesForAdmin } from '@/lib/queries/profiles';

export default async function ImportPage() {
  const { activeProfile } = await requireProfilePage();
  if (!canWriteProfile(activeProfile.role)) {
    return (
      <>
        <PageHead title="Import transactions" sub="From your configured Dhan accounts" />
        <div className="wrap page-body">
          <Card
            title="Read-only access"
            sub={`You are viewing ${activeProfile.name} in read-only mode.`}
          >
            <p>
              Ask the household admin for Editor or Owner access on {activeProfile.name} to import
              transactions.
            </p>
            <ButtonLink variant="secondary" href="/investments">
              Back to investments
            </ButtonLink>
          </Card>
        </div>
      </>
    );
  }

  const accounts = listAccounts(activeProfile.id)
    .filter((a) => !a.archived)
    .map(({ id, name }) => ({ id, name }));
  const dhanStatus = await getDhanSyncStatus();
  const dhanAccounts = dhanStatus.ok
    ? dhanStatus.accounts.filter((a) => a.profileId === activeProfile.id)
    : [];
  const profileNames: Record<number, string> = { [activeProfile.id]: activeProfile.name };
  try {
    for (const p of listProfilesForAdmin()) profileNames[p.id] = p.name;
  } catch {
    // Non-admin users only see their active profile name.
  }

  return (
    <>
      <PageHead title="Import transactions" sub="Sync trades and check holdings from Dhan" />
      <div className="wrap page-body">
        <div className="stack">
          <Card
            title="Dhan account sync"
            sub="Automatically fetch settled EOD trades (or live fills) across your configured Dhan accounts."
          >
            <DhanSyncPanel
              accounts={dhanAccounts}
              moneyAccounts={accounts}
              profileNames={profileNames}
              upstoxConfigured={isUpstoxConfigured()}
            />
          </Card>
          <p className="footnote">
            Duplicate trades are skipped automatically when syncing again. Existing manual trades
            are left untouched.
          </p>
        </div>
      </div>
    </>
  );
}
