'use client';

import { useId, useState, useTransition, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/Button/Button';
import { Drawer } from '@/components/Drawer/Drawer';
import { FieldError, SelectField, TextField } from '@/components/Field/Field';
import { useActionForm } from '@/components/Field/useActionForm';
import { useToast } from '@/components/Toast/Toast';
import {
  addBenchmark,
  removeBenchmark,
} from '@/lib/actions/benchmarks';
import {
  changeOwnPasswordAction,
  revokeOtherSessionsAction,
} from '@/lib/actions/auth';
import { restoreBackup, savePreferences, startFresh } from '@/lib/actions/settings';
import { COMPOUNDING, COMPOUNDING_LABELS } from '@/lib/domain/assets';
import type { BenchmarkIndex } from '@/lib/domain/benchmarks';
import { MONTH_NAMES } from '@/lib/domain/dates';
import styles from './SettingsForms.module.css';

/** One setting: what it does on the left, its control on the right (stacked on phones). */
export function SettingRow({
  title,
  children,
  control,
}: {
  title: string;
  children: ReactNode;
  control: ReactNode;
}) {
  return (
    <section className={styles.row}>
      <div className={styles.text}>
        <h3 className={styles.title}>{title}</h3>
        {children}
      </div>
      <div className={styles.control}>{control}</div>
    </section>
  );
}

export function RestoreDrawer() {
  const router = useRouter();
  const noteId = useId();
  const formId = useId();
  const [open, setOpen] = useState(false);
  const f = useActionForm(restoreBackup, 'Backup restored', {
    reset: true,
    onSuccess: () => {
      setOpen(false);
      router.refresh();
    },
  });
  const fileDesc = f.errors.file ? `e-file ${noteId}` : noteId;

  return (
    <>
      <Button
        variant="secondary"
        className={styles.cautionBtn}
        onClick={() => {
          f.clearErrors();
          setOpen(true);
        }}
      >
        Restore backup
      </Button>
      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        title="Restore from backup"
        footer={
          <div className={styles.drawerFoot}>
            <Button variant="secondary" data-autofocus="" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              form={formId}
              variant="secondary"
              className={styles.dangerBtn}
              disabled={f.pending}
            >
              {f.pending ? 'Restoring…' : 'Restore backup'}
            </Button>
          </div>
        }
      >
        {open && (
          <form id={formId} className={styles.form} onSubmit={f.submit} noValidate aria-busy={f.pending}>
            <p id={noteId} className={styles.warnBox}>
              This replaces all current data across every profile with the selected backup file.
              The file is validated first, and your current database is saved to the backups folder
              before anything changes.
            </p>
            <TextField
              label="Backup file (.db)"
              name="file"
              type="file"
              accept=".db,application/vnd.sqlite3,application/x-sqlite3"
              {...f.describe('file')}
              aria-describedby={fileDesc}
            />
            {f.error('file')}
            {f.summary}
          </form>
        )}
      </Drawer>
    </>
  );
}

export function StartFreshDrawer({ sample }: { sample: boolean }) {
  const router = useRouter();
  const noteId = useId();
  const formId = useId();
  const [open, setOpen] = useState(false);
  const f = useActionForm(
    (data) => startFresh({ confirm: String(data.get('confirm') ?? '') }),
    sample ? 'Sample data removed' : 'All data deleted',
    {
      reset: true,
      onSuccess: () => {
        setOpen(false);
        router.refresh();
      },
    },
  );
  const confirmDesc = f.errors.confirm ? `e-confirm ${noteId}` : noteId;
  const triggerLabel = sample ? 'Remove sample data' : 'Delete all data';

  return (
    <>
      <Button
        variant="secondary"
        className={styles.dangerBtn}
        onClick={() => {
          f.clearErrors();
          setOpen(true);
        }}
      >
        {triggerLabel}
      </Button>
      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        title={sample ? 'Remove sample data?' : 'Delete all data?'}
        footer={
          <div className={styles.drawerFoot}>
            <Button variant="secondary" data-autofocus="" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              form={formId}
              variant="secondary"
              className={styles.dangerBtn}
              disabled={f.pending}
            >
              {f.pending
                ? 'Deleting…'
                : sample
                  ? 'Remove sample data'
                  : 'Delete all data'}
            </Button>
          </div>
        }
      >
        {open && (
          <form id={formId} className={styles.form} onSubmit={f.submit} noValidate aria-busy={f.pending}>
            <p id={noteId} className={styles.warnBox}>
              {sample
                ? 'Deletes the invented sample accounts, transactions, budgets and investments, and restores the default categories.'
                : 'Deletes every account, transaction, budget and investment across all profiles, and restores the default categories.'}{' '}
              Logins and profiles stay intact, and a backup is saved first.
            </p>
            <TextField
              label="Type DELETE to confirm"
              name="confirm"
              autoComplete="off"
              autoCorrect="off"
              autoCapitalize="characters"
              spellCheck={false}
              {...f.describe('confirm')}
              aria-describedby={confirmDesc}
            />
            {f.error('confirm')}
            {f.summary}
          </form>
        )}
      </Drawer>
    </>
  );
}

export function PreferencesForm({
  startMonth,
  compounding,
}: {
  startMonth: number;
  compounding: (typeof COMPOUNDING)[number];
}) {
  const f = useActionForm(savePreferences, 'Preferences saved', { reset: false });
  return (
    <form className={styles.form} onSubmit={f.submit} noValidate aria-busy={f.pending}>
      <SelectField
        label="Financial year starts in"
        name="financialYearStartMonth"
        defaultValue={String(startMonth)}
        {...f.describe('financialYearStartMonth')}
      >
        {MONTH_NAMES.map((m, i) => (
          <option key={m} value={i + 1}>
            {m}
          </option>
        ))}
      </SelectField>
      {f.error('financialYearStartMonth')}
      <SelectField
        label="New fixed deposits compound"
        name="defaultCompounding"
        defaultValue={compounding}
        {...f.describe('defaultCompounding')}
      >
        {COMPOUNDING.map((c) => (
          <option key={c} value={c}>
            {COMPOUNDING_LABELS[c]}
          </option>
        ))}
      </SelectField>
      {f.error('defaultCompounding')}
      {f.summary}
      <Button type="submit" disabled={f.pending}>
        Save preferences
      </Button>
    </form>
  );
}

/** Index pills: pressing one starts or stops comparing with it. */
export function BenchmarkToggles({ indices, chosen, full }: {
  indices: readonly BenchmarkIndex[];
  chosen: readonly { id: number; code: string }[];
  full: boolean;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [, startTransition] = useTransition();

  function toggle(index: BenchmarkIndex) {
    const existing = chosen.find((item) => item.code === index.code);
    const data = new FormData();
    if (existing) data.set('id', String(existing.id));
    else data.set('code', index.code);
    setBusy(index.code);
    setError('');
    startTransition(async () => {
      const result = await (existing ? removeBenchmark(data) : addBenchmark(data));
      setBusy(null);
      if (!result.ok) {
        setError(result.message);
        return;
      }
      toast(existing ? `Stopped comparing with ${index.name}` : `Comparing with ${index.name}`);
    });
  }

  return <div className={styles.form}>
    <div className={styles.indices} role="group" aria-label="Indices">
      {indices.map((index) => {
        const on = chosen.some((item) => item.code === index.code);
        return <button key={index.code} type="button" aria-pressed={on} title={index.market}
          aria-busy={busy === index.code} disabled={busy !== null || (!on && full)}
          onClick={() => toggle(index)}>
          {index.name}
        </button>;
      })}
    </div>
    {error && <FieldError>{error}</FieldError>}
  </div>;
}

export function ChangePasswordDrawer() {
  const formId = useId();
  const [open, setOpen] = useState(false);
  const f = useActionForm(changeOwnPasswordAction, 'Password updated', {
    reset: true,
    onSuccess: () => setOpen(false),
  });

  return (
    <>
      <Button
        variant="secondary"
        onClick={() => {
          f.clearErrors();
          setOpen(true);
        }}
      >
        Change password
      </Button>
      <Drawer
        open={open}
        onClose={() => setOpen(false)}
        title="Change password"
        footer={
          <div className={styles.drawerFoot}>
            <Button variant="secondary" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form={formId} disabled={f.pending}>
              {f.pending ? 'Updating…' : 'Update password'}
            </Button>
          </div>
        }
      >
        {open && (
          <form id={formId} className={styles.form} onSubmit={f.submit} noValidate aria-busy={f.pending}>
            <TextField
              label="Current password"
              name="currentPassword"
              type="password"
              autoComplete="current-password"
              data-autofocus=""
              {...f.describe('currentPassword')}
            />
            {f.error('currentPassword')}
            <TextField
              label="New password"
              name="newPassword"
              type="password"
              autoComplete="new-password"
              {...f.describe('newPassword')}
            />
            {f.error('newPassword')}
            <TextField
              label="Confirm new password"
              name="confirmPassword"
              type="password"
              autoComplete="new-password"
              {...f.describe('confirmPassword')}
            />
            {f.error('confirmPassword')}
            {f.summary}
          </form>
        )}
      </Drawer>
    </>
  );
}

export function RevokeOtherSessionsForm() {
  const f = useActionForm(revokeOtherSessionsAction, 'Other devices signed out');
  return (
    <form className={styles.form} onSubmit={f.submit} noValidate aria-busy={f.pending}>
      {f.summary}
      <Button type="submit" variant="secondary" disabled={f.pending}>
        {f.pending ? 'Signing out…' : 'Sign out other devices'}
      </Button>
    </form>
  );
}
