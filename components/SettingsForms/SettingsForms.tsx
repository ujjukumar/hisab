'use client';

import { useState, useTransition, type FormEvent, type ReactNode } from 'react';
import { Button } from '@/components/Button/Button';
import { FieldError, SelectField, TextField } from '@/components/Field/Field';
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
import type { ActionResult } from '@/lib/validation/money';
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

/** Submit a form to an action; show field errors in place, or toast `done` (and clear the form). */
export function useActionForm(
  action: (data: FormData) => Promise<ActionResult>,
  done: string,
  { reset = true } = {},
) {
  const toast = useToast();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [pending, startTransition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    startTransition(async () => {
      const result = await action(data);
      if (!result.ok) {
        setErrors(result.fieldErrors);
        setFormError(Object.keys(result.fieldErrors).length ? '' : result.message);
        const first = Object.keys(result.fieldErrors)[0];
        const field = first && form.elements.namedItem(first);
        if (field instanceof HTMLElement) field.focus();
        return;
      }
      setErrors({});
      setFormError('');
      if (reset) form.reset();
      toast(done);
    });
  }

  const describe = (field: string) =>
    errors[field] ? { 'aria-describedby': `e-${field}`, invalid: true } : {};
  const error = (field: string) =>
    errors[field] && <FieldError id={`e-${field}`}>{errors[field]}</FieldError>;
  const summary = formError && <FieldError>{formError}</FieldError>;
  return { submit, pending, describe, error, summary };
}

export function RestoreForm() {
  const f = useActionForm(restoreBackup, 'Backup restored');
  return (
    <form className={styles.form} onSubmit={f.submit} noValidate aria-busy={f.pending}>
      <TextField
        label="Backup file (.db)"
        name="file"
        type="file"
        accept=".db,application/vnd.sqlite3,application/x-sqlite3"
        {...f.describe('file')}
      />
      {f.error('file')}
      {f.summary}
      <Button type="submit" variant="secondary" disabled={f.pending}>
        {f.pending ? 'Restoring…' : 'Restore backup'}
      </Button>
    </form>
  );
}

export function StartFreshForm({ sample }: { sample: boolean }) {
  const f = useActionForm(
    (data) => startFresh({ confirm: String(data.get('confirm') ?? '') }),
    sample ? 'Sample data removed' : 'All data deleted',
  );
  return (
    <form className={styles.form} onSubmit={f.submit} noValidate aria-busy={f.pending}>
      <TextField
        label="Type DELETE to confirm"
        name="confirm"
        autoComplete="off"
        spellCheck={false}
        {...f.describe('confirm')}
      />
      {f.error('confirm')}
      {f.summary}
      <Button type="submit" variant="secondary" disabled={f.pending}>
        {sample ? 'Remove sample data and start fresh' : 'Delete all data and start fresh'}
      </Button>
    </form>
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

export function ChangePasswordForm() {
  const f = useActionForm(changeOwnPasswordAction, 'Password updated');
  return (
    <form className={styles.form} onSubmit={f.submit} noValidate aria-busy={f.pending}>
      <TextField
        label="Current password"
        name="currentPassword"
        type="password"
        autoComplete="current-password"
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
      <Button type="submit" disabled={f.pending}>
        {f.pending ? 'Updating…' : 'Update password'}
      </Button>
    </form>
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
