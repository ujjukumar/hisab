import { redirect } from 'next/navigation';
import { Button, ButtonLink } from '@/components/Button/Button';
import { Card } from '@/components/Card/Card';
import {
  RestoreDrawer,
  SettingRow,
  StartFreshDrawer,
} from '@/components/SettingsForms/SettingsForms';
import { Tag } from '@/components/Tag/Tag';
import { requirePageSession } from '@/lib/auth/session';
import { databaseInfo, isSampleData } from '@/lib/queries/settings';
import styles from '../page.module.css';

export default async function DataSettingsPage() {
  const session = await requirePageSession();
  const isAdmin = session.user.role === 'admin';
  const activeProfile = session.activeProfile;
  if (!isAdmin && !activeProfile) redirect('/settings');

  const sample = isAdmin ? await isSampleData() : false;
  const info = isAdmin ? databaseInfo() : null;

  return (
    <>
      <Card title="Backup & export" sub="Everything is kept in one SQLite file on this computer.">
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
              Saves a copy in your backups folder (
              {info.backupCount === 1 ? '1 saved' : `${info.backupCount} saved`}) and downloads the
              same file. Keep one somewhere safe, such as a USB drive.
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
              A zip with one spreadsheet file per table for {activeProfile.name}. Amounts are in
              paise. To move your data to another computer, use a backup instead.
            </p>
          </SettingRow>
        )}
      </Card>

      {isAdmin && (
        <Card
          className={styles.dangerCard}
          title="Restore & reset"
          sub="A backup is saved automatically before anything changes."
          action={<Tag tone="quiet">Caution</Tag>}
        >
          <SettingRow title="Restore from backup" control={<RestoreDrawer />}>
            <p>
              Replaces all current data with a backup file (.db). The file is checked before
              anything changes.
            </p>
          </SettingRow>
          <SettingRow
            title={
              sample ? 'Remove sample data and start fresh' : 'Delete all data and start fresh'
            }
            control={<StartFreshDrawer sample={sample} />}
          >
            <p>
              {sample
                ? 'Deletes the invented sample accounts, transactions and investments, and puts back the default categories.'
                : 'Deletes every account, transaction, budget and investment, and puts back the default categories.'}{' '}
              Logins and profiles stay intact.
            </p>
          </SettingRow>
        </Card>
      )}
    </>
  );
}
