import { ButtonLink } from '@/components/Button/Button';
import { Card } from '@/components/Card/Card';
import { OwnerProfileCard } from '@/components/FamilySettings/FamilySettings';
import { PreferencesForm, SettingRow } from '@/components/SettingsForms/SettingsForms';
import { requirePageSession } from '@/lib/auth/session';
import { canWriteProfile } from '@/lib/auth/store';
import { databaseInfo, defaultCompounding, financialYearStartMonth } from '@/lib/queries/settings';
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

  const [startMonth, compounding] = await Promise.all([
    activeProfile && canWrite ? financialYearStartMonth(activeProfile.id) : Promise.resolve(4),
    activeProfile && canWrite
      ? defaultCompounding(activeProfile.id)
      : Promise.resolve('quarterly' as const),
  ]);
  const info = isAdmin ? databaseInfo() : null;

  return (
    <>
      {activeProfile && canWrite ? (
        <Card title="Preferences" sub={`Applies to ${activeProfile.name}.`}>
          <SettingRow
            title="Financial year and deposits"
            control={<PreferencesForm startMonth={startMonth} compounding={compounding} />}
          >
            <p>
              The financial year decides which months make up a year on Reports, Money and
              Performance. New fixed deposits start with the compounding you choose here; you can
              still change it for each deposit.
            </p>
          </SettingRow>
        </Card>
      ) : !isAdmin ? (
        <Card
          title="Preferences"
          sub={
            activeProfile
              ? `You are viewing ${activeProfile.name} in read-only mode.`
              : 'No profile is assigned to your login yet.'
          }
          action={
            !activeProfile ? (
              <ButtonLink variant="secondary" href="/settings/account">
                Account &amp; security
              </ButtonLink>
            ) : undefined
          }
        >
          <p className="muted">
            {activeProfile
              ? 'Ask the household admin for Editor or Owner access to change profile preferences.'
              : 'Ask the household admin to share a profile with your account.'}
          </p>
        </Card>
      ) : null}

      {!isAdmin && activeProfile?.role === 'owner' && <OwnerProfileCard profile={activeProfile} />}

      <Card title="Display">
        <SettingRow
          title="Theme and privacy masking"
          control={<span className="muted">Top bar</span>}
        >
          <p>
            Switch between System, Light and Dark colour themes, or blur rupee amounts, using the
            controls in the top bar.
          </p>
        </SettingRow>
      </Card>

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
    </>
  );
}
