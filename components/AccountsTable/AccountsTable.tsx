'use client';

import { useState, useTransition, type FormEvent } from 'react';
import { useSearchParams } from 'next/navigation';
import { Button } from '@/components/Button/Button';
import {
  Amount,
  DataTable,
  DateCell,
  NameCell,
  tableStyles,
  tableSortFromParams,
  tableSortHref,
  type Column,
} from '@/components/DataTable/DataTable';
import { Drawer, FieldPair } from '@/components/Drawer/Drawer';
import { FieldError, SelectField, TextField } from '@/components/Field/Field';
import { Menu } from '@/components/Menu/Menu';
import { useToast } from '@/components/Toast/Toast';
import { deleteAccount, saveAccount, setAccountArchived } from '@/lib/actions/accounts';
import { today } from '@/lib/domain/dates';
import { formatAmount, formatDate, formatUSD } from '@/lib/domain/format';
const fmtMinor = (minor: number, currency: string) =>
  currency === 'USD' ? formatUSD(minor / 100) : formatAmount(minor);
import { paiseToInput } from '@/lib/domain/money';
import type { AccountRow } from '@/lib/queries/money';
import { ACCOUNT_TYPE_LABELS, ACCOUNT_TYPES } from '@/lib/validation/money';

export function AccountsTable({
  rows,
  readOnly = false,
}: {
  rows: AccountRow[];
  readOnly?: boolean;
}) {
  const toast = useToast();
  const searchParams = useSearchParams();
  const [editing, setEditing] = useState<{ row?: AccountRow; key: number } | null>(null);
  const sort = tableSortFromParams(searchParams, [
    'name',
    'opening',
    'openingDate',
    'balance',
    'transactions',
    'last',
  ]);

  async function run(action: Promise<{ ok: boolean; message?: string }>, done: string) {
    const result = await action;
    toast(result.ok ? done : (result.message ?? 'Something went wrong. Try again.'));
  }

  const columns: Column<AccountRow>[] = [
    {
      key: 'name',
      header: 'Account',
      sub: 'Type',
      align: 'l',
      sortable: true,
      sortValue: (a) => a.name,
      cell: (a) => (
        <NameCell
          name={
            <>
              {a.name}
              {a.archived && <span className={tableStyles.tag}>Archived</span>}
            </>
          }
          sub={ACCOUNT_TYPE_LABELS[a.type]}
        />
      ),
    },
    {
      key: 'opening',
      header: 'Opening balance',
      sortOptions: [
        {
          key: 'opening',
          header: 'Opening balance',
          sortValue: (a) => a.openingBalance,
        },
        {
          key: 'openingDate',
          header: 'As of',
          sortValue: (a) => a.openingDate,
        },
      ],
      cell: (a) => (
        <Amount sub={formatDate(a.openingDate)}>{fmtMinor(a.openingBalance, a.currency)}</Amount>
      ),
    },
    {
      key: 'balance',
      header: 'Current balance',
      sortOptions: [
        {
          key: 'balance',
          header: 'Current balance',
          sortValue: (a) => a.balanceInr,
        },
        {
          key: 'transactions',
          header: 'Transactions',
          sortValue: (a) => a.transactionCount,
        },
      ],
      cell: (a) => <Amount sub={a.transactionCount}>{fmtMinor(a.balance, a.currency)}</Amount>,
    },
    {
      key: 'last',
      header: 'Last transaction',
      sortable: true,
      sortValue: (a) => a.lastDate,
      cell: (a) => <DateCell>{a.lastDate ? formatDate(a.lastDate) : null}</DateCell>,
    },
  ];

  const total = rows.filter((a) => !a.archived).reduce((sum, a) => sum + a.balanceInr, 0);

  return (
    <>
      <DataTable
        title={`Accounts (${rows.length})`}
        actions={
          !readOnly && (
            <Button variant="secondary" icon="plus" onClick={() => setEditing({ key: Date.now() })}>
              Add account
            </Button>
          )
        }
        columns={columns}
        rows={rows}
        rowKey={(a) => a.id}
        sort={sort}
        sortHref={(key, dir) => tableSortHref('/money/accounts', searchParams.toString(), key, dir)}
        empty={
          <>
            <p>
              {readOnly
                ? 'No accounts added to this profile yet.'
                : 'Add the bank accounts, cards and cash you spend from. Their balances are worked out from your transactions.'}
            </p>
            {!readOnly && (
              <Button icon="plus" onClick={() => setEditing({ key: Date.now() })}>
                Add account
              </Button>
            )}
          </>
        }
        menu={
          readOnly
            ? undefined
            : (a) => (
          <Menu
            label={`Actions for ${a.name}`}
            items={[
              { label: 'Edit', onSelect: () => setEditing({ row: a, key: Date.now() }) },
              a.archived
                ? {
                    label: 'Unarchive',
                    onSelect: () => run(setAccountArchived(a.id, false), 'Account unarchived'),
                  }
                : {
                    label: 'Archive',
                    onSelect: () => run(setAccountArchived(a.id, true), 'Account archived'),
                  },
              ...(a.transactionCount === 0
                ? [
                    {
                      label: 'Delete',
                      danger: true,
                      onSelect: () => run(deleteAccount(a.id), 'Account deleted'),
                    },
                  ]
                : []),
            ]}
          />
            )
        }
        footer={
          <tr>
            <td className="l" colSpan={2}>
              Total of active accounts
            </td>
            <td className="r">
              <Amount>{formatAmount(total)}</Amount>
            </td>
            <td colSpan={2} />
          </tr>
        }
      />
      <Drawer
        open={editing !== null}
        onClose={() => setEditing(null)}
        title={editing?.row ? 'Edit account' : 'Add account'}
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button type="submit" form="account-form">
              {editing?.row ? 'Save changes' : 'Save account'}
            </Button>
          </>
        }
      >
        {editing && (
          <AccountForm key={editing.key} row={editing.row} onDone={() => setEditing(null)} />
        )}
      </Drawer>
    </>
  );
}

function AccountForm({ row, onDone }: { row?: AccountRow; onDone: () => void }) {
  const toast = useToast();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState('');
  const [pending, startTransition] = useTransition();
  const [type, setType] = useState<string>(row?.type ?? 'bank');
  const [currency, setCurrency] = useState<string>(row?.currency ?? 'INR');

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    startTransition(async () => {
      const result = await saveAccount(row?.id ?? null, data);
      if (!result.ok) {
        setErrors(result.fieldErrors);
        setFormError(Object.keys(result.fieldErrors).length ? '' : result.message);
        const first = Object.keys(result.fieldErrors)[0];
        const field = first && form.elements.namedItem(first);
        if (field instanceof HTMLElement) field.focus();
        return;
      }
      onDone();
      toast(row ? 'Changes saved' : 'Account saved');
    });
  }

  const describe = (field: string) =>
    errors[field] ? { 'aria-describedby': `e-${field}`, invalid: true } : {};
  const error = (field: string) =>
    errors[field] && <FieldError id={`e-${field}`}>{errors[field]}</FieldError>;

  return (
    <form
      id="account-form"
      onSubmit={submit}
      noValidate
      aria-busy={pending}
      style={{ display: 'contents' }}
    >
      <TextField
        label="Name"
        name="name"
        autoComplete="off"
        autoFocus
        defaultValue={row?.name}
        {...describe('name')}
      />
      {error('name')}
      <SelectField
        label="Type"
        name="type"
        defaultValue={row?.type ?? 'bank'}
        onChange={(event) => setType(event.target.value)}
        {...describe('type')}
      >
        {ACCOUNT_TYPES.map((t) => (
          <option key={t} value={t}>
            {ACCOUNT_TYPE_LABELS[t]}
          </option>
        ))}
      </SelectField>
      {error('type')}
      <SelectField
        label="Currency"
        name="currency"
        defaultValue={row?.currency ?? 'INR'}
        onChange={(event) => setCurrency(event.target.value)}
        {...describe('currency')}
      >
        <option value="INR">Rupees (₹)</option>
        <option value="USD">US dollars ($)</option>
      </SelectField>
      {error('currency')}
      <p className="footnote" id="h-opening-balance" style={{ margin: '0 0 -10px' }}>
        For a credit card, enter what you owe as a negative amount, for example −18,640.
      </p>
      <FieldPair>
        <TextField
          label={currency === 'USD' ? 'Opening balance ($)' : 'Opening balance (₹)'}
          name="openingBalance"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0"
          defaultValue={row ? paiseToInput(row.openingBalance) : ''}
          {...describe('openingBalance')}
          aria-describedby={
            errors.openingBalance ? 'h-opening-balance e-openingBalance' : 'h-opening-balance'
          }
        />
        <TextField
          label="Balance on"
          name="openingDate"
          type="date"
          defaultValue={row?.openingDate ?? today()}
          {...describe('openingDate')}
        />
      </FieldPair>
      {error('openingBalance')}
      {error('openingDate')}
      {type === 'card' && (
        <>
          <p className="footnote" id="h-due-day" style={{ margin: '0 0 -10px' }}>
            The day of the month the card bill is due. The Dashboard reminds you a week before.
          </p>
          <TextField
            label="Bill due day (optional)"
            name="dueDay"
            inputMode="numeric"
            autoComplete="off"
            placeholder="5"
            defaultValue={row?.dueDay ?? ''}
            {...describe('dueDay')}
            aria-describedby={errors.dueDay ? 'h-due-day e-dueDay' : 'h-due-day'}
          />
          {error('dueDay')}
        </>
      )}
      <TextField
        label="Note (optional)"
        name="note"
        autoComplete="off"
        defaultValue={row?.note ?? ''}
        {...describe('note')}
      />
      {error('note')}
      {formError && <FieldError>{formError}</FieldError>}
    </form>
  );
}
