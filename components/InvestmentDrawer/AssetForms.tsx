'use client';

import { useState } from 'react';
import { FieldPair } from '@/components/Drawer/Drawer';
import { FieldError, SelectField, TextField } from '@/components/Field/Field';
import { saveAsset, saveUpdates } from '@/lib/actions/investments';
import {
  ASSET_CLASS_LABELS,
  ASSET_CLASSES,
  ASSET_TYPE_LABELS,
  ASSET_TYPES,
  COMPOUNDING,
  COMPOUNDING_LABELS,
  CURRENCIES,
  CURRENCY_LABELS,
  defaultAssetClass,
  type AssetType,
} from '@/lib/domain/assets';
import {
  ASSET_TAX_CATEGORIES,
  inferAssetTaxCategory,
  TAX_CATEGORY_LABELS,
} from '@/lib/domain/capitalGains';
import { today } from '@/lib/domain/dates';
import { formatAmount, formatDate, formatINR, formatUSD } from '@/lib/domain/format';
import { unitsAmount } from '@/lib/domain/holdings';
import type { AssetOption } from '@/lib/queries/investments';
import { FORM, useInvestmentDrawer, useSubmit, type Plumbing } from './drawerShared';
import styles from './InvestmentDrawer.module.css';

/** Name, kind, class and reference, plus rate and dates where the kind has them. */
export function AssetFields({
  asset,
  type,
  onType,
  describe,
  error,
}: Plumbing & { asset?: AssetOption; type: AssetType; onType: (t: AssetType) => void }) {
  const { compounding } = useInvestmentDrawer();
  const hasRate = type === 'fixed_deposit' || type === 'bond';
  const hasDates = hasRate || type === 'ppf';
  return (
    <>
      <TextField
        label="Name"
        name="name"
        autoComplete="off"
        maxLength={80}
        defaultValue={asset?.name ?? ''}
        {...describe('name')}
      />
      {error('name')}
      <FieldPair>
        <SelectField
          label="Kind"
          name="type"
          value={type}
          onChange={(e) => onType(e.target.value as AssetType)}
          {...describe('type')}
        >
          {ASSET_TYPES.map((t) => (
            <option key={t} value={t}>
              {ASSET_TYPE_LABELS[t]}
            </option>
          ))}
        </SelectField>
        <SelectField
          key={asset ? 'kept' : type}
          label="Asset class"
          name="assetClass"
          defaultValue={asset?.assetClass ?? defaultAssetClass(type)}
          {...describe('assetClass')}
        >
          {ASSET_CLASSES.map((c) => (
            <option key={c} value={c}>
              {ASSET_CLASS_LABELS[c]}
            </option>
          ))}
        </SelectField>
      </FieldPair>
      {error('type')}
      {error('assetClass')}
      <SelectField
        label="Tax category (optional)"
        name="taxCategory"
        defaultValue={asset?.taxCategory ?? ''}
        {...describe('taxCategory')}
      >
        <option value="">
          Automatic ({TAX_CATEGORY_LABELS[inferAssetTaxCategory({
            name: asset?.name ?? '',
            symbol: asset?.symbol ?? null,
            type,
            assetClass: asset?.assetClass ?? defaultAssetClass(type),
            currency: asset?.currency ?? 'INR',
          })]})
        </option>
        {ASSET_TAX_CATEGORIES.map((c) => (
          <option key={c} value={c}>
            {TAX_CATEGORY_LABELS[c]}
          </option>
        ))}
      </SelectField>
      {error('taxCategory')}
      <TextField
        label="Folio, demat or account number (optional)"
        name="accountRef"
        autoComplete="off"
        maxLength={60}
        defaultValue={asset?.accountRef ?? ''}
        {...describe('accountRef')}
      />
      {error('accountRef')}
      {type === 'mutual_fund' && (
        <>
          <p className={styles.hint} id="h-nav-start">
            Leave blank for existing funds. Past-price fetch skips dates before this date.
          </p>
          <TextField
            label="First NAV date (NFO only)"
            name="navStartDate"
            type="date"
            defaultValue={asset?.navStartDate ?? ''}
            {...describe('navStartDate')}
            aria-describedby={error('navStartDate') ? 'h-nav-start e-navStartDate' : 'h-nav-start'}
          />
          {error('navStartDate')}
        </>
      )}
      {hasRate && (
        <>
          <FieldPair>
            <TextField
              label="Interest rate (% a year)"
              name="interestRate"
              inputMode="decimal"
              autoComplete="off"
              placeholder="7.1"
              defaultValue={asset?.interestRate ?? ''}
              {...describe('interestRate')}
            />
            <SelectField
              label="Interest added"
              name="compounding"
              defaultValue={asset?.compounding ?? compounding}
              {...describe('compounding')}
            >
              {COMPOUNDING.map((c) => (
                <option key={c} value={c}>
                  {COMPOUNDING_LABELS[c]}
                </option>
              ))}
            </SelectField>
          </FieldPair>
          {error('interestRate')}
          {error('compounding')}
        </>
      )}
      {hasDates && (
        <>
          <FieldPair>
            <TextField
              label={type === 'fixed_deposit' ? 'Start date' : 'Start date (optional)'}
              name="startDate"
              type="date"
              defaultValue={asset?.startDate ?? (type === 'fixed_deposit' ? today() : '')}
              {...describe('startDate')}
            />
            <TextField
              label="Maturity date (optional)"
              name="maturityDate"
              type="date"
              defaultValue={asset?.maturityDate ?? ''}
              {...describe('maturityDate')}
            />
          </FieldPair>
          {error('startDate')}
          {error('maturityDate')}
        </>
      )}
    </>
  );
}

export function AssetForm({ asset, onDone }: { asset: AssetOption; onDone: () => void }) {
  const [type, setType] = useState<AssetType>(asset.type);
  const { submit, pending, describe, error, formError } = useSubmit(
    (data) => saveAsset(asset.id, data),
    onDone,
  );
  return (
    <form
      id={FORM}
      onSubmit={(e) => submit(e, 'Changes saved')}
      noValidate
      aria-busy={pending}
      style={{ display: 'contents' }}
    >
      <AssetFields asset={asset} type={type} onType={setType} describe={describe} error={error} />
      <p className={styles.hint} id="h-symbol">
        The ISIN for Indian stocks and funds, or the ticker for US ones. Needed for automatic prices.
      </p>
      <FieldPair>
        <TextField
          label="Symbol or code (optional)"
          name="symbol"
          autoComplete="off"
          maxLength={40}
          defaultValue={asset.symbol ?? ''}
          {...describe('symbol')}
          aria-describedby={error('symbol') ? 'h-symbol e-symbol' : 'h-symbol'}
        />
        {(type === 'stock' || type === 'etf') && (
          <SelectField
            label="Currency"
            name="currency"
            defaultValue={asset.currency}
            {...describe('currency')}
          >
            {CURRENCIES.map((c) => (
              <option key={c} value={c}>
                {CURRENCY_LABELS[c]}
              </option>
            ))}
          </SelectField>
        )}
      </FieldPair>
      {error('symbol')}
      {error('currency')}
      <TextField
        label="Note (optional)"
        name="note"
        autoComplete="off"
        maxLength={200}
        defaultValue={asset.note ?? ''}
        {...describe('note')}
      />
      {error('note')}
      {formError && <FieldError>{formError}</FieldError>}
    </form>
  );
}

export function updateWords(assets: AssetOption[]) {
  const one = assets.length === 1;
  if (assets.every((a) => a.valuation === 'units')) {
    return one
      ? { title: 'Update price', save: 'Save price', done: 'Price saved' }
      : { title: 'Update prices', save: 'Save prices', done: 'Prices saved' };
  }
  if (assets.every((a) => a.valuation === 'manual')) {
    return one
      ? { title: 'Update value', save: 'Save value', done: 'Value saved' }
      : { title: 'Update values', save: 'Save values', done: 'Values saved' };
  }
  return { title: 'Update prices and values', save: 'Save updates', done: 'Updates saved' };
}

function lastKnown(a: AssetOption): string {
  if (a.valuation === 'manual') return `Last value ₹${formatAmount(a.value)}`;
  if (!a.lastPrice) return 'No price yet';
  const shown = a.lastPriceUsd
    ? `${formatUSD(a.lastPriceUsd)} (${formatINR(unitsAmount('1', a.lastPrice), 2)})`
    : a.lastPrice;
  return a.priceDate
    ? `Last price ${shown} on ${formatDate(a.priceDate)}`
    : `No price yet. Last bought at ${shown}.`;
}

export function UpdatesForm({
  assets,
  done,
  onDone,
}: {
  assets: AssetOption[];
  done: string;
  onDone: () => void;
}) {
  const { submit, pending, describe, error, formError } = useSubmit(saveUpdates, onDone);
  return (
    <form
      id={FORM}
      onSubmit={(e) => submit(e, done)}
      noValidate
      aria-busy={pending}
      style={{ display: 'contents' }}
    >
      <TextField
        label="As of"
        name="date"
        type="date"
        defaultValue={today()}
        {...describe('date')}
      />
      {error('date')}
      {assets.map((a, i) => {
        const key = `u-${a.id}`;
        const bad = 'invalid' in describe(key);
        return (
          <div key={a.id} style={{ display: 'contents' }}>
            <p className={styles.hint} id={`h-${a.id}`}>
              {lastKnown(a)}
            </p>
            <TextField
              label={a.valuation === 'manual' ? `${a.name} (₹)` : a.name}
              name={key}
              inputMode="decimal"
              autoComplete="off"
              autoFocus={i === 0}
              placeholder={a.valuation === 'manual' ? 'Value on the statement' : 'New price'}
              invalid={bad}
              aria-describedby={bad ? `h-${a.id} e-${key}` : `h-${a.id}`}
            />
            {error(key)}
          </div>
        );
      })}
      <p className="footnote">
        Leave a field empty to keep its current{' '}
        {assets.some((a) => a.valuation === 'units') ? 'price' : 'value'}.
      </p>
      {formError && <FieldError>{formError}</FieldError>}
    </form>
  );
}
