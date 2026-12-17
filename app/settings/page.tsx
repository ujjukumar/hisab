import { Button, ButtonLink } from '@/components/Button/Button';
import { Card } from '@/components/Card/Card';
import {
  FamilyMembersAdminCard,
  OwnerProfileCard,
  ProfilesAdminCard,
} from '@/components/FamilySettings/FamilySettings';
import { PageHead } from '@/components/PageHead/PageHead';
import { AutoPricesSwitch, PastPrices, UpdatePricesButton, UpstoxPricesButtons } from '@/components/Prices/Prices';
import { getDhanSyncStatus } from '@/lib/actions/dhanSync';
import { isUpstoxConfigured } from '@/lib/feeds/upstox';
import {
  BenchmarkToggles,
  ChangePasswordForm,
  PreferencesForm,
  RestoreForm,
  RevokeOtherSessionsForm,
  SettingRow,
  StartFreshForm,
} from '@/components/SettingsForms/SettingsForms';
import { requirePageSession } from '@/lib/auth/session';
import { canWriteProfile } from '@/lib/auth/store';
import { BENCHMARK_INDICES, MAX_BENCHMARKS } from '@/lib/domain/benchmarks';
import { benchmarkList } from '@/lib/queries/benchmarks';
import { absentPriceKeys, pastPriceDates } from '@/lib/queries/investments';
import { listProfilesForAdmin, listUsersForAdmin } from '@/lib/queries/profiles';
import {
  autoPrices,
  databaseInfo,
  defaultCompounding,
  financialYearStartMonth,
  isSampleData,
  priceStatus,
  priceUpdate,
} from '@/lib/queries/settings';
import { version } from '@/package.json';
import styles from './page.module.css';

const size = (bytes: number) =>
  bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;

export default async function SettingsPage() {
  const session = await requirePageSession();
  const isAdmin = session.user.role === 'admin';
  const activeProfile = session.activeProfile;
  const canWrite = activeProfile ? canWriteProfile(activeProfile.role) : false;

  const [sample, startMonth, compounding, auto, last] = await Promise.all([
    isAdmin ? isSampleData() : Promise.resolve(false),
    activeProfile ? financialYearStartMonth(activeProfile.id) : Promise.resolve(4),
    activeProfile ? defaultCompounding(activeProfile.id) : Promise.resolve('quarterly' as const),
    isAdmin ? autoPrices() : Promise.resolve(true),
    isAdmin ? priceUpdate() : Promise.resolve(null),
  ]);
  const info = isAdmin ? databaseInfo() : null;
  const adminProfiles = isAdmin ? listProfilesForAdmin() : [];
  const adminUsers = isAdmin ? listUsersForAdmin() : [];
  const benchmarks = isAdmin ? benchmarkList().map(({ id, code }) => ({ id, code })) : [];
  const full = benchmarks.length >= MAX_BENCHMARKS;
  const upstoxConfigured = isUpstoxConfigured();
  const dhanStatus = isAdmin ? await getDhanSyncStatus() : null;
  const dhanAccounts = dhanStatus && dhanStatus.ok ? dhanStatus.accounts : [];
  const profileNameById = new Map(adminProfiles.map((p) => [p.id, p.name]));
  const indian = BENCHMARK_INDICES.filter((index) => index.region === 'india');
  const world = BENCHMARK_INDICES.filter((index) => index.region === 'world');

  return (
    <>
      <PageHead title="Settings" />
      <div className="wrap page-body">
        <div className="stack">
          <Card
            id="account-security"
            title="Account & security"
            sub={`Signed in as ${session.user.displayName} (@${session.user.username}) · ${isAdmin ? 'Admin' : 'Member'}.`}
          >
            <SettingRow title="Change password" control={<ChangePasswordForm />}>
              <p>
                Use at least 8 characters. Updating your password signs out all your other active
                devices.
              </p>
            </SettingRow>
            <SettingRow title="Other devices" control={<RevokeOtherSessionsForm />}>
              <p>
                End every other signed-in session for your account while keeping this browser signed
                in.
              </p>
            </SettingRow>
          </Card>

          {isAdmin ? (
            <>
              <ProfilesAdminCard
                profiles={adminProfiles}
                activeProfileId={activeProfile?.id ?? null}
              />
              <FamilyMembersAdminCard
                users={adminUsers}
                profiles={adminProfiles}
                currentUserId={session.user.id}
              />
            </>
          ) : (
            activeProfile?.role === 'owner' && <OwnerProfileCard profile={activeProfile} />
          )}

          {(isAdmin || activeProfile) && (
            <Card title="Data" sub="Everything is kept in one file on this computer.">
              {isAdmin && info && (
                <SettingRow
                  title="Back up now"
                  control={
                    <form method="post" action="/api/backup">
                      <Button type="submit" variant="secondary" icon="download">
                        Back up now
                      </Button>
                    </form>
                  }
                >
                  <p>
                    Saves a copy to <code>{info.backups}</code> and downloads the same file. Keep
                    one somewhere safe, such as a USB drive.
                  </p>
                </SettingRow>
              )}
              {isAdmin && (
                <SettingRow title="Restore from backup" control={<RestoreForm />}>
                  <p>
                    Replaces all your data with the backup&rsquo;s. The file is checked first, and
                    your current data is saved to the backups folder before anything changes.
                  </p>
                </SettingRow>
              )}
              {activeProfile && canWrite && (
                <SettingRow
                  title="Import from Value Research"
                  control={
                    <ButtonLink variant="secondary" href="/investments/import">
                      Import transactions
                    </ButtonLink>
                  }
                >
                  <p>
                    Adds the fund, stock and ETF buys and sales from a Value Research transaction
                    history (.xls). You check what it adds before anything changes.
                  </p>
                </SettingRow>
              )}
              {activeProfile && (
                <SettingRow
                  title="Export everything as CSV"
                  control={
                    <ButtonLink variant="secondary" icon="download" download href="/api/export/all">
                      Export everything
                    </ButtonLink>
                  }
                >
                  <p>
                    A zip with one spreadsheet file per table, for your own analysis. Amounts are in
                    paise. To move your data to another computer, use a backup instead.
                  </p>
                </SettingRow>
              )}
              {isAdmin && (
                <SettingRow
                  title={
                    sample ? 'Remove sample data and start fresh' : 'Delete all data and start fresh'
                  }
                  control={<StartFreshForm sample={sample} />}
                >
                  <p>
                    {sample
                      ? 'Deletes the invented sample accounts, transactions and investments, and puts back the default categories.'
                      : 'Deletes every account, transaction, budget and investment, and puts back the default categories.'}{' '}
                    A backup is saved first.
                  </p>
                </SettingRow>
              )}
            </Card>
          )}

          {isAdmin && (
            <Card
              title="Prices"
              sub="Only AMFI's, NSE's and BSE's public whole-market files are downloaded. Nothing about your investments is sent."
            >
              <SettingRow title="Automatic prices" control={<AutoPricesSwitch on={auto} />}>
                <p>
                  Once a day, when the app opens, funds get their latest NAV from AMFI and stocks
                  and ETFs their closing price from NSE, or BSE if NSE has no price. It works for
                  investments whose symbol is an ISIN. Prices you enter or import are never
                  replaced.
                </p>
              </SettingRow>
              <SettingRow
                title="Update prices now"
                control={<UpdatePricesButton upstoxConfigured={upstoxConfigured} />}
              >
                <p>{last ? priceStatus(last) : 'Prices not updated automatically yet.'}</p>
              </SettingRow>
              <SettingRow
                title="Upstox live & history"
                control={<UpstoxPricesButtons configured={upstoxConfigured} />}
              >
                <p>
                  Fast latest quotes and first-buy-date historical daily closes for stocks and ETFs
                  via Upstox.
                </p>
              </SettingRow>
              <SettingRow
                title="Fetch past prices"
                control={<PastPrices dates={pastPriceDates()} unpublished={absentPriceKeys().size} />}
              >
                <p>
                  Fetches daily holding prices for every trading day back to your first purchase.
                  Existing prices, weekends, exchange holidays and pre-NAV NFO dates are skipped. A
                  file that isn&apos;t out yet is tried on a later run; after three days, a missing
                  file or price counts as not published. The estimate appears before starting.
                  Progress and Stop stay available on every page; an unfinished run resumes when the
                  app reopens.
                </p>
              </SettingRow>
            </Card>
          )}

          {isAdmin && (
            <Card
              title="Broker & market feeds"
              sub="Read-only credentials stay in .env.local and are never stored in the database."
            >
              <SettingRow
                title="Upstox Analytics Token"
                control={<span className="muted">{upstoxConfigured ? 'Configured' : 'Not configured'}</span>}
              >
                <p>
                  Used for fast latest stock/ETF quotes and first-buy-date historical daily closes.
                </p>
              </SettingRow>
              <SettingRow
                title="Dhan accounts"
                control={
                  <ButtonLink variant="secondary" href="/investments/import">
                    Open Dhan sync
                  </ButtonLink>
                }
              >
                {dhanAccounts.length === 0 ? (
                  <p>
                    No Dhan accounts configured. Set <code>DHAN_ACCOUNTS_JSON</code> in{' '}
                    <code>.env.local</code> to sync trades and check holdings.
                  </p>
                ) : (
                  <ul className="stack">
                    {dhanAccounts.map((acc) => (
                      <li key={acc.key}>
                        <strong>{acc.label}</strong> ({acc.maskedClientId}) → Profile:{' '}
                        {profileNameById.get(acc.profileId) ?? `#${acc.profileId}`} · Last EOD sync:{' '}
                        {acc.lastSyncedDate ?? 'Never'}
                      </li>
                    ))}
                  </ul>
                )}
              </SettingRow>
            </Card>
          )}

          {isAdmin && (
            <Card
              title="Benchmarks"
              sub={`Compare your gain or loss with stock market indices, each in its own currency. Pick up to ${MAX_BENCHMARKS}.`}
            >
              <SettingRow
                title="Indian indices"
                control={<BenchmarkToggles indices={indian} chosen={benchmarks} full={full} />}
              >
                <p>The main indices of NSE and BSE.</p>
              </SettingRow>
              <SettingRow
                title="World indices"
                control={<BenchmarkToggles indices={world} chosen={benchmarks} full={full} />}
              >
                <p>
                  Large markets elsewhere. Only the index&rsquo;s own rise and fall is compared,
                  without currency changes. Daily closes come from Yahoo Finance; nothing about
                  your holdings is sent.
                </p>
              </SettingRow>
            </Card>
          )}

          {activeProfile && canWrite && (
            <Card title="Preferences">
              <SettingRow
                title="Financial year and deposits"
                control={<PreferencesForm startMonth={startMonth} compounding={compounding} />}
              >
                <p>
                  The financial year decides which months make up a year on Reports, Money and
                  Performance. New fixed deposits start with the compounding you choose here; you
                  can still change it for each deposit.
                </p>
              </SettingRow>
            </Card>
          )}

          {isAdmin && info && (
            <Card title="About">
              <dl className={styles.about}>
                <dt>Database file</dt>
                <dd>
                  <code>{info.path}</code>
                  <span className={styles.aboutMeta}>{size(info.bytes)}</span>
                </dd>
                <dt>Backups folder</dt>
                <dd>
                  <code>{info.backups}</code>
                  <span className={styles.aboutMeta}>
                    {info.backupCount === 1 ? '1 backup' : `${info.backupCount} backups`}
                  </span>
                </dd>
                <dt>App version</dt>
                <dd>{version}</dd>
              </dl>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
