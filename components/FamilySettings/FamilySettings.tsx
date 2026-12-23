'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition } from 'react';
import { Button } from '@/components/Button/Button';
import { Card } from '@/components/Card/Card';
import { Drawer } from '@/components/Drawer/Drawer';
import { SelectField, TextField } from '@/components/Field/Field';
import { useActionForm } from '@/components/Field/useActionForm';
import { Tag } from '@/components/Tag/Tag';
import { useToast } from '@/components/Toast/Toast';
import {
  archiveProfileAction,
  createProfileAction,
  switchProfileAction,
  unarchiveProfileAction,
  updateProfileAction,
} from '@/lib/actions/profiles';
import {
  adminResetUserPasswordAction,
  adminRevokeUserSessionsAction,
  createUserAction,
  setUserMembershipsAction,
  updateUserAction,
} from '@/lib/actions/users';
import type { AdminProfileRow, AdminUserRow } from '@/lib/queries/profiles';
import {
  PROFILE_COLORS,
  PROFILE_COLOR_LABELS,
  type ProfileRole,
  type UserRole,
} from '@/lib/validation/family';
import type { ActionResult } from '@/lib/validation/money';
import styles from './FamilySettings.module.css';

const initialOf = (name: string) => name.trim().charAt(0).toUpperCase() || 'H';

const ROLE_LABEL: Record<ProfileRole, string> = {
  owner: 'Owner',
  editor: 'Editor',
  viewer: 'View-only',
};

function ColorPicker({ name, defaultValue }: { name: string; defaultValue: string }) {
  return (
    <div>
      <span className={styles.matrixTitle}>Colour</span>
      <div className={styles.swatches} role="radiogroup" aria-label="Profile colour">
        {PROFILE_COLORS.map((c) => (
          <label key={c} className={styles.swatchLabel} title={PROFILE_COLOR_LABELS[c]}>
            <input
              type="radio"
              name={name}
              value={c}
              defaultChecked={defaultValue === c}
              aria-label={PROFILE_COLOR_LABELS[c]}
            />
            <span className={styles.swatchDot} style={{ background: `var(--${c})` }} />
          </label>
        ))}
      </div>
    </div>
  );
}

function ProfileAccessMatrix({
  profiles,
  currentFor,
}: {
  profiles: AdminProfileRow[];
  currentFor?: (profileId: number) => ProfileRole | '';
}) {
  if (!profiles.length) return null;
  return (
    <div className={styles.matrix}>
      <span className={styles.matrixTitle}>Profile access</span>
      {profiles.map((p) => (
        <label key={p.id} className={styles.matrixRow}>
          <span>{p.name}</span>
          <select name={`role-${p.id}`} defaultValue={currentFor ? currentFor(p.id) : ''}>
            <option value="">None</option>
            <option value="viewer">View-only</option>
            <option value="editor">Editor</option>
            <option value="owner">Owner</option>
          </select>
        </label>
      ))}
    </div>
  );
}

function ProfileFormFields({
  defaultName,
  defaultColor,
  form,
}: {
  defaultName?: string;
  defaultColor: string;
  form: ReturnType<typeof useActionForm>;
}) {
  return (
    <>
      <TextField label="Profile name" name="name" defaultValue={defaultName} placeholder={defaultName ? undefined : 'e.g. Mom, Dad, Joint'} {...form.describe('name')} />
      {form.error('name')}
      <ColorPicker name="avatarColor" defaultValue={defaultColor} />
      {form.error('avatarColor')}
    </>
  );
}

export function OwnerProfileCard({
  profile,
}: {
  profile: { id: number; name: string; avatarColor: string };
}) {
  const router = useRouter();
  const f = useActionForm(
    (data) => {
      data.set('profileId', String(profile.id));
      return updateProfileAction(data);
    },
    'Profile updated',
    { reset: false, onSuccess: () => router.refresh() },
  );

  return (
    <Card id="profiles" title="Profile" sub="Update the active profile name and colour.">
      <form className={`${styles.form} ${styles.ownerForm}`} onSubmit={f.submit} noValidate aria-busy={f.pending}>
        <ProfileFormFields defaultName={profile.name} defaultColor={profile.avatarColor} form={f} />
        {f.summary}
        <Button type="submit" disabled={f.pending}>{f.pending ? 'Saving…' : 'Save profile'}</Button>
      </form>
    </Card>
  );
}

export function ProfilesAdminCard({
  profiles,
  activeProfileId,
}: {
  profiles: AdminProfileRow[];
  activeProfileId: number | null;
}) {
  const toast = useToast();
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<AdminProfileRow | null>(null);
  const [confirmArchiveId, setConfirmArchiveId] = useState<number | null>(null);
  const [busy, startBusy] = useTransition();

  const createForm = useActionForm(createProfileAction, 'Profile created', {
    reset: true,
    onSuccess: () => {
      setAdding(false);
      router.refresh();
    },
  });
  const editForm = useActionForm(
    (data) => {
      if (editing) data.set('profileId', String(editing.id));
      return updateProfileAction(data);
    },
    'Profile updated',
    { reset: false, onSuccess: () => { setEditing(null); router.refresh(); } },
  );

  const activeProfiles = profiles.filter((p) => !p.archived);
  const archivedProfiles = profiles.filter((p) => p.archived);

  function runQuick(fn: () => Promise<ActionResult>, done: string) {
    startBusy(async () => {
      const res = await fn();
      if (!res.ok) return toast(res.message);
      setConfirmArchiveId(null);
      toast(done);
      router.refresh();
    });
  }

  const renderProfileRow = (p: AdminProfileRow, archived: boolean) => {
    const isCurrent = p.id === activeProfileId;
    const canArchive = !archived && !p.isDefault && activeProfiles.length > 1;
    return (
      <div key={p.id} className={styles.item}>
        <div className={styles.itemMain}>
          <span className={styles.avatar} style={{ background: `var(--${p.avatarColor})` }} aria-hidden="true">
            {initialOf(p.name)}
          </span>
          <div className={styles.itemBody}>
            <div className={styles.itemHead}>
              <strong>{p.name}</strong>
              {archived ? (
                <Tag tone="neutral">Archived</Tag>
              ) : (
                <>
                  {p.isDefault && <Tag tone="neutral">Primary</Tag>}
                  {isCurrent && <Tag tone="primary">Active</Tag>}
                </>
              )}
            </div>
            <p className={styles.itemMeta}>
              {p.accountCount} {p.accountCount === 1 ? 'account' : 'accounts'} · {p.assetCount}{' '}
              {p.assetCount === 1 ? 'investment' : 'investments'} · {p.transactionCount}{' '}
              {p.transactionCount === 1 ? 'transaction' : 'transactions'}
              {!archived && ` · ${p.memberCount} ${p.memberCount === 1 ? 'member' : 'members'}`}
            </p>
          </div>
        </div>
        <div className={styles.itemActions}>
          {archived ? (
            <Button variant="secondary" disabled={busy} onClick={() => runQuick(() => unarchiveProfileAction(p.id), `${p.name} restored`)}>
              Restore
            </Button>
          ) : (
            <>
              {!isCurrent && (
                <Button variant="secondary" disabled={busy} onClick={() => runQuick(() => switchProfileAction(p.id), `Switched to ${p.name}`)}>
                  Switch
                </Button>
              )}
              <Button variant="secondary" disabled={busy} onClick={() => { editForm.clearErrors(); setEditing(p); }}>
                Edit
              </Button>
              {canArchive &&
                (confirmArchiveId === p.id ? (
                  <>
                    <Button variant="secondary" disabled={busy} onClick={() => runQuick(() => archiveProfileAction(p.id), `${p.name} archived`)}>
                      Confirm archive
                    </Button>
                    <Button variant="secondary" disabled={busy} onClick={() => setConfirmArchiveId(null)}>
                      Cancel
                    </Button>
                  </>
                ) : (
                  <Button variant="secondary" disabled={busy} onClick={() => setConfirmArchiveId(p.id)}>
                    Archive
                  </Button>
                ))}
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <Card
      id="profiles"
      title="Profiles"
      sub="Each profile keeps its own accounts, categories, budgets, and investments."
      action={
        <Button
          variant="secondary"
          icon="plus"
          disabled={busy}
          onClick={() => {
            createForm.clearErrors();
            setAdding(true);
          }}
        >
          Add profile
        </Button>
      }
    >
      <div className={styles.list}>{activeProfiles.map((p) => renderProfileRow(p, false))}</div>
      {archivedProfiles.length > 0 && (
        <details className={styles.archivedDetails}>
          <summary>Archived profiles ({archivedProfiles.length})</summary>
          <div className={styles.list}>{archivedProfiles.map((p) => renderProfileRow(p, true))}</div>
        </details>
      )}

      <Drawer
        open={adding}
        onClose={() => setAdding(false)}
        title="Add profile"
        footer={
          <div className={styles.drawerFoot}>
            <Button variant="secondary" onClick={() => setAdding(false)}>Cancel</Button>
            <Button type="submit" form="create-profile-form" disabled={createForm.pending || busy}>
              {createForm.pending ? 'Creating…' : 'Create profile'}
            </Button>
          </div>
        }
      >
        {adding && (
          <form id="create-profile-form" className={styles.form} onSubmit={createForm.submit} noValidate aria-busy={createForm.pending || busy}>
            <p className={styles.itemMeta}>
              Create a ledger for another family member. Default categories and preferences are set up automatically.
            </p>
            <ProfileFormFields defaultColor="c2" form={createForm} />
            <label className={styles.checkRow}>
              <input type="checkbox" name="switchToNew" defaultChecked />
              Switch to this profile after creating
            </label>
            {createForm.summary}
          </form>
        )}
      </Drawer>

      <Drawer
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing ? `Edit ${editing.name}` : 'Edit profile'}
        footer={
          <div className={styles.drawerFoot}>
            <Button variant="secondary" onClick={() => setEditing(null)}>Cancel</Button>
            <Button type="submit" form="edit-profile-form" disabled={editForm.pending}>Save changes</Button>
          </div>
        }
      >
        {editing && (
          <form id="edit-profile-form" key={editing.id} className={styles.form} onSubmit={editForm.submit} noValidate>
            <ProfileFormFields defaultName={editing.name} defaultColor={editing.avatarColor} form={editForm} />
            {editForm.summary}
          </form>
        )}
      </Drawer>
    </Card>
  );
}

export function FamilyMembersAdminCard({
  users,
  profiles,
  currentUserId,
}: {
  users: AdminUserRow[];
  profiles: AdminProfileRow[];
  currentUserId: number;
}) {
  const toast = useToast();
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [managing, setManaging] = useState<AdminUserRow | null>(null);
  const [manageRole, setManageRole] = useState<UserRole>('member');
  const [newRole, setNewRole] = useState<UserRole>('member');
  const [busy, startBusy] = useTransition();

  const profileById = new Map(profiles.map((p) => [p.id, p]));
  const activeProfiles = profiles.filter((p) => !p.archived);

  const createForm = useActionForm(createUserAction, 'Family login created', {
    reset: true,
    onSuccess: () => {
      setNewRole('member');
      setAdding(false);
      router.refresh();
    },
  });
  const editForm = useActionForm(
    async (formData) => {
      if (!managing) return { ok: false, message: 'No user selected.', fieldErrors: {} };
      const role = (formData.get('role') as UserRole) ?? managing.role;
      const isActive =
        managing.id === currentUserId
          ? true
          : formData.get('isActive') === 'on' || formData.get('isActive') === 'true';
      const resUser = await updateUserAction({
        userId: managing.id,
        displayName: String(formData.get('displayName') ?? ''),
        role,
        isActive,
      });
      if (!resUser.ok) return resUser;
      if (role === 'member') {
        const memberships = activeProfiles.flatMap((p) => {
          const val = formData.get(`role-${p.id}`);
          return typeof val === 'string' && val ? [{ profileId: p.id, role: val as ProfileRole }] : [];
        });
        return setUserMembershipsAction({ userId: managing.id, memberships });
      }
      return resUser;
    },
    'User updated',
    { reset: false, onSuccess: () => { setManaging(null); router.refresh(); } },
  );
  const resetForm = useActionForm(
    (data) => {
      if (managing) data.set('userId', String(managing.id));
      return adminResetUserPasswordAction(data);
    },
    'Password reset',
    { reset: true, onSuccess: () => router.refresh() },
  );

  function openManage(u: AdminUserRow) {
    editForm.clearErrors();
    resetForm.clearErrors();
    setManageRole(u.role);
    setManaging(u);
  }

  function handleRevokeSessions(user: AdminUserRow) {
    startBusy(async () => {
      const res = await adminRevokeUserSessionsAction(user.id);
      if (!res.ok) return toast(res.message);
      toast(`Signed out all devices for @${user.username}`);
      router.refresh();
    });
  }

  return (
    <Card
      id="family-members"
      title="Family logins"
      sub="Manage who can sign in and which profiles each family member can view or edit."
      action={
        <Button
          variant="secondary"
          icon="plus"
          disabled={busy}
          onClick={() => {
            createForm.clearErrors();
            setNewRole('member');
            setAdding(true);
          }}
        >
          Add login
        </Button>
      }
    >
      <div className={styles.list}>
        {users.map((u) => (
          <div key={u.id} className={styles.item}>
            <div className={styles.itemMain}>
              <span className={styles.avatar} style={{ background: 'var(--primary)' }} aria-hidden="true">
                {initialOf(u.displayName)}
              </span>
              <div className={styles.itemBody}>
                <div className={styles.itemHead}>
                  <strong>{u.displayName}</strong>
                  <Tag tone={u.role === 'admin' ? 'primary' : 'neutral'}>{u.role === 'admin' ? 'Admin' : 'Member'}</Tag>
                  {!u.isActive && <Tag tone="quiet">Disabled</Tag>}
                  {u.id === currentUserId && <Tag tone="neutral">You</Tag>}
                </div>
                <p className={styles.itemMeta}>
                  @{u.username} · {u.activeSessionCount} {u.activeSessionCount === 1 ? 'active session' : 'active sessions'}
                </p>
                {u.role === 'member' && (
                  <div className={styles.chips}>
                    {u.memberships.length > 0 ? (
                      u.memberships.map((m) => {
                        const p = profileById.get(m.profileId);
                        return p ? <span key={m.profileId} className={styles.chip}>{p.name} · {ROLE_LABEL[m.role]}</span> : null;
                      })
                    ) : (
                      <span className={styles.chip}>No profiles assigned</span>
                    )}
                  </div>
                )}
              </div>
            </div>
            <div className={styles.itemActions}>
              <Button variant="secondary" disabled={busy} onClick={() => openManage(u)}>Manage</Button>
            </div>
          </div>
        ))}
      </div>

      <Drawer
        open={adding}
        onClose={() => setAdding(false)}
        title="Add family login"
        footer={
          <div className={styles.drawerFoot}>
            <Button variant="secondary" onClick={() => setAdding(false)}>Cancel</Button>
            <Button type="submit" form="create-user-form" disabled={createForm.pending}>
              {createForm.pending ? 'Creating…' : 'Create login'}
            </Button>
          </div>
        }
      >
        {adding && (
          <form id="create-user-form" className={styles.form} onSubmit={createForm.submit} noValidate aria-busy={createForm.pending}>
            <p className={styles.itemMeta}>
              Create a login for a family member and choose whether they can view or edit each profile.
            </p>
            <TextField label="Display name" name="displayName" placeholder="e.g. Meera" {...createForm.describe('displayName')} />
            {createForm.error('displayName')}
            <TextField label="Username" name="username" autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false} placeholder="e.g. meera" {...createForm.describe('username')} />
            {createForm.error('username')}
            <TextField label="Password" name="password" type="password" autoComplete="new-password" {...createForm.describe('password')} />
            {createForm.error('password')}
            <SelectField label="Account role" name="role" value={newRole} onChange={(e) => setNewRole(e.currentTarget.value as UserRole)}>
              <option value="member">Member (selected profiles)</option>
              <option value="admin">Admin (all profiles &amp; settings)</option>
            </SelectField>
            {newRole === 'member' && <ProfileAccessMatrix profiles={activeProfiles} />}
            {createForm.summary}
          </form>
        )}
      </Drawer>

      <Drawer
        open={managing !== null}
        onClose={() => setManaging(null)}
        title={managing ? `Manage ${managing.displayName}` : 'Manage user'}
        footer={
          <div className={styles.drawerFoot}>
            <Button variant="secondary" onClick={() => setManaging(null)}>Cancel</Button>
            <Button type="submit" form="manage-user-form" disabled={editForm.pending}>Save user</Button>
          </div>
        }
      >
        {managing && (
          <div key={managing.id}>
            <form id="manage-user-form" className={styles.form} onSubmit={editForm.submit} noValidate>
              <TextField label="Display name" name="displayName" defaultValue={managing.displayName} {...editForm.describe('displayName')} />
              {editForm.error('displayName')}
              <SelectField
                label="Account role"
                name="role"
                value={manageRole}
                disabled={managing.id === currentUserId}
                onChange={(e) => setManageRole(e.currentTarget.value as UserRole)}
              >
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </SelectField>
              {managing.id === currentUserId ? (
                <p className={styles.itemMeta}>You cannot change your own role or disable yourself.</p>
              ) : (
                <label className={styles.checkRow}>
                  <input type="checkbox" name="isActive" defaultChecked={managing.isActive} />
                  Account active
                </label>
              )}
              {manageRole === 'member' && (
                <ProfileAccessMatrix
                  profiles={activeProfiles}
                  currentFor={(id) => managing.memberships.find((m) => m.profileId === id)?.role ?? ''}
                />
              )}
              {editForm.summary}
            </form>

            {managing.id !== currentUserId && (
              <>
                <div className={styles.drawerDivider}>
                  <h3 className={styles.subTitle}>Reset password</h3>
                  <form className={styles.form} onSubmit={(e) => resetForm.submit(e, `Password reset for @${managing.username}`)} noValidate>
                    <TextField label="New password" name="newPassword" type="password" autoComplete="new-password" {...resetForm.describe('newPassword')} />
                    {resetForm.error('newPassword')}
                    {resetForm.summary}
                    <Button type="submit" variant="secondary" disabled={resetForm.pending}>Reset password</Button>
                  </form>
                </div>

                <div className={styles.drawerDivider}>
                  <h3 className={styles.subTitle}>Active sessions</h3>
                  <p className={styles.itemMeta}>
                    {managing.activeSessionCount} {managing.activeSessionCount === 1 ? 'active session' : 'active sessions'}
                  </p>
                  <Button type="button" variant="secondary" disabled={busy || managing.activeSessionCount === 0} onClick={() => handleRevokeSessions(managing)}>
                    Sign out all devices
                  </Button>
                </div>
              </>
            )}
          </div>
        )}
      </Drawer>
    </Card>
  );
}
