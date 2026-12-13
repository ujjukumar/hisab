'use client';

import {
  createContext,
  useContext,
  useState,
  useTransition,
  type FormEvent,
} from 'react';
import { FieldError } from '@/components/Field/Field';
import { useToast } from '@/components/Toast/Toast';
import type { saveInvestmentTxn } from '@/lib/actions/investments';
import type { COMPOUNDING } from '@/lib/domain/assets';
import type { AssetOption, InvTxnRow } from '@/lib/queries/investments';
import type { AccountRow } from '@/lib/queries/money';

export type DrawerState =
  | { kind: 'txn'; row?: InvTxnRow; assetId?: number }
  | { kind: 'asset'; id: number }
  | { kind: 'updates'; ids: number[] };

export type Compounding = (typeof COMPOUNDING)[number];

export type Choice = Pick<AccountRow, 'id' | 'name' | 'archived'>;

export const FORM = 'investment-form';

export const DrawerContext = createContext<{
  open: (state: DrawerState) => void;
  options: AssetOption[];
  compounding: Compounding;
  readOnly: boolean;
}>({
  open: () => {},
  options: [],
  compounding: 'quarterly',
  readOnly: false,
});

export function useInvestmentDrawer() {
  return useContext(DrawerContext);
}

type Result = Awaited<ReturnType<typeof saveInvestmentTxn>>;

/** Submit, show field errors and focus the first one, or close and toast. */
export function useSubmit(action: (data: FormData) => Promise<Result>, onDone: () => void) {
  const toast = useToast();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [pending, startTransition] = useTransition();

  function submit(event: FormEvent<HTMLFormElement>, done: string) {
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
      onDone();
      toast(done);
    });
  }

  const describe = (field: string) =>
    errors[field] ? { 'aria-describedby': `e-${field}`, invalid: true } : {};
  const error = (field: string) =>
    errors[field] && <FieldError id={`e-${field}`}>{errors[field]}</FieldError>;
  return { submit, pending, describe, error, formError };
}

export type Plumbing = Pick<ReturnType<typeof useSubmit>, 'describe' | 'error'>;
