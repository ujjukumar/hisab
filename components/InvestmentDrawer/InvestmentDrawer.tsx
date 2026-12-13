'use client';

import { useState, type ReactNode } from 'react';
import { Button } from '@/components/Button/Button';
import { Drawer } from '@/components/Drawer/Drawer';
import type { AssetOption } from '@/lib/queries/investments';
import { AssetForm, UpdatesForm, updateWords } from './AssetForms';
import { TxnForm } from './TxnForm';
import {
  DrawerContext,
  FORM,
  type Choice,
  type Compounding,
  type DrawerState,
} from './drawerShared';

export {
  AddInvestmentButton,
  AddInvestmentLink,
  FetchPricesButton,
  HoldingRowMenu,
  InvestmentTxnMenu,
  OpenFromUrl,
  RecordTransactionButton,
  UpdateValuesButton,
} from './InvestmentActions';

/** Holds the one investment drawer: transactions, investment details, and price updates. */
export function InvestmentDrawerProvider({
  options,
  accounts,
  compounding,
  readOnly = false,
  children,
}: {
  options: AssetOption[];
  accounts: Choice[];
  /** The Settings default for new fixed deposits. */
  compounding: Compounding;
  readOnly?: boolean;
  children: ReactNode;
}) {
  const [state, setState] = useState<(DrawerState & { key: number }) | null>(null);
  const open = (next: DrawerState) => {
    if (!readOnly) setState({ ...next, key: Date.now() });
  };
  const close = () => setState(null);

  const asset = state?.kind === 'asset' ? options.find((o) => o.id === state.id) : undefined;
  const updating = state?.kind === 'updates' ? options.filter((o) => state.ids.includes(o.id)) : [];
  const words = updateWords(updating);

  const [title, save] =
    state?.kind === 'asset'
      ? ['Edit investment', 'Save changes']
      : state?.kind === 'updates'
        ? [words.title, words.save]
        : state?.row
          ? ['Edit investment transaction', 'Save changes']
          : ['Add investment transaction', 'Save transaction'];

  return (
    <DrawerContext.Provider value={{ open, options, compounding, readOnly }}>
      {children}
      <Drawer
        open={state !== null}
        onClose={close}
        title={title}
        footer={
          <>
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            <Button type="submit" form={FORM}>
              {save}
            </Button>
          </>
        }
      >
        {state?.kind === 'txn' && (
          <TxnForm
            key={state.key}
            row={state.row}
            assetId={state.assetId}
            options={options}
            accounts={accounts}
            onDone={close}
          />
        )}
        {state?.kind === 'asset' && asset && (
          <AssetForm key={state.key} asset={asset} onDone={close} />
        )}
        {state?.kind === 'updates' && (
          <UpdatesForm key={state.key} assets={updating} done={words.done} onDone={close} />
        )}
      </Drawer>
    </DrawerContext.Provider>
  );
}
