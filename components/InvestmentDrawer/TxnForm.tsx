'use client';

import { useState } from 'react';
import { FieldPair, FormTotal } from '@/components/Drawer/Drawer';
import { FieldError, SelectField, TextField } from '@/components/Field/Field';
import { Segmented } from '@/components/Segmented/Segmented';
import { saveInvestmentTxn } from '@/lib/actions/investments';
import {
  ACTION_LABELS,
  actionsFor,
  GROUPS,
  type AssetType,
  type InvestmentAction,
} from '@/lib/domain/assets';
import { today } from '@/lib/domain/dates';
import { formatAmount } from '@/lib/domain/format';
import { intradayAmount, moneyMoved, unitsAmount } from '@/lib/domain/holdings';
import { paiseToInput, parsePaise } from '@/lib/domain/money';
import type { AssetOption, InvTxnRow } from '@/lib/queries/investments';
import { parseDecimal } from '@/lib/validation/investments';
import { AssetFields } from './AssetForms';
import { FORM, useSubmit, type Choice } from './drawerShared';
import styles from './InvestmentDrawer.module.css';

const PAID: InvestmentAction[] = ['buy', 'deposit', 'fee'];

const TOTAL_LABELS: Record<InvestmentAction, string> = {
  buy: 'You pay',
  sell: 'You receive',
  intraday: 'Profit or loss',
  split: '',
  deposit: 'You pay',
  withdrawal: 'You receive',
  dividend: 'Dividend',
  interest: 'Interest',
  fee: 'Fee',
};

const AMOUNT_LABELS: Partial<Record<InvestmentAction, string>> = {
  deposit: 'Amount paid in',
  withdrawal: 'Amount taken out',
  dividend: 'Amount received',
  interest: 'Amount received',
  fee: 'Fee amount',
};

type Figures = { units: string; price: string; sellPrice: string; fees: string; amount: string };

/** The running total, worked out the same way the server will. Null while a figure is unreadable. */
function liveTotal(action: InvestmentAction, f: Figures): number | null {
  if (action === 'split') return null;
  const trade = action === 'buy' || action === 'sell' || action === 'intraday';
  const fees = trade && f.fees.trim() ? parsePaise(f.fees) : { ok: true as const, value: 0 };
  if (!fees.ok) return null;
  let amount: number;
  if (trade) {
    const units = parseDecimal(f.units, 6);
    const price = parseDecimal(f.price, 6);
    if (!units || !price) return null;
    if (action === 'intraday') {
      const sellPrice = parseDecimal(f.sellPrice, 6);
      if (!sellPrice) return null;
      amount = intradayAmount(units, price, sellPrice);
    } else {
      amount = unitsAmount(units, price);
    }
  } else {
    const parsed = parsePaise(f.amount);
    if (!parsed.ok) return null;
    amount = parsed.value;
  }
  return moneyMoved({ action, amount, fees: fees.value });
}

export function TxnForm({
  row,
  assetId: startAsset,
  options,
  accounts,
  onDone,
}: {
  row?: InvTxnRow;
  assetId?: number;
  options: AssetOption[];
  accounts: Choice[];
  onDone: () => void;
}) {
  const firstActive = options.find((o) => !o.archived && !o.sold)?.id;
  const [assetId, setAssetId] = useState<string>(
    String(row?.assetId ?? startAsset ?? firstActive ?? 'new'),
  );
  const [type, setType] = useState<AssetType>('mutual_fund');
  const asset = options.find((o) => String(o.id) === assetId);
  const offered = actionsFor(asset?.type ?? type);
  // An older entry keeps its action even when its kind no longer offers it.
  const actions =
    row && String(row.assetId) === assetId && !offered.includes(row.action)
      ? [...offered, row.action]
      : offered;
  const [picked, setPicked] = useState<InvestmentAction>(row?.action ?? actions[0] ?? 'buy');
  const action = actions.includes(picked) ? picked : (actions[0] ?? 'buy');

  const [figures, setFigures] = useState<Figures>({
    units: row?.units ?? '',
    price: row?.price ?? (asset?.valuation === 'units' ? (asset.lastPrice ?? '') : ''),
    sellPrice: row?.sellPrice ?? '',
    fees: row?.fees ? paiseToInput(row.fees) : '',
    amount: row?.amount && !row.units ? paiseToInput(row.amount) : '',
  });
  const figure = (name: keyof Figures) => ({
    name,
    value: figures[name],
    onChange: (e: { target: { value: string } }) =>
      setFigures((f) => ({ ...f, [name]: e.target.value })),
    inputMode: 'decimal' as const,
    autoComplete: 'off',
  });

  function pickAsset(value: string) {
    setAssetId(value);
    const next = options.find((o) => String(o.id) === value);
    // Prefill the latest price, never another asset's; the owner can still type over it.
    const price = next?.valuation === 'units' ? (next.lastPrice ?? '') : '';
    setFigures((f) => ({ ...f, price }));
  }

  const { submit, pending, describe, error, formError } = useSubmit(
    (data) => saveInvestmentTxn(row?.id ?? null, data),
    onDone,
  );

  const total = liveTotal(action, figures);
  const intraday = action === 'intraday';
  const trade = action === 'buy' || action === 'sell' || intraday;
  const shares = asset && GROUPS.find((g) => g.key === asset.group)?.unitWord === 'shares';
  const accountChoices = accounts.filter((a) => !a.archived || a.id === row?.accountId);

  return (
    <form
      id={FORM}
      onSubmit={(e) => submit(e, row ? 'Changes saved' : 'Transaction saved')}
      noValidate
      aria-busy={pending}
      style={{ display: 'contents' }}
    >
      <Segmented
        items={actions.map((a) => ({ value: a, label: ACTION_LABELS[a] }))}
        value={action}
        onChange={setPicked}
        label="Action"
        name="action"
      />
      {error('action')}

      <SelectField
        label="Investment"
        name="assetId"
        value={assetId}
        onChange={(e) => pickAsset(e.target.value)}
        autoFocus
        {...describe('assetId')}
      >
        {GROUPS.map((g) => {
          const items = options.filter(
            (o) => o.group === g.key && (!o.archived || o.id === row?.assetId),
          );
          return (
            items.length > 0 && (
              <optgroup key={g.key} label={g.title}>
                {items.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </optgroup>
            )
          );
        })}
        <option value="new">New investment…</option>
      </SelectField>
      {error('assetId')}

      {assetId === 'new' && (
        <>
          <p className={styles.section}>New investment</p>
          <AssetFields type={type} onType={setType} describe={describe} error={error} />
          <p className={styles.section}>Transaction</p>
        </>
      )}

      <TextField
        label="Date"
        name="date"
        type="date"
        defaultValue={row?.date ?? today()}
        {...describe('date')}
      />
      {error('date')}

      <div hidden={!trade} style={{ display: trade ? 'contents' : undefined }}>
        <FieldPair>
          <TextField
            label={shares ? 'Shares' : 'Units'}
            placeholder="0"
            {...figure('units')}
            {...describe('units')}
          />
          <TextField
            label={intraday ? 'Buy price' : 'Price per unit'}
            placeholder="0.00"
            {...figure('price')}
            {...describe('price')}
          />
        </FieldPair>
        {error('units')}
        {error('price')}
        {intraday && (
          <>
            <TextField
              label="Sell price"
              placeholder="0.00"
              {...figure('sellPrice')}
              {...describe('sellPrice')}
            />
            {error('sellPrice')}
          </>
        )}
        <TextField
          label="Fees and charges (optional)"
          placeholder="0"
          {...figure('fees')}
          {...describe('fees')}
        />
        {error('fees')}
      </div>

      <div
        hidden={action !== 'split'}
        style={{ display: action === 'split' ? 'contents' : undefined }}
      >
        <FieldPair>
          <TextField
            label="Units before"
            name="splitFrom"
            inputMode="numeric"
            autoComplete="off"
            placeholder="1"
            defaultValue={row?.splitFrom ?? ''}
            {...describe('splitFrom')}
          />
          <TextField
            label="Units after"
            name="splitTo"
            inputMode="numeric"
            autoComplete="off"
            placeholder="5"
            defaultValue={row?.splitTo ?? ''}
            {...describe('splitFrom')}
          />
        </FieldPair>
        {error('splitFrom')}
      </div>

      {!trade && action !== 'split' && (
        <>
          <TextField
            label={AMOUNT_LABELS[action] ?? 'Amount'}
            placeholder="0"
            {...figure('amount')}
            {...describe('amount')}
          />
          {error('amount')}
        </>
      )}

      {action !== 'split' && (
        <>
          <SelectField
            label={PAID.includes(action) ? 'Paid from' : intraday ? 'Settled in' : 'Received in'}
            name="accountId"
            defaultValue={row?.accountId ?? ''}
            {...describe('accountId')}
          >
            <option value="">Not linked to an account</option>
            {accountChoices.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </SelectField>
          {error('accountId')}
        </>
      )}

      <TextField
        label="Platform or broker (optional)"
        name="platform"
        autoComplete="off"
        maxLength={60}
        placeholder="e.g. Zerodha, Dhan"
        defaultValue={row?.platform ?? ''}
        {...describe('platform')}
      />
      {error('platform')}

      <TextField
        label="Note (optional)"
        name="note"
        autoComplete="off"
        defaultValue={row?.note ?? ''}
        {...describe('note')}
      />
      {error('note')}

      {action !== 'split' && (
        <FormTotal
          label={intraday && total !== null ? (total < 0 ? 'Loss' : 'Profit') : TOTAL_LABELS[action]}
          value={
            total === null ? '₹0.00' : `₹${formatAmount(intraday ? Math.abs(total) : total, 2)}`
          }
        />
      )}
      {formError && <FieldError>{formError}</FieldError>}
    </form>
  );
}
