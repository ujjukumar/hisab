import { redirect } from 'next/navigation';
import { ButtonLink } from '@/components/Button/Button';
import { Card } from '@/components/Card/Card';
import { AutoPricesSwitch, PastPrices, UpdatePricesButton } from '@/components/Prices/Prices';
import { BenchmarkToggles, SettingRow } from '@/components/SettingsForms/SettingsForms';
import { Tag } from '@/components/Tag/Tag';
import { getDhanSyncStatus } from '@/lib/actions/dhanSync';
import { requirePageSession } from '@/lib/auth/session';
import { BENCHMARK_INDICES, MAX_BENCHMARKS } from '@/lib/domain/benchmarks';
import { isUpstoxConfigured } from '@/lib/feeds/upstox';
import { benchmarkList } from '@/lib/queries/benchmarks';
import { absentPriceKeys, pastPriceDates } from '@/lib/queries/investments';
import { listProfilesForAdmin } from '@/lib/queries/profiles';
import { autoPrices, priceStatus, priceUpdate } from '@/lib/queries/settings';
import styles from '../page.module.css';

export default async function MarketDataSettingsPage() {
  const session = await requirePageSession();
  if (session.user.role !== 'admin') redirect('/settings');

  const [auto, last, dhanStatus] = await Promise.all([
    autoPrices(),
    priceUpdate(),
    getDhanSyncStatus(),
  ]);
  const benchmarks = benchmarkList().map(({ id, code }) => ({ id, code }));
  const full = benchmarks.length >= MAX_BENCHMARKS;
  const upstoxConfigured = isUpstoxConfigured();
  const dhanAccounts = dhanStatus.ok ? dhanStatus.accounts : [];
  const profileNameById = new Map(listProfilesForAdmin().map((p) => [p.id, p.name]));
  const indian = BENCHMARK_INDICES.filter((index) => index.region === 'india');
  const world = BENCHMARK_INDICES.filter((index) => index.region === 'world');

  return (
    <>
      <Card
        title="Prices"
        sub="Stocks and ETFs use the Upstox API; mutual funds use AMFI's daily NAV file."
      >
        <SettingRow title="Automatic prices" control={<AutoPricesSwitch on={auto} />}>
          <p>
            Once a day, when the app opens, funds get their latest NAV from AMFI and stocks and ETFs
            their latest price from Upstox (or NSE/BSE bhavcopy if Upstox is not configured). Prices
            you enter or import are never replaced.
          </p>
        </SettingRow>
        <SettingRow
          title="Update prices now"
          control={<UpdatePricesButton upstoxConfigured={upstoxConfigured} />}
        >
          <p>{last ? priceStatus(last) : 'Prices not updated automatically yet.'}</p>
        </SettingRow>
        <SettingRow
          title="Fetch past prices"
          control={<PastPrices dates={pastPriceDates()} unpublished={absentPriceKeys().size} />}
        >
          <p>
            Fetches daily holding prices for every trading day back to your first purchase. Existing
            prices, weekends, exchange holidays and pre-NAV NFO dates are skipped. A file that
            isn&apos;t out yet is tried on a later run; after three days, a missing file or price
            counts as not published. The estimate appears before starting. Progress and Stop stay
            available on every page; an unfinished run resumes when the app reopens.
          </p>
        </SettingRow>
      </Card>

      <Card
        title="Benchmarks"
        sub={`Compare your gain or loss with stock market indices, each in its own currency. Pick up to ${MAX_BENCHMARKS}.`}
        action={
          <Tag tone={full ? 'primary' : 'neutral'}>
            {benchmarks.length} of {MAX_BENCHMARKS} selected
          </Tag>
        }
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
            Large markets elsewhere. Only the index&rsquo;s own rise and fall is compared, without
            currency changes. Daily closes come from Yahoo Finance; nothing about your holdings is
            sent.
          </p>
        </SettingRow>
      </Card>

      <Card
        title="Broker & market feeds"
        sub="Read-only credentials stay in .env.local and are never stored in the database."
      >
        <SettingRow
          title="Upstox Analytics Token"
          control={
            <Tag tone={upstoxConfigured ? 'primary' : 'quiet'}>
              {upstoxConfigured ? 'Configured' : 'Not configured'}
            </Tag>
          }
        >
          <p>Used for fast latest stock/ETF quotes and first-buy-date historical daily closes.</p>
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
            <ul className={styles.feedList}>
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
    </>
  );
}
