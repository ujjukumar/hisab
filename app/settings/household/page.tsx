import { redirect } from 'next/navigation';
import {
  FamilyMembersAdminCard,
  ProfilesAdminCard,
} from '@/components/FamilySettings/FamilySettings';
import { requirePageSession } from '@/lib/auth/session';
import { listProfilesForAdmin, listUsersForAdmin } from '@/lib/queries/profiles';

export default async function HouseholdSettingsPage() {
  const session = await requirePageSession();
  if (session.user.role !== 'admin') redirect('/settings');

  const adminProfiles = listProfilesForAdmin();
  const adminUsers = listUsersForAdmin();

  return (
    <>
      <ProfilesAdminCard
        profiles={adminProfiles}
        activeProfileId={session.activeProfile?.id ?? null}
      />
      <FamilyMembersAdminCard
        users={adminUsers}
        profiles={adminProfiles}
        currentUserId={session.user.id}
      />
    </>
  );
}
