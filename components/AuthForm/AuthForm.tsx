'use client';

import { useActionState, type ReactNode } from 'react';
import { Button } from '@/components/Button/Button';
import { FieldError, TextField } from '@/components/Field/Field';
import { completeSetupAction, loginAction } from '@/lib/actions/auth';
import type { ActionResult } from '@/lib/validation/money';
import styles from './AuthForm.module.css';

export function AuthShell({
  title,
  sub,
  children,
}: {
  title: string;
  sub?: string;
  children: ReactNode;
}) {
  return (
    <div className={styles.shell}>
      <section className={styles.card}>
        <div className={styles.brand} aria-label="Hisaab">
          hisaab
          <i aria-hidden="true" />
        </div>
        <div>
          <h1 className={styles.title}>{title}</h1>
          {sub && <p className={styles.sub}>{sub}</p>}
        </div>
        {children}
      </section>
    </div>
  );
}

export function SetupForm({
  defaultProfileName,
  hasExistingData,
}: {
  defaultProfileName: string;
  hasExistingData: boolean;
}) {
  const [state, formAction, pending] = useActionState(
    async (_prev: ActionResult | null, data: FormData) => completeSetupAction(data),
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : {};
  const summary =
    state && !state.ok && Object.keys(errors).length === 0 ? state.message : '';

  const describe = (field: string) =>
    errors[field] ? { 'aria-describedby': `e-${field}`, invalid: true } : {};
  const error = (field: string) =>
    errors[field] && <FieldError id={`e-${field}`}>{errors[field]}</FieldError>;

  return (
    <form className={styles.form} action={formAction} noValidate aria-busy={pending}>
      {hasExistingData && (
        <p className={styles.notice}>
          Your existing accounts, transactions, and investments will be linked to this primary
          profile.
        </p>
      )}
      <TextField
        label="Primary profile name"
        name="profileName"
        defaultValue={defaultProfileName}
        required
        {...describe('profileName')}
      />
      {error('profileName')}
      <TextField
        label="Your name"
        name="displayName"
        autoComplete="name"
        required
        {...describe('displayName')}
      />
      {error('displayName')}
      <div>
        <p className={styles.hint} id="hint-username">
          2–32 lowercase letters, numbers, dots, underscores, or hyphens.
        </p>
        <TextField
          label="Username"
          name="username"
          autoComplete="username"
          autoCapitalize="none"
          spellCheck={false}
          aria-describedby={errors.username ? 'e-username hint-username' : 'hint-username'}
          invalid={Boolean(errors.username)}
          required
        />
        {error('username')}
      </div>
      <div>
        <p className={styles.hint} id="hint-password">
          At least 8 characters.
        </p>
        <TextField
          label="Password"
          name="password"
          type="password"
          autoComplete="new-password"
          aria-describedby={errors.password ? 'e-password hint-password' : 'hint-password'}
          invalid={Boolean(errors.password)}
          required
        />
        {error('password')}
      </div>
      <TextField
        label="Confirm password"
        name="confirmPassword"
        type="password"
        autoComplete="new-password"
        required
        {...describe('confirmPassword')}
      />
      {error('confirmPassword')}
      {summary && <FieldError>{summary}</FieldError>}
      <div className={styles.actions}>
        <Button type="submit" disabled={pending}>
          {pending ? 'Creating account…' : 'Create admin account'}
        </Button>
      </div>
    </form>
  );
}

export function LoginForm({ nextPath }: { nextPath: string }) {
  const [state, formAction, pending] = useActionState(
    async (_prev: ActionResult | null, data: FormData) => loginAction(data),
    null,
  );
  const errors = state && !state.ok ? state.fieldErrors : {};
  const summary =
    state && !state.ok && Object.keys(errors).length === 0 ? state.message : '';

  const describe = (field: string) =>
    errors[field] ? { 'aria-describedby': `e-${field}`, invalid: true } : {};
  const error = (field: string) =>
    errors[field] && <FieldError id={`e-${field}`}>{errors[field]}</FieldError>;

  return (
    <form className={styles.form} action={formAction} noValidate aria-busy={pending}>
      <input type="hidden" name="next" value={nextPath} />
      <TextField
        label="Username"
        name="username"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        required
        {...describe('username')}
      />
      {error('username')}
      <TextField
        label="Password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
        {...describe('password')}
      />
      {error('password')}
      {summary && <FieldError>{summary}</FieldError>}
      <div className={styles.actions}>
        <Button type="submit" disabled={pending}>
          {pending ? 'Signing in…' : 'Sign in'}
        </Button>
      </div>
    </form>
  );
}
