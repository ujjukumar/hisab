'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '@/components/Button/Button';
import { SelectField, TextField } from '@/components/Field/Field';
import {
  DHAN_BASIC_ORDER_TYPES,
  DHAN_LEG_NAMES,
  DHAN_ORDER_TYPES,
  DHAN_VALIDITIES,
  LEG_LABELS,
  ORDER_TYPE_LABELS,
  type DhanLegName,
  type DhanOrderType,
  type DhanValidity,
} from '@/lib/brokers/dhan/orderSchemas';
import type { DhanForeverOrder, DhanRegularOrder, DhanSuperOrder } from '@/lib/brokers/dhan/orders';
import styles from './DhanOrdersPanel.module.css';

export type ConfirmSummary = {
  title: string;
  subtitle: string;
  confirmLabel: string;
  rows: { label: string; value: string }[];
  warning?: string;
};

export type ModifyTarget =
  | { kind: 'regular'; order: DhanRegularOrder }
  | { kind: 'forever'; order: DhanForeverOrder }
  | { kind: 'super'; order: DhanSuperOrder };

function ModalShell({
  open,
  busy,
  onClose,
  children,
}: {
  open: boolean;
  busy: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (open && !dlg.open) dlg.showModal();
    if (!open && dlg.open) dlg.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      onCancel={(e) => {
        if (busy) e.preventDefault();
        else onClose();
      }}
    >
      {children}
    </dialog>
  );
}

export function ConfirmDialog({
  summary,
  busy,
  error,
  onConfirm,
  onClose,
}: {
  summary: ConfirmSummary | null;
  busy: boolean;
  error: string | null;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <ModalShell open={summary !== null} busy={busy} onClose={onClose}>
      {summary && (
        <>
          <h3 className={styles.dialogTitle}>{summary.title}</h3>
          <p className={styles.dialogSub}>{summary.subtitle}</p>
          <dl className={styles.summaryList}>
            {summary.rows.map((r) => (
              <div key={r.label} style={{ display: 'contents' }}>
                <dt>{r.label}</dt>
                <dd>{r.value}</dd>
              </div>
            ))}
          </dl>
          {summary.warning && <p className={styles.warnings}>{summary.warning}</p>}
          {error && <p className={styles.dialogError} role="alert">{error}</p>}
          <div className={styles.dialogActions}>
            <Button variant="secondary" disabled={busy} onClick={onClose}>Back</Button>
            <Button disabled={busy} onClick={onConfirm}>{busy ? 'Sending…' : summary.confirmLabel}</Button>
          </div>
        </>
      )}
    </ModalShell>
  );
}

function ModifyOrderForm({
  target,
  accountKey,
  busy,
  error,
  onSubmit,
  onClose,
}: {
  target: ModifyTarget;
  accountKey: string;
  busy: boolean;
  error: string | null;
  onSubmit: (payload: Record<string, unknown>) => void;
  onClose: () => void;
}) {
  const { kind, order } = target;
  const [orderType, setOrderType] = useState<DhanOrderType>(() =>
    kind === 'regular' ? (order.orderType as DhanOrderType) || 'LIMIT' : order.orderType === 'MARKET' ? 'MARKET' : 'LIMIT',
  );
  const [validity, setValidity] = useState<DhanValidity>(() =>
    kind === 'super' ? 'DAY' : (order.validity as DhanValidity) || 'DAY',
  );
  const [quantity, setQuantity] = useState(() =>
    kind === 'forever' ? String(order.quantity) : String(order.remainingQuantity ?? order.quantity),
  );
  const [price, setPrice] = useState(() =>
    kind === 'super' ? String(order.price ?? '') : String(order.price ?? 0),
  );
  const [triggerPrice, setTriggerPrice] = useState(() =>
    kind === 'super' ? '' : String(order.triggerPrice ?? 0),
  );
  const [disclosedQty, setDisclosedQty] = useState(() =>
    kind === 'regular' ? String(order.disclosedQuantity ?? 0) : '0',
  );
  const [legName, setLegName] = useState<DhanLegName>(() =>
    kind === 'forever'
      ? order.legName === 'STOP_LOSS_LEG' ? 'STOP_LOSS_LEG' : 'TARGET_LEG'
      : kind === 'super'
        ? order.orderStatus === 'TRADED' ? 'TARGET_LEG' : 'ENTRY_LEG'
        : 'TARGET_LEG',
  );
  const [targetPrice, setTargetPrice] = useState(() => (kind === 'super' ? String(order.targetPrice ?? '') : ''));
  const [stopLossPrice, setStopLossPrice] = useState(() => (kind === 'super' ? String(order.stopLossPrice ?? '') : ''));
  const [trailingJump, setTrailingJump] = useState(() => (kind === 'super' ? String(order.trailingJump ?? '0') : '0'));

  const handleSave = () => {
    const base = { accountKey, kind, orderId: order.orderId, symbol: order.tradingSymbol ?? order.securityId };
    if (kind === 'regular') {
      return onSubmit({ ...base, orderType, quantity, price, triggerPrice, disclosedQuantity: disclosedQty, validity });
    }
    if (kind === 'forever') {
      return onSubmit({
        ...base,
        orderFlag: order.orderFlag === 'OCO' ? 'OCO' : 'SINGLE',
        orderType,
        legName: legName === 'STOP_LOSS_LEG' ? 'STOP_LOSS_LEG' : 'TARGET_LEG',
        quantity,
        price,
        triggerPrice,
        disclosedQuantity: disclosedQty,
        validity,
      });
    }
    onSubmit({
      ...base,
      legName,
      ...(legName === 'ENTRY_LEG' ? { orderType: orderType === 'MARKET' ? 'MARKET' : 'LIMIT', quantity, price } : {}),
      ...(legName === 'ENTRY_LEG' || legName === 'TARGET_LEG' ? { targetPrice } : {}),
      ...(legName === 'ENTRY_LEG' || legName === 'STOP_LOSS_LEG' ? { stopLossPrice, trailingJump } : {}),
    });
  };

  const typeOpts = kind === 'regular' ? DHAN_ORDER_TYPES : DHAN_BASIC_ORDER_TYPES;
  const showQtyAndType = kind !== 'super' || legName === 'ENTRY_LEG';
  const showPrice =
    showQtyAndType && (kind === 'regular' ? orderType === 'LIMIT' || orderType === 'STOP_LOSS' : orderType !== 'MARKET');

  return (
    <>
      <h3 className={styles.dialogTitle}>Modify {kind} order · {order.tradingSymbol ?? order.securityId}</h3>
      <p className={styles.dialogSub}>Order ID <span className={styles.mono}>{order.orderId}</span></p>
      <div className={styles.form}>
        <div className={styles.grid}>
          {kind === 'forever' && order.orderFlag === 'OCO' && (
            <SelectField label="Leg to modify" name="mod-f-leg" value={legName} onChange={(e) => setLegName(e.target.value as DhanLegName)}>
              <option value="TARGET_LEG">Target leg</option>
              <option value="STOP_LOSS_LEG">Stop-loss leg</option>
            </SelectField>
          )}
          {kind === 'super' && (
            <SelectField label="Leg to modify" name="mod-s-leg" value={legName} onChange={(e) => setLegName(e.target.value as DhanLegName)}>
              {DHAN_LEG_NAMES.map((l) => <option key={l} value={l}>{LEG_LABELS[l]}</option>)}
            </SelectField>
          )}
          {showQtyAndType && (
            <>
              <SelectField
                label={kind === 'super' ? 'Entry type' : 'Order type'}
                name="mod-orderType"
                value={kind === 'regular' ? orderType : orderType === 'MARKET' ? 'MARKET' : 'LIMIT'}
                onChange={(e) => setOrderType(e.target.value as DhanOrderType)}
              >
                {typeOpts.map((t) => <option key={t} value={t}>{ORDER_TYPE_LABELS[t]}</option>)}
              </SelectField>
              <TextField label="Quantity" name="mod-qty" type="number" min="1" step="1" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            </>
          )}
          {showPrice && (
            <TextField
              label={kind === 'super' ? 'Entry price (₹)' : 'Limit price (₹)'}
              name="mod-price"
              type="number"
              min="0"
              step="0.01"
              value={price}
              onChange={(e) => setPrice(e.target.value)}
            />
          )}
          {(kind === 'forever' || (kind === 'regular' && (orderType === 'STOP_LOSS' || orderType === 'STOP_LOSS_MARKET'))) && (
            <TextField label="Trigger price (₹)" name="mod-trigger" type="number" min="0" step="0.01" value={triggerPrice} onChange={(e) => setTriggerPrice(e.target.value)} />
          )}
          {kind !== 'super' && (
            <SelectField label="Validity" name="mod-validity" value={validity} onChange={(e) => setValidity(e.target.value as DhanValidity)}>
              {DHAN_VALIDITIES.map((v) => <option key={v} value={v}>{v}</option>)}
            </SelectField>
          )}
          {kind === 'regular' && (
            <TextField label="Disclosed qty" name="mod-disclosed" type="number" min="0" step="1" value={disclosedQty} onChange={(e) => setDisclosedQty(e.target.value)} />
          )}
          {kind === 'super' && (legName === 'ENTRY_LEG' || legName === 'TARGET_LEG') && (
            <TextField label="Target price (₹)" name="mod-s-target" type="number" min="0" step="0.01" value={targetPrice} onChange={(e) => setTargetPrice(e.target.value)} />
          )}
          {kind === 'super' && (legName === 'ENTRY_LEG' || legName === 'STOP_LOSS_LEG') && (
            <>
              <TextField label="Stop-loss price (₹)" name="mod-s-sl" type="number" min="0" step="0.01" value={stopLossPrice} onChange={(e) => setStopLossPrice(e.target.value)} />
              <TextField label="Trailing jump (₹)" name="mod-s-trail" type="number" min="0" step="0.05" value={trailingJump} onChange={(e) => setTrailingJump(e.target.value)} />
            </>
          )}
        </div>
      </div>
      {error && <p className={styles.dialogError} role="alert">{error}</p>}
      <div className={styles.dialogActions}>
        <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
        <Button disabled={busy} onClick={handleSave}>{busy ? 'Modifying…' : 'Modify order'}</Button>
      </div>
    </>
  );
}

export function ModifyOrderDialog({
  target,
  accountKey,
  busy,
  error,
  onSubmit,
  onClose,
}: {
  target: ModifyTarget | null;
  accountKey: string;
  busy: boolean;
  error: string | null;
  onSubmit: (payload: Record<string, unknown>) => void;
  onClose: () => void;
}) {
  return (
    <ModalShell open={target !== null} busy={busy} onClose={onClose}>
      {target && (
        <ModifyOrderForm
          key={`${target.kind}:${target.order.orderId}`}
          target={target}
          accountKey={accountKey}
          busy={busy}
          error={error}
          onSubmit={onSubmit}
          onClose={onClose}
        />
      )}
    </ModalShell>
  );
}
