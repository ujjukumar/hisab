import { Card } from '@/components/Card/Card';
import {
  ChangePasswordDrawer,
  RevokeOtherSessionsForm,
  SettingRow,
} from '@/components/SettingsForms/SettingsForms';
import { Tag } from '@/components/Tag/Tag';
import { requirePageSession } from '@/lib/auth/session';

export default async function AccountSettingsPage() {
  const session = await requirePageSession();
  const isAdmin = session.user.role === 'admin';

  return (
    <Card
      id="account-security"
      title="Account & security"
      sub={`Signed in as ${session.user.displayName} (@${session.user.username}).`}
      action={<Tag tone={isAdmin ? 'primary' : 'neutral'}>{isAdmin ? 'Admin' : 'Member'}</Tag>}
    >
      <SettingRow title="Password" control={<ChangePasswordDrawer />}>
        <p>
          Use at least 8 characters. Updating your password signs out all your other active
          devices.
        </p>
      </SettingRow>
      <SettingRow title="Other devices" control={<RevokeOtherSessionsForm />}>
        <p>
          End every other signed-in session for your account while keeping this browser signed in.
        </p>
      </SettingRow>
    </Card>
  );
}
