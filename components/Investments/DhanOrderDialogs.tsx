'use client';

import { useEffect, useRef, useState } from 'react';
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
import type {
  DhanForeverOrder,
  DhanRegularOrder,
  DhanSuperOrder,
} from '@/lib/brokers/dhan/orders';
import styles from './DhanOrdersPanel.module.css';

export type ConfirmSummary = {
  title: string;
  subtitle: string;
  confirmLabel: string;
  rows: { label: string; value: string }[];
  warning?: string;
};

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
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (summary && !dlg.open) dlg.showModal();
    if (!summary && dlg.open) dlg.close();
  }, [summary]);

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      onCancel={(e) => {
        if (busy) e.preventDefault();
        else onClose();
      }}
    >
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
          {error && (
            <p className={styles.dialogError} role="alert">
              {error}
            </p>
          )}
          <div className={styles.dialogActions}>
            <Button variant="secondary" disabled={busy} onClick={onClose}>
              Back
            </Button>
            <Button disabled={busy} onClick={onConfirm}>
              {busy ? 'Sending…' : summary.confirmLabel}
            </Button>
          </div>
        </>
      )}
    </dialog>
  );
}

export type ModifyTarget =
  | { kind: 'regular'; order: DhanRegularOrder }
  | { kind: 'forever'; order: DhanForeverOrder }
  | { kind: 'super'; order: DhanSuperOrder };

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
  const [orderType, setOrderType] = useState<DhanOrderType>(() => {
    if (target.kind === 'regular') return (target.order.orderType as DhanOrderType) || 'LIMIT';
    return target.order.orderType === 'MARKET' ? 'MARKET' : 'LIMIT';
  });
  const [validity, setValidity] = useState<DhanValidity>(() =>
    target.kind === 'super' ? 'DAY' : ((target.order.validity as DhanValidity) || 'DAY'),
  );
  const [quantity, setQuantity] = useState(() =>
    target.kind === 'forever'
      ? String(target.order.quantity)
      : String(target.order.remainingQuantity ?? target.order.quantity),
  );
  const [price, setPrice] = useState(() =>
    target.kind === 'super' ? String(target.order.price ?? '') : String(target.order.price ?? 0),
  );
  const [triggerPrice, setTriggerPrice] = useState(() =>
    target.kind === 'super' ? '' : String(target.order.triggerPrice ?? 0),
  );
  const [disclosedQty, setDisclosedQty] = useState(() =>
    target.kind === 'regular' ? String(target.order.disclosedQuantity ?? 0) : '0',
  );
  const [legName, setLegName] = useState<DhanLegName>(() => {
    if (target.kind === 'forever') {
      return target.order.legName === 'STOP_LOSS_LEG' ? 'STOP_LOSS_LEG' : 'TARGET_LEG';
    }
    if (target.kind === 'super') {
      return target.order.orderStatus === 'TRADED' ? 'TARGET_LEG' : 'ENTRY_LEG';
    }
    return 'TARGET_LEG';
  });
  const [targetPrice, setTargetPrice] = useState(() =>
    target.kind === 'super' ? String(target.order.targetPrice ?? '') : '',
  );
  const [stopLossPrice, setStopLossPrice] = useState(() =>
    target.kind === 'super' ? String(target.order.stopLossPrice ?? '') : '',
  );
  const [trailingJump, setTrailingJump] = useState(() =>
    target.kind === 'super' ? String(target.order.trailingJump ?? '0') : '0',
  );

  const handleSave = () => {
    if (target.kind === 'regular') {
      onSubmit({
        accountKey,
        kind: 'regular',
        orderId: target.order.orderId,
        symbol: target.order.tradingSymbol ?? target.order.securityId,
        orderType,
        quantity,
        price,
        triggerPrice,
        disclosedQuantity: disclosedQty,
        validity,
      });
    } else if (target.kind === 'forever') {
      onSubmit({
        accountKey,
        kind: 'forever',
        orderId: target.order.orderId,
        symbol: target.order.tradingSymbol ?? target.order.securityId,
        orderFlag: target.order.orderFlag === 'OCO' ? 'OCO' : 'SINGLE',
        orderType,
        legName: legName === 'STOP_LOSS_LEG' ? 'STOP_LOSS_LEG' : 'TARGET_LEG',
        quantity,
        price,
        triggerPrice,
        disclosedQuantity: disclosedQty,
        validity,
      });
    } else {
      onSubmit({
        accountKey,
        kind: 'super',
        orderId: target.order.orderId,
        symbol: target.order.tradingSymbol ?? target.order.securityId,
        legName,
        ...(legName === 'ENTRY_LEG'
          ? { orderType: orderType === 'MARKET' ? 'MARKET' : 'LIMIT', quantity, price }
          : {}),
        ...(legName === 'ENTRY_LEG' || legName === 'TARGET_LEG' ? { targetPrice } : {}),
        ...(legName === 'ENTRY_LEG' || legName === 'STOP_LOSS_LEG'
          ? { stopLossPrice, trailingJump }
          : {}),
      });
    }
  };

  return (
    <>
      <h3 className={styles.dialogTitle}>
        Modify {target.kind} order · {target.order.tradingSymbol ?? target.order.securityId}
      </h3>
      <p className={styles.dialogSub}>
        Order ID <span className={styles.mono}>{target.order.orderId}</span>
      </p>

      <div className={styles.form}>
        {target.kind === 'regular' && (
          <div className={styles.grid}>
            <SelectField
              label="Order type"
              name="mod-orderType"
              value={orderType}
              onChange={(e) => setOrderType(e.target.value as DhanOrderType)}
            >
              {DHAN_ORDER_TYPES.map((t) => (
                <option key={t} value={t}>
                  {ORDER_TYPE_LABELS[t]}
                </option>
              ))}
            </SelectField>
            <SelectField
              label="Validity"
              name="mod-validity"
              value={validity}
              onChange={(e) => setValidity(e.target.value as DhanValidity)}
            >
              {DHAN_VALIDITIES.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </SelectField>
            <TextField
              label="Quantity"
              name="mod-qty"
              type="number"
              min="1"
              step="1"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
            />
            {(orderType === 'LIMIT' || orderType === 'STOP_LOSS') && (
              <TextField
                label="Limit price (₹)"
                name="mod-price"
                type="number"
                min="0"
                step="0.01"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
              />
            )}
            {(orderType === 'STOP_LOSS' || orderType === 'STOP_LOSS_MARKET') && (
              <TextField
                label="Trigger price (₹)"
                name="mod-trigger"
                type="number"
                min="0"
                step="0.01"
                value={triggerPrice}
                onChange={(e) => setTriggerPrice(e.target.value)}
              />
            )}
            <TextField
              label="Disclosed qty"
              name="mod-disclosed"
              type="number"
              min="0"
              step="1"
              value={disclosedQty}
              onChange={(e) => setDisclosedQty(e.target.value)}
            />
          </div>
        )}

        {target.kind === 'forever' && (
          <div className={styles.grid}>
            {target.order.orderFlag === 'OCO' && (
              <SelectField
                label="Leg to modify"
                name="mod-f-leg"
                value={legName}
                onChange={(e) => setLegName(e.target.value as DhanLegName)}
              >
                <option value="TARGET_LEG">Target leg</option>
                <option value="STOP_LOSS_LEG">Stop-loss leg</option>
              </SelectField>
            )}
            <SelectField
              label="Order type"
              name="mod-f-type"
              value={orderType === 'MARKET' ? 'MARKET' : 'LIMIT'}
              onChange={(e) => setOrderType(e.target.value as DhanOrderType)}
            >
              {DHAN_BASIC_ORDER_TYPES.map((t) => (
                <option key={t} value={t}>
                  {ORDER_TYPE_LABELS[t]}
                </option>
              ))}
            </SelectField>
            <TextField
              label="Quantity"
              name="mod-f-qty"
              type="number"
              min="1"
              step="1"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
            />
            <TextField
              label="Trigger price (₹)"
              name="mod-f-trigger"
              type="number"
              min="0"
              step="0.01"
              value={triggerPrice}
              onChange={(e) => setTriggerPrice(e.target.value)}
            />
            {orderType !== 'MARKET' && (
              <TextField
                label="Limit price (₹)"
                name="mod-f-price"
                type="number"
                min="0"
                step="0.01"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
              />
            )}
            <SelectField
              label="Validity"
              name="mod-f-validity"
              value={validity}
              onChange={(e) => setValidity(e.target.value as DhanValidity)}
            >
              {DHAN_VALIDITIES.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </SelectField>
          </div>
        )}

        {target.kind === 'super' && (
          <div className={styles.grid}>
            <SelectField
              label="Leg to modify"
              name="mod-s-leg"
              value={legName}
              onChange={(e) => setLegName(e.target.value as DhanLegName)}
            >
              {DHAN_LEG_NAMES.map((l) => (
                <option key={l} value={l}>
                  {LEG_LABELS[l]}
                </option>
              ))}
            </SelectField>
            {legName === 'ENTRY_LEG' && (
              <>
                <SelectField
                  label="Entry type"
                  name="mod-s-type"
                  value={orderType === 'MARKET' ? 'MARKET' : 'LIMIT'}
                  onChange={(e) => setOrderType(e.target.value as DhanOrderType)}
                >
                  {DHAN_BASIC_ORDER_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {ORDER_TYPE_LABELS[t]}
                    </option>
                  ))}
                </SelectField>
                <TextField
                  label="Quantity"
                  name="mod-s-qty"
                  type="number"
                  min="1"
                  step="1"
                  value={quantity}
                  onChange={(e) => setQuantity(e.target.value)}
                />
                {orderType !== 'MARKET' && (
                  <TextField
                    label="Entry price (₹)"
                    name="mod-s-price"
                    type="number"
                    min="0"
                    step="0.01"
                    value={price}
                    onChange={(e) => setPrice(e.target.value)}
                  />
                )}
              </>
            )}
            {(legName === 'ENTRY_LEG' || legName === 'TARGET_LEG') && (
              <TextField
                label="Target price (₹)"
                name="mod-s-target"
                type="number"
                min="0"
                step="0.01"
                value={targetPrice}
                onChange={(e) => setTargetPrice(e.target.value)}
              />
            )}
            {(legName === 'ENTRY_LEG' || legName === 'STOP_LOSS_LEG') && (
              <>
                <TextField
                  label="Stop-loss price (₹)"
                  name="mod-s-sl"
                  type="number"
                  min="0"
                  step="0.01"
                  value={stopLossPrice}
                  onChange={(e) => setStopLossPrice(e.target.value)}
                />
                <TextField
                  label="Trailing jump (₹)"
                  name="mod-s-trail"
                  type="number"
                  min="0"
                  step="0.05"
                  value={trailingJump}
                  onChange={(e) => setTrailingJump(e.target.value)}
                />
              </>
            )}
          </div>
        )}
      </div>

      {error && (
        <p className={styles.dialogError} role="alert">
          {error}
        </p>
      )}
      <div className={styles.dialogActions}>
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button disabled={busy} onClick={handleSave}>
          {busy ? 'Modifying…' : 'Modify order'}
        </Button>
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
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dlg = ref.current;
    if (!dlg) return;
    if (target && !dlg.open) dlg.showModal();
    if (!target && dlg.open) dlg.close();
  }, [target]);

  return (
    <dialog
      ref={ref}
      className={styles.dialog}
      onCancel={(e) => {
        if (busy) e.preventDefault();
        else onClose();
      }}
    >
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
    </dialog>
  );
}
