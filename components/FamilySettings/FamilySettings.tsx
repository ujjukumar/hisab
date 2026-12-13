'use client';

import { useRouter } from 'next/navigation';
import { useState, useTransition, type FormEvent } from 'react';
import { Button } from '@/components/Button/Button';
import { Card } from '@/components/Card/Card';
import { Drawer } from '@/components/Drawer/Drawer';
import { FieldError, SelectField, TextField } from '@/components/Field/Field';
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

function initialOf(name: string): string {
  return name.trim().charAt(0).toUpperCase() || 'H';
}

function ColorPicker({
  name,
  defaultValue,
}: {
  name: string;
  defaultValue: string;
}) {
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

const ROLE_LABEL: Record<ProfileRole, string> = {
  owner: 'Owner',
  editor: 'Editor',
  viewer: 'View-only',
};

export function OwnerProfileCard({
  profile,
}: {
  profile: { id: number; name: string; avatarColor: string };
}) {
  const toast = useToast();
  const router = useRouter();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [summary, setSummary] = useState('');
  const [pending, startTransition] = useTransition();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    data.set('profileId', String(profile.id));
    startTransition(async () => {
      const res = await updateProfileAction(data);
      if (!res.ok) {
        setErrors(res.fieldErrors);
        setSummary(Object.keys(res.fieldErrors).length ? '' : res.message);
        return;
      }
      setErrors({});
      setSummary('');
      toast('Profile updated');
      router.refresh();
    });
  }

  return (
    <Card id="profiles" title="Profile" sub="Update the active profile name and colour.">
      <form className={styles.form} onSubmit={onSubmit} noValidate aria-busy={pending}>
        <TextField
          label="Profile name"
          name="name"
          defaultValue={profile.name}
          invalid={Boolean(errors.name)}
        />
        {errors.name && <FieldError>{errors.name}</FieldError>}
        <ColorPicker name="avatarColor" defaultValue={profile.avatarColor} />
        {errors.avatarColor && <FieldError>{errors.avatarColor}</FieldError>}
        {summary && <FieldError>{summary}</FieldError>}
        <Button type="submit" disabled={pending}>
          {pending ? 'Saving…' : 'Save profile'}
        </Button>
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
  const [editing, setEditing] = useState<AdminProfileRow | null>(null);
  const [confirmArchiveId, setConfirmArchiveId] = useState<number | null>(null);
  const [busy, startBusy] = useTransition();

  const [createErrors, setCreateErrors] = useState<Record<string, string>>({});
  const [createSummary, setCreateSummary] = useState('');
  const [editErrors, setEditErrors] = useState<Record<string, string>>({});
  const [editSummary, setEditSummary] = useState('');

  const activeProfiles = profiles.filter((p) => !p.archived);
  const archivedProfiles = profiles.filter((p) => p.archived);

  function runQuick(fn: () => Promise<ActionResult>, done: string) {
    startBusy(async () => {
      const res = await fn();
      if (!res.ok) {
        toast(res.message);
        return;
      }
      setConfirmArchiveId(null);
      toast(done);
      router.refresh();
    });
  }

  function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    startBusy(async () => {
      const res = await createProfileAction(data);
      if (!res.ok) {
        setCreateErrors(res.fieldErrors);
        setCreateSummary(Object.keys(res.fieldErrors).length ? '' : res.message);
        return;
      }
      setCreateErrors({});
      setCreateSummary('');
      form.reset();
      toast('Profile created');
      router.refresh();
    });
  }

  function handleEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    const data = new FormData(event.currentTarget);
    data.set('profileId', String(editing.id));
    startBusy(async () => {
      const res = await updateProfileAction(data);
      if (!res.ok) {
        setEditErrors(res.fieldErrors);
        setEditSummary(Object.keys(res.fieldErrors).length ? '' : res.message);
        return;
      }
      setEditErrors({});
      setEditSummary('');
      setEditing(null);
      toast('Profile updated');
      router.refresh();
    });
  }

  return (
    <Card
      id="profiles"
      title="Profiles"
      sub="Each profile keeps its own accounts, categories, budgets, and investments."
    >
      <div className={styles.list}>
        {activeProfiles.map((p) => {
          const isCurrent = p.id === activeProfileId;
          const canArchive = !p.isDefault && activeProfiles.length > 1;
          return (
            <div key={p.id} className={styles.item}>
              <div className={styles.itemMain}>
                <span
                  className={styles.avatar}
                  style={{ background: `var(--${p.avatarColor})` }}
                  aria-hidden="true"
                >
                  {initialOf(p.name)}
                </span>
                <div className={styles.itemBody}>
                  <div className={styles.itemHead}>
                    <strong>{p.name}</strong>
                    {p.isDefault && <Tag tone="neutral">Primary</Tag>}
                    {isCurrent && <Tag tone="primary">Active</Tag>}
                  </div>
                  <p className={styles.itemMeta}>
                    {p.accountCount} {p.accountCount === 1 ? 'account' : 'accounts'} ·{' '}
                    {p.assetCount} {p.assetCount === 1 ? 'investment' : 'investments'} ·{' '}
                    {p.transactionCount} {p.transactionCount === 1 ? 'transaction' : 'transactions'}{' '}
                    · {p.memberCount} {p.memberCount === 1 ? 'member' : 'members'}
                  </p>
                </div>
              </div>
              <div className={styles.itemActions}>
                {!isCurrent && (
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => runQuick(() => switchProfileAction(p.id), `Switched to ${p.name}`)}
                  >
                    Switch
                  </Button>
                )}
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setEditErrors({});
                    setEditSummary('');
                    setEditing(p);
                  }}
                >
                  Edit
                </Button>
                {canArchive &&
                  (confirmArchiveId === p.id ? (
                    <>
                      <Button
                        variant="secondary"
                        disabled={busy}
                        onClick={() =>
                          runQuick(() => archiveProfileAction(p.id), `${p.name} archived`)
                        }
                      >
                        Confirm archive
                      </Button>
                      <Button
                        variant="secondary"
                        disabled={busy}
                        onClick={() => setConfirmArchiveId(null)}
                      >
                        Cancel
                      </Button>
                    </>
                  ) : (
                    <Button
                      variant="secondary"
                      disabled={busy}
                      onClick={() => setConfirmArchiveId(p.id)}
                    >
                      Archive
                    </Button>
                  ))}
              </div>
            </div>
          );
        })}
      </div>

      {archivedProfiles.length > 0 && (
        <details className={styles.archivedDetails}>
          <summary>Archived profiles ({archivedProfiles.length})</summary>
          <div className={styles.list}>
            {archivedProfiles.map((p) => (
              <div key={p.id} className={styles.item}>
                <div className={styles.itemMain}>
                  <span
                    className={styles.avatar}
                    style={{ background: `var(--${p.avatarColor})` }}
                    aria-hidden="true"
                  >
                    {initialOf(p.name)}
                  </span>
                  <div className={styles.itemBody}>
                    <div className={styles.itemHead}>
                      <strong>{p.name}</strong>
                      <Tag tone="neutral">Archived</Tag>
                    </div>
                    <p className={styles.itemMeta}>
                      {p.accountCount} accounts · {p.assetCount} investments · {p.transactionCount}{' '}
                      transactions
                    </p>
                  </div>
                </div>
                <div className={styles.itemActions}>
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() =>
                      runQuick(() => unarchiveProfileAction(p.id), `${p.name} restored`)
                    }
                  >
                    Restore
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </details>
      )}

      <div className={styles.subSection}>
        <div>
          <h3 className={styles.subTitle}>Add profile</h3>
          <p className={styles.subText}>
            Create a ledger for another family member. Default categories and preferences are set up
            automatically.
          </p>
        </div>
        <form className={styles.form} onSubmit={handleCreate} noValidate aria-busy={busy}>
          <TextField
            label="Profile name"
            name="name"
            placeholder="e.g. Mom, Dad, Joint"
            invalid={Boolean(createErrors.name)}
          />
          {createErrors.name && <FieldError>{createErrors.name}</FieldError>}
          <ColorPicker name="avatarColor" defaultValue="c2" />
          <label className={styles.checkRow}>
            <input type="checkbox" name="switchToNew" defaultChecked />
            Switch to this profile after creating
          </label>
          {createSummary && <FieldError>{createSummary}</FieldError>}
          <Button type="submit" disabled={busy}>
            {busy ? 'Creating…' : 'Create profile'}
          </Button>
        </form>
      </div>

      <Drawer
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing ? `Edit ${editing.name}` : 'Edit profile'}
        footer={
          <div className={styles.drawerFoot}>
            <Button variant="secondary" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button type="submit" form="edit-profile-form" disabled={busy}>
              Save changes
            </Button>
          </div>
        }
      >
        {editing && (
          <form
            id="edit-profile-form"
            key={editing.id}
            className={styles.form}
            onSubmit={handleEdit}
            noValidate
          >
            <TextField
              label="Profile name"
              name="name"
              defaultValue={editing.name}
              invalid={Boolean(editErrors.name)}
            />
            {editErrors.name && <FieldError>{editErrors.name}</FieldError>}
            <ColorPicker name="avatarColor" defaultValue={editing.avatarColor} />
            {editSummary && <FieldError>{editSummary}</FieldError>}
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
  const [managing, setManaging] = useState<AdminUserRow | null>(null);
  const [manageRole, setManageRole] = useState<UserRole>('member');
  const [newRole, setNewRole] = useState<UserRole>('member');
  const [busy, startBusy] = useTransition();

  const [createErrors, setCreateErrors] = useState<Record<string, string>>({});
  const [createSummary, setCreateSummary] = useState('');
  const [editErrors, setEditErrors] = useState<Record<string, string>>({});
  const [editSummary, setEditSummary] = useState('');
  const [resetErrors, setResetErrors] = useState<Record<string, string>>({});
  const [resetSummary, setResetSummary] = useState('');

  const profileById = new Map(profiles.map((p) => [p.id, p]));
  const activeProfiles = profiles.filter((p) => !p.archived);

  function openManage(u: AdminUserRow) {
    setEditErrors({});
    setEditSummary('');
    setResetErrors({});
    setResetSummary('');
    setManageRole(u.role);
    setManaging(u);
  }

  function handleCreateUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    startBusy(async () => {
      const res = await createUserAction(data);
      if (!res.ok) {
        setCreateErrors(res.fieldErrors);
        setCreateSummary(Object.keys(res.fieldErrors).length ? '' : res.message);
        return;
      }
      setCreateErrors({});
      setCreateSummary('');
      form.reset();
      setNewRole('member');
      toast('Family login created');
      router.refresh();
    });
  }

  function handleSaveUser(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!managing) return;
    const formData = new FormData(event.currentTarget);
    const displayName = String(formData.get('displayName') ?? '');
    const role = (formData.get('role') as UserRole) ?? managing.role;
    const isActive =
      managing.id === currentUserId
        ? true
        : formData.get('isActive') === 'on' || formData.get('isActive') === 'true';

    const memberships = activeProfiles.flatMap((p) => {
      const val = formData.get(`role-${p.id}`);
      return typeof val === 'string' && val ? [{ profileId: p.id, role: val as ProfileRole }] : [];
    });

    startBusy(async () => {
      const resUser = await updateUserAction({
        userId: managing.id,
        displayName,
        role,
        isActive,
      });
      if (!resUser.ok) {
        setEditErrors(resUser.fieldErrors);
        setEditSummary(Object.keys(resUser.fieldErrors).length ? '' : resUser.message);
        return;
      }
      if (role === 'member') {
        const resMem = await setUserMembershipsAction({ userId: managing.id, memberships });
        if (!resMem.ok) {
          setEditSummary(resMem.message);
          return;
        }
      }
      setEditErrors({});
      setEditSummary('');
      setManaging(null);
      toast('User updated');
      router.refresh();
    });
  }

  function handleResetPassword(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!managing) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    data.set('userId', String(managing.id));
    startBusy(async () => {
      const res = await adminResetUserPasswordAction(data);
      if (!res.ok) {
        setResetErrors(res.fieldErrors);
        setResetSummary(Object.keys(res.fieldErrors).length ? '' : res.message);
        return;
      }
      setResetErrors({});
      setResetSummary('');
      form.reset();
      toast(`Password reset for @${managing.username}`);
      router.refresh();
    });
  }

  function handleRevokeSessions(user: AdminUserRow) {
    startBusy(async () => {
      const res = await adminRevokeUserSessionsAction(user.id);
      if (!res.ok) {
        toast(res.message);
        return;
      }
      toast(`Signed out all devices for @${user.username}`);
      router.refresh();
    });
  }

  return (
    <Card
      id="family-members"
      title="Family logins"
      sub="Manage who can sign in and which profiles each family member can view or edit."
    >
      <div className={styles.list}>
        {users.map((u) => {
          const isSelf = u.id === currentUserId;
          return (
            <div key={u.id} className={styles.item}>
              <div className={styles.itemMain}>
                <span
                  className={styles.avatar}
                  style={{ background: 'var(--primary)' }}
                  aria-hidden="true"
                >
                  {initialOf(u.displayName)}
                </span>
                <div className={styles.itemBody}>
                  <div className={styles.itemHead}>
                    <strong>{u.displayName}</strong>
                    <Tag tone={u.role === 'admin' ? 'primary' : 'neutral'}>
                      {u.role === 'admin' ? 'Admin' : 'Member'}
                    </Tag>
                    {!u.isActive && <Tag tone="quiet">Disabled</Tag>}
                    {isSelf && <Tag tone="neutral">You</Tag>}
                  </div>
                  <p className={styles.itemMeta}>
                    @{u.username} · {u.activeSessionCount}{' '}
                    {u.activeSessionCount === 1 ? 'active session' : 'active sessions'}
                  </p>
                  {u.role === 'member' && (
                    <div className={styles.chips}>
                      {u.memberships.length > 0 ? (
                        u.memberships.map((m) => {
                          const p = profileById.get(m.profileId);
                          if (!p) return null;
                          return (
                            <span key={m.profileId} className={styles.chip}>
                              {p.name} · {ROLE_LABEL[m.role]}
                            </span>
                          );
                        })
                      ) : (
                        <span className={styles.chip}>No profiles assigned</span>
                      )}
                    </div>
                  )}
                </div>
              </div>
              <div className={styles.itemActions}>
                <Button variant="secondary" disabled={busy} onClick={() => openManage(u)}>
                  Manage
                </Button>
              </div>
            </div>
          );
        })}
      </div>

      <div className={styles.subSection}>
        <div>
          <h3 className={styles.subTitle}>Add family login</h3>
          <p className={styles.subText}>
            Create a login for a family member and choose whether they can view or edit each
            profile.
          </p>
        </div>
        <form className={styles.form} onSubmit={handleCreateUser} noValidate aria-busy={busy}>
          <TextField
            label="Display name"
            name="displayName"
            placeholder="e.g. Meera"
            invalid={Boolean(createErrors.displayName)}
          />
          {createErrors.displayName && <FieldError>{createErrors.displayName}</FieldError>}
          <TextField
            label="Username"
            name="username"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="e.g. meera"
            invalid={Boolean(createErrors.username)}
          />
          {createErrors.username && <FieldError>{createErrors.username}</FieldError>}
          <TextField
            label="Password"
            name="password"
            type="password"
            autoComplete="new-password"
            invalid={Boolean(createErrors.password)}
          />
          {createErrors.password && <FieldError>{createErrors.password}</FieldError>}
          <SelectField
            label="Account role"
            name="role"
            value={newRole}
            onChange={(e) => setNewRole(e.currentTarget.value as UserRole)}
          >
            <option value="member">Member (selected profiles)</option>
            <option value="admin">Admin (all profiles &amp; settings)</option>
          </SelectField>
          {newRole === 'member' && activeProfiles.length > 0 && (
            <div className={styles.matrix}>
              <span className={styles.matrixTitle}>Profile access</span>
              {activeProfiles.map((p) => (
                <label key={p.id} className={styles.matrixRow}>
                  <span>{p.name}</span>
                  <select name={`role-${p.id}`} defaultValue="">
                    <option value="">None</option>
                    <option value="viewer">View-only</option>
                    <option value="editor">Editor</option>
                    <option value="owner">Owner</option>
                  </select>
                </label>
              ))}
            </div>
          )}
          {createSummary && <FieldError>{createSummary}</FieldError>}
          <Button type="submit" disabled={busy}>
            {busy ? 'Creating…' : 'Create login'}
          </Button>
        </form>
      </div>

      <Drawer
        open={managing !== null}
        onClose={() => setManaging(null)}
        title={managing ? `Manage ${managing.displayName}` : 'Manage user'}
        footer={
          <div className={styles.drawerFoot}>
            <Button variant="secondary" onClick={() => setManaging(null)}>
              Cancel
            </Button>
            <Button type="submit" form="manage-user-form" disabled={busy}>
              Save user
            </Button>
          </div>
        }
      >
        {managing && (
          <div key={managing.id}>
            <form id="manage-user-form" className={styles.form} onSubmit={handleSaveUser} noValidate>
              <TextField
                label="Display name"
                name="displayName"
                defaultValue={managing.displayName}
                invalid={Boolean(editErrors.displayName)}
              />
              {editErrors.displayName && <FieldError>{editErrors.displayName}</FieldError>}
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
              {managing.id === currentUserId && (
                <p className={styles.itemMeta}>You cannot change your own role or disable yourself.</p>
              )}
              {managing.id !== currentUserId && (
                <label className={styles.checkRow}>
                  <input type="checkbox" name="isActive" defaultChecked={managing.isActive} />
                  Account active
                </label>
              )}
              {manageRole === 'member' && activeProfiles.length > 0 && (
                <div className={styles.matrix}>
                  <span className={styles.matrixTitle}>Profile access</span>
                  {activeProfiles.map((p) => {
                    const current = managing.memberships.find((m) => m.profileId === p.id)?.role ?? '';
                    return (
                      <label key={p.id} className={styles.matrixRow}>
                        <span>{p.name}</span>
                        <select name={`role-${p.id}`} defaultValue={current}>
                          <option value="">None</option>
                          <option value="viewer">View-only</option>
                          <option value="editor">Editor</option>
                          <option value="owner">Owner</option>
                        </select>
                      </label>
                    );
                  })}
                </div>
              )}
              {editSummary && <FieldError>{editSummary}</FieldError>}
            </form>

            {managing.id !== currentUserId && (
              <>
                <div className={styles.drawerDivider}>
                  <h3 className={styles.subTitle}>Reset password</h3>
                  <form className={styles.form} onSubmit={handleResetPassword} noValidate>
                    <TextField
                      label="New password"
                      name="newPassword"
                      type="password"
                      autoComplete="new-password"
                      invalid={Boolean(resetErrors.newPassword)}
                    />
                    {resetErrors.newPassword && <FieldError>{resetErrors.newPassword}</FieldError>}
                    {resetSummary && <FieldError>{resetSummary}</FieldError>}
                    <Button type="submit" variant="secondary" disabled={busy}>
                      Reset password
                    </Button>
                  </form>
                </div>

                <div className={styles.drawerDivider}>
                  <h3 className={styles.subTitle}>Active sessions</h3>
                  <p className={styles.itemMeta}>
                    {managing.activeSessionCount}{' '}
                    {managing.activeSessionCount === 1 ? 'active session' : 'active sessions'}
                  </p>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={busy || managing.activeSessionCount === 0}
                    onClick={() => handleRevokeSessions(managing)}
                  >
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
