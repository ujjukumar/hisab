'use client';

import { createContext, useContext } from 'react';
import { useActionForm } from '@/components/Field/useActionForm';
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
  const f = useActionForm(action, '', { reset: false, onSuccess: onDone });
  return {
    submit: f.submit,
    pending: f.pending,
    describe: f.describe,
    error: f.error,
    formError: f.formError,
  };
}

export type Plumbing = Pick<ReturnType<typeof useSubmit>, 'describe' | 'error'>;
