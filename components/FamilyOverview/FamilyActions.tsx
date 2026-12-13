'use client';

import { useRouter } from 'next/navigation';
import { useTransition } from 'react';
import { Button } from '@/components/Button/Button';
import { useToast } from '@/components/Toast/Toast';
import { switchProfileAction } from '@/lib/actions/profiles';
import styles from './FamilyOverview.module.css';

export function OpenLedgerButton({
  profileId,
  profileName,
}: {
  profileId: number;
  profileName: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();

  function handleOpen() {
    if (pending) return;
    startTransition(async () => {
      const res = await switchProfileAction(profileId);
      if (!res.ok) {
        toast(res.message);
        return;
      }
      router.push('/');
    });
  }

  return (
    <Button
      variant="secondary"
      onClick={handleOpen}
      disabled={pending}
      aria-label={`Open ${profileName} ledger`}
    >
      {pending ? 'Opening…' : 'Open ledger'}
    </Button>
  );
}

export function OpenHoldingButton({
  profileId,
  assetId,
  name,
  sub,
}: {
  profileId: number;
  assetId: number;
  name: string;
  sub?: string;
}) {
  const router = useRouter();
  const toast = useToast();
  const [pending, startTransition] = useTransition();

  function handleOpen() {
    if (pending) return;
    startTransition(async () => {
      const res = await switchProfileAction(profileId);
      if (!res.ok) {
        toast(res.message);
        return;
      }
      router.push(`/investments/${assetId}`);
    });
  }

  return (
    <div>
      <button
        type="button"
        className={styles.holdingBtn}
        onClick={handleOpen}
        disabled={pending}
      >
        {name}
      </button>
      {sub && <span className={styles.holdingSub}>{sub}</span>}
    </div>
  );
}
