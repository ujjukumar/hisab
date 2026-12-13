'use client';

import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useTransition } from 'react';
import { Button, IconButton } from '@/components/Button/Button';
import { Menu } from '@/components/Menu/Menu';
import { useToast } from '@/components/Toast/Toast';
import {
  deleteInvestmentTxn,
  setAssetArchived,
  undoInvestmentDelete,
} from '@/lib/actions/investments';
import { fetchInvestmentPrices } from '@/lib/actions/prices';
import { ACTION_LABELS } from '@/lib/domain/assets';
import { formatDate } from '@/lib/domain/format';
import { hasPriceFeed } from '@/lib/domain/priceFeeds';
import type { AssetOption, InvTxnRow } from '@/lib/queries/investments';
import { useInvestmentDrawer } from './drawerShared';

export function AddInvestmentButton() {
  const { open, readOnly } = useInvestmentDrawer();
  if (readOnly) return null;
  return (
    <Button icon="plus" hideLabelOnMobile onClick={() => open({ kind: 'txn' })}>
      Add investment
    </Button>
  );
}

/** A small "Add" link, e.g. beside an investment type with no holdings yet. `label` names what it adds. */
export function AddInvestmentLink({ label }: { label: string }) {
  const { open, readOnly } = useInvestmentDrawer();
  if (readOnly) return null;
  return (
    <button
      type="button"
      className="linkish"
      aria-label={label}
      onClick={() => open({ kind: 'txn' })}
    >
      Add
    </button>
  );
}

export function RecordTransactionButton({ assetId }: { assetId?: number }) {
  const { open, readOnly } = useInvestmentDrawer();
  if (readOnly) return null;
  return (
    <Button icon="plus" hideLabelOnMobile onClick={() => open({ kind: 'txn', assetId })}>
      Record transaction
    </Button>
  );
}

function useFetchPrices(ids: number[]) {
  const toast = useToast();
  const router = useRouter();
  const [pending, start] = useTransition();
  const fetchPrices = () => {
    if (pending) return;
    start(async () => {
      try {
        const result = await fetchInvestmentPrices(ids);
        toast(result.ok ? (result.updated === 1 ? 'Price fetched' : 'Prices fetched') : result.message);
        if (result.ok) router.refresh();
      } catch {
        toast("Prices couldn't be fetched. Check the connection and try again.");
      }
    });
  };
  return { fetchPrices, pending };
}

export function FetchPricesButton({
  ids,
  label,
  variant = 'icon',
}: {
  ids: number[];
  label: string;
  variant?: 'icon' | 'button';
}) {
  const { readOnly } = useInvestmentDrawer();
  const { fetchPrices, pending } = useFetchPrices(ids);
  if (readOnly || ids.length === 0) return null;
  return variant === 'icon' ? (
    <IconButton icon="refresh" label={pending ? 'Fetching prices' : label} onClick={fetchPrices} aria-disabled={pending} />
  ) : (
    <Button variant="secondary" icon="refresh" onClick={fetchPrices} aria-disabled={pending}>
      {pending ? 'Fetching prices…' : label}
    </Button>
  );
}

/** Opens the statement-value drawer for assets that cannot receive feed prices. */
export function UpdateValuesButton({ ids, label, variant = 'icon' }: {
  ids: number[];
  label: string;
  variant?: 'icon' | 'button';
}) {
  const { open, readOnly } = useInvestmentDrawer();
  if (readOnly || ids.length === 0) return null;
  return variant === 'icon' ? (
    <IconButton icon="refresh" label={label} onClick={() => open({ kind: 'updates', ids })} />
  ) : (
    <Button variant="secondary" icon="refresh" onClick={() => open({ kind: 'updates', ids })}>
      {label}
    </Button>
  );
}

function useArchive() {
  const toast = useToast();
  return async function archive(id: number, archived: boolean) {
    const result = await setAssetArchived(id, archived);
    if (!result.ok) return toast(result.message);
    if (!archived) return toast('Investment unarchived');
    toast('Investment archived', {
      label: 'Undo',
      onClick: async () => {
        const undone = await setAssetArchived(id, false);
        toast(undone.ok ? 'Investment unarchived' : undone.message);
      },
    });
  };
}

/** The ⋮ menu on a holding. `compact` is the detail page's version, whose other actions are buttons. */
export function HoldingRowMenu({ asset, compact }: { asset: AssetOption; compact?: boolean }) {
  const { open, readOnly } = useInvestmentDrawer();
  const router = useRouter();
  const archive = useArchive();
  const { fetchPrices } = useFetchPrices([asset.id]);
  if (readOnly) return null;
  const edit = { label: 'Edit investment', onSelect: () => open({ kind: 'asset', id: asset.id }) };
  const archiveItem = asset.archived
    ? { label: 'Unarchive', onSelect: () => archive(asset.id, false) }
    : { label: 'Archive', onSelect: () => archive(asset.id, true) };
  const items = compact
    ? [edit, archiveItem]
    : [
        { label: 'Record transaction', onSelect: () => open({ kind: 'txn', assetId: asset.id }) },
        ...(asset.valuation === 'fd' || asset.sold
          ? []
          : hasPriceFeed(asset)
            ? [{ label: 'Fetch price', onSelect: fetchPrices }]
            : [
                {
                  label: asset.valuation === 'units' ? 'Update price' : 'Update value',
                  onSelect: () => open({ kind: 'updates', ids: [asset.id] }),
                },
              ]),
        {
          label: 'See transactions',
          onSelect: () => router.push(`/investments/transactions?asset=${asset.id}`),
        },
        edit,
        archiveItem,
      ];
  return <Menu label={`Actions for ${asset.name}`} items={items} />;
}

/** The ⋮ menu on an investment transaction. Delete takes the linked Money row with it. */
export function InvestmentTxnMenu({ row }: { row: InvTxnRow }) {
  const { open, readOnly } = useInvestmentDrawer();
  const toast = useToast();
  if (readOnly) return null;

  async function remove() {
    const result = await deleteInvestmentTxn(row.id);
    if (!result.ok) return toast(result.message);
    const token = result.undo;
    toast('Transaction deleted', {
      label: 'Undo',
      onClick: async () => {
        const undone = token ? await undoInvestmentDelete(token) : null;
        toast(
          undone?.ok
            ? 'Transaction restored'
            : (undone?.message ?? 'Too late to undo that delete.'),
        );
      },
    });
  }

  return (
    <Menu
      label={`Actions for ${ACTION_LABELS[row.action].toLowerCase()} of ${row.assetName} on ${formatDate(row.date)}`}
      items={[
        { label: 'Edit', onSelect: () => open({ kind: 'txn', row }) },
        { label: 'Delete', onSelect: remove, danger: true },
      ]}
    />
  );
}

/** Opens the edit drawer for `?edit=<id>` (from a linked Money row), then drops the parameter. */
export function OpenFromUrl({ row }: { row: InvTxnRow | null }) {
  const { open, readOnly } = useInvestmentDrawer();
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const handled = useRef(false);

  useEffect(() => {
    if (readOnly || handled.current) return;
    handled.current = true;
    if (row) open({ kind: 'txn', row });
    else toast('That investment transaction no longer exists.');
    const next = new URLSearchParams(params);
    next.delete('edit');
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  }, [readOnly, row, open, toast, router, pathname, params]);

  return null;
}
