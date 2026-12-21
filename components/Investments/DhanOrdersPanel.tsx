'use client';

import { useCallback, useEffect, useState, useTransition } from 'react';
import { Button } from '@/components/Button/Button';
import { Card } from '@/components/Card/Card';
import { SelectField, TextField } from '@/components/Field/Field';
import { useToast } from '@/components/Toast/Toast';
import {
  cancelDhanOrderAction,
  getDhanTradingSnapshot,
  modifyDhanOrderAction,
  placeForeverOrderAction,
  placeRegularOrderAction,
  placeSuperOrderAction,
  previewDhanMarginAction,
  searchDhanInstrumentsAction,
  type DhanTradingSnapshot,
} from '@/lib/actions/dhanOrders';
import type { DhanAccountSummary } from '@/lib/brokers/dhan/config';
import type { DhanMarginResult } from '@/lib/brokers/dhan/client';
import type { DhanInstrument } from '@/lib/brokers/dhan/instruments';
import {
  AMO_TIME_LABELS,
  DHAN_AMO_TIMES,
  DHAN_BASIC_ORDER_TYPES,
  DHAN_EXCHANGE_SEGMENTS,
  DHAN_FOREVER_PRODUCT_TYPES,
  DHAN_ORDER_TYPES,
  DHAN_PRODUCT_TYPES,
  DHAN_SUPER_PRODUCT_TYPES,
  DHAN_VALIDITIES,
  EXCHANGE_LABELS,
  ORDER_TYPE_LABELS,
  PRODUCT_LABELS,
  type DhanAmoTime,
  type DhanExchangeSegment,
  type DhanForeverFlag,
  type DhanLegName,
  type DhanOrderType,
  type DhanProductType,
  type DhanTransactionType,
  type DhanValidity,
} from '@/lib/brokers/dhan/orderSchemas';
import {
  ConfirmDialog,
  ModifyOrderDialog,
  type ConfirmSummary,
  type ModifyTarget,
} from './DhanOrderDialogs';
import styles from './DhanOrdersPanel.module.css';

type ComposerTab = 'regular' | 'forever' | 'super';
type BookTab = 'regular' | 'forever' | 'super' | 'activity';

function fmtInr(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtPlain(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function statusBadgeClass(status: string): string {
  const s = status.toUpperCase();
  if (s === 'TRADED' || s === 'CONFIRM' || s === 'SUCCESS' || s === 'TRIGGERED') {
    return `${styles.badge} ${styles.badgeOk}`;
  }
  if (s === 'REJECTED' || s === 'CANCELLED' || s === 'EXPIRED' || s === 'ERROR') {
    return `${styles.badge} ${styles.badgeErr}`;
  }
  if (s === 'PENDING' || s === 'TRANSIT' || s === 'PART_TRADED' || s === 'MODIFIED') {
    return `${styles.badge} ${styles.badgeWarn}`;
  }
  return styles.badge ?? '';
}

function isModifiable(status: string): boolean {
  const s = status.toUpperCase();
  return s === 'PENDING' || s === 'TRANSIT' || s === 'PART_TRADED' || s === 'CONFIRM' || s === 'MODIFIED';
}

export function DhanOrdersPanel({
  accounts,
  profileName,
}: {
  accounts: DhanAccountSummary[];
  profileName: string;
}) {
  const toast = useToast();
  const [loading, startLoad] = useTransition();
  const [submitting, setSubmitting] = useState(false);

  const [accountKey, setAccountKey] = useState(accounts[0]?.key ?? '');
  const [snapshot, setSnapshot] = useState<DhanTradingSnapshot | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [composerTab, setComposerTab] = useState<ComposerTab>('regular');
  const [bookTab, setBookTab] = useState<BookTab>('regular');

  // Shared instrument fields
  const [exchangeSegment, setExchangeSegment] = useState<DhanExchangeSegment>('NSE_EQ');
  const [transactionType, setTransactionType] = useState<DhanTransactionType>('BUY');
  const [symbol, setSymbol] = useState('');
  const [securityId, setSecurityId] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<DhanInstrument[]>([]);
  const [searching, setSearching] = useState(false);

  // Common order fields
  const [productType, setProductType] = useState<DhanProductType>('CNC');
  const [orderType, setOrderType] = useState<DhanOrderType>('LIMIT');
  const [validity, setValidity] = useState<DhanValidity>('DAY');
  const [quantity, setQuantity] = useState('');
  const [price, setPrice] = useState('');
  const [triggerPrice, setTriggerPrice] = useState('');
  const [disclosedQuantity, setDisclosedQuantity] = useState('0');
  const [correlationId, setCorrelationId] = useState('');

  // Regular-only options
  const [sliceOrder, setSliceOrder] = useState(false);
  const [afterMarketOrder, setAfterMarketOrder] = useState(false);
  const [amoTime, setAmoTime] = useState<DhanAmoTime>('OPEN');
  const [boProfitValue, setBoProfitValue] = useState('');
  const [boStopLossValue, setBoStopLossValue] = useState('');

  // Forever-only options
  const [orderFlag, setOrderFlag] = useState<DhanForeverFlag>('SINGLE');
  const [quantity1, setQuantity1] = useState('');
  const [price1, setPrice1] = useState('');
  const [triggerPrice1, setTriggerPrice1] = useState('');

  // Super-only options
  const [targetPrice, setTargetPrice] = useState('');
  const [stopLossPrice, setStopLossPrice] = useState('');
  const [trailingJump, setTrailingJump] = useState('0');

  // Margin preview (keyed so it automatically hides when order parameters change)
  const [marginEntry, setMarginEntry] = useState<{ key: string; result: DhanMarginResult } | null>(null);
  const [checkingMargin, setCheckingMargin] = useState(false);

  // Dialog state
  const [confirmState, setConfirmState] = useState<{
    summary: ConfirmSummary;
    run: () => Promise<{ ok: boolean; message: string }>;
  } | null>(null);
  const [dialogError, setDialogError] = useState<string | null>(null);
  const [modifyTarget, setModifyTarget] = useState<ModifyTarget | null>(null);
  const [modifyError, setModifyError] = useState<string | null>(null);

  const loadSnapshot = useCallback(
    (key: string) => {
      if (!key) return;
      startLoad(async () => {
        setLoadError(null);
        const res = await getDhanTradingSnapshot({ accountKey: key });
        if (res.ok) {
          setSnapshot(res.data);
        } else {
          setLoadError(res.message);
        }
      });
    },
    [],
  );

  useEffect(() => {
    if (accountKey) loadSnapshot(accountKey);
  }, [accountKey, loadSnapshot]);

  const switchComposerTab = (next: ComposerTab) => {
    setComposerTab(next);
    if (next === 'forever') {
      if (!DHAN_FOREVER_PRODUCT_TYPES.includes(productType as (typeof DHAN_FOREVER_PRODUCT_TYPES)[number])) {
        setProductType('CNC');
      }
      if (!DHAN_BASIC_ORDER_TYPES.includes(orderType as (typeof DHAN_BASIC_ORDER_TYPES)[number])) {
        setOrderType('LIMIT');
      }
    } else if (next === 'super') {
      if (!DHAN_SUPER_PRODUCT_TYPES.includes(productType as (typeof DHAN_SUPER_PRODUCT_TYPES)[number])) {
        setProductType('CNC');
      }
      if (!DHAN_BASIC_ORDER_TYPES.includes(orderType as (typeof DHAN_BASIC_ORDER_TYPES)[number])) {
        setOrderType('LIMIT');
      }
    }
  };

  const marginKey = `${accountKey}|${exchangeSegment}|${transactionType}|${securityId}|${quantity}|${price}|${productType}|${orderType}`;
  const margin = marginEntry?.key === marginKey ? marginEntry.result : null;

  if (!accounts.length) {
    return (
      <Card
        title="Dhan trading"
        sub={`No Dhan account is configured for ${profileName}.`}
      >
        <p className="muted">
          Add this profile&apos;s Dhan account to <code>DHAN_ACCOUNTS_JSON</code> in{' '}
          <code>.env.local</code> to place and manage orders.
        </p>
      </Card>
    );
  }

  const activeAccount = accounts.find((a) => a.key === accountKey) ?? accounts[0]!;
  const availFunds =
    snapshot?.fundLimit?.availabelBalance ?? snapshot?.fundLimit?.availableBalance ?? null;

  const handleSearch = async (refresh = false) => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    try {
      const res = await searchDhanInstrumentsAction({
        query: q,
        exchangeSegment,
        refresh,
      });
      if (res.ok) {
        setSearchResults(res.items);
        if (!res.items.length) toast(`No instruments found for "${q}" in ${exchangeSegment}.`);
      } else {
        toast(res.message);
      }
    } finally {
      setSearching(false);
    }
  };

  const selectInstrument = (inst: DhanInstrument) => {
    setSymbol(inst.tradingSymbol);
    setSecurityId(inst.securityId);
    setExchangeSegment(inst.exchangeSegment);
    setSearchQuery(inst.tradingSymbol);
    setSearchResults([]);
  };

  const handleCheckMargin = async () => {
    const qtyNum = Number(quantity);
    const priceNum = orderType === 'MARKET' || orderType === 'STOP_LOSS_MARKET' ? 0 : Number(price || 0);
    setCheckingMargin(true);
    try {
      const res = await previewDhanMarginAction({
        accountKey,
        exchangeSegment,
        transactionType,
        quantity: qtyNum,
        productType,
        securityId,
        price: priceNum,
        triggerPrice: Number(triggerPrice || 0) || undefined,
      });
      if (res.ok) setMarginEntry({ key: marginKey, result: res.margin });
      else toast(res.message);
    } finally {
      setCheckingMargin(false);
    }
  };

  const estOrderValue = (() => {
    const q = Number(quantity);
    const p =
      orderType === 'MARKET' || orderType === 'STOP_LOSS_MARKET'
        ? null
        : Number(price);
    if (!Number.isFinite(q) || q <= 0 || p === null || !Number.isFinite(p) || p <= 0) return null;
    return q * p;
  })();

  const openPlaceConfirm = (e: React.FormEvent) => {
    e.preventDefault();
    if (!securityId.trim() || !/^\d+$/.test(securityId.trim())) {
      toast('Pick an instrument from search or enter a numeric Dhan security ID.');
      return;
    }
    if (!symbol.trim()) {
      toast('Enter or pick a symbol.');
      return;
    }
    if (!Number(quantity) || Number(quantity) <= 0) {
      toast('Enter a quantity greater than zero.');
      return;
    }
    setDialogError(null);

    const commonRows = [
      { label: 'Account', value: `${activeAccount.label} (${activeAccount.maskedClientId})` },
      { label: 'Side', value: transactionType },
      { label: 'Instrument', value: `${symbol.trim()} · ${exchangeSegment} (ID ${securityId.trim()})` },
      { label: 'Product', value: PRODUCT_LABELS[productType] },
      { label: 'Order type', value: ORDER_TYPE_LABELS[orderType] },
      { label: 'Quantity', value: String(quantity) },
    ];

    if (availFunds !== null) {
      commonRows.push({ label: 'Available funds', value: fmtInr(availFunds) });
    }
    if (margin?.totalMargin !== undefined) {
      commonRows.push({ label: 'Estimated margin', value: fmtInr(margin.totalMargin) });
    }

    if (composerTab === 'regular') {
      const payload = {
        accountKey,
        kind: sliceOrder ? 'slice' : 'regular',
        symbol: symbol.trim(),
        securityId: securityId.trim(),
        exchangeSegment,
        transactionType,
        productType,
        orderType,
        validity,
        quantity,
        disclosedQuantity,
        price: orderType === 'MARKET' || orderType === 'STOP_LOSS_MARKET' ? 0 : price,
        triggerPrice:
          orderType === 'STOP_LOSS' || orderType === 'STOP_LOSS_MARKET' || productType === 'CO'
            ? triggerPrice
            : 0,
        afterMarketOrder,
        amoTime: afterMarketOrder ? amoTime : '',
        boProfitValue: productType === 'BO' ? boProfitValue : undefined,
        boStopLossValue: productType === 'BO' ? boStopLossValue : undefined,
        correlationId,
      };
      const rows = [
        { label: 'Kind', value: sliceOrder ? 'Regular (sliced)' : 'Regular' },
        ...commonRows,
        { label: 'Validity', value: validity },
      ];
      if (orderType === 'LIMIT' || orderType === 'STOP_LOSS') {
        rows.push({ label: 'Limit price', value: `₹${price || '0'}` });
      }
      if (orderType === 'STOP_LOSS' || orderType === 'STOP_LOSS_MARKET' || productType === 'CO') {
        rows.push({ label: 'Trigger price', value: `₹${triggerPrice || '0'}` });
      }
      if (Number(disclosedQuantity) > 0) {
        rows.push({ label: 'Disclosed qty', value: disclosedQuantity });
      }
      if (afterMarketOrder) {
        rows.push({ label: 'AMO window', value: AMO_TIME_LABELS[amoTime] });
      }
      if (productType === 'BO') {
        rows.push({ label: 'BO target / SL', value: `₹${boProfitValue} / ₹${boStopLossValue}` });
      }
      if (estOrderValue !== null) {
        rows.push({ label: 'Est. order value', value: fmtInr(estOrderValue) });
      }

      setConfirmState({
        summary: {
          title: `Confirm live ${transactionType} order`,
          subtitle: 'This sends a real order to Dhan immediately.',
          confirmLabel: sliceOrder ? 'Place sliced order' : 'Place order',
          rows,
          warning:
            orderType === 'MARKET'
              ? 'Market orders execute immediately at the best available price.'
              : undefined,
        },
        run: async () => {
          const res = await placeRegularOrderAction(payload);
          return res.ok ? { ok: true, message: res.message } : { ok: false, message: res.message };
        },
      });
    } else if (composerTab === 'forever') {
      const payload = {
        accountKey,
        symbol: symbol.trim(),
        securityId: securityId.trim(),
        exchangeSegment,
        orderFlag,
        transactionType,
        productType,
        orderType: orderType === 'MARKET' ? 'MARKET' : 'LIMIT',
        validity,
        quantity,
        price: orderType === 'MARKET' ? 0 : price,
        triggerPrice,
        disclosedQuantity,
        ...(orderFlag === 'OCO'
          ? {
              price1: orderType === 'MARKET' ? 0 : price1,
              triggerPrice1,
              quantity1: quantity1 || quantity,
            }
          : {}),
        correlationId,
      };
      const rows = [
        { label: 'Kind', value: `Forever GTT (${orderFlag})` },
        ...commonRows,
        { label: orderFlag === 'OCO' ? 'Leg 1 (Target) trigger' : 'Trigger price', value: `₹${triggerPrice || '0'}` },
        ...(orderType !== 'MARKET'
          ? [{ label: orderFlag === 'OCO' ? 'Leg 1 (Target) price' : 'Limit price', value: `₹${price || '0'}` }]
          : []),
      ];
      if (orderFlag === 'OCO') {
        rows.push({ label: 'Leg 2 (SL) qty', value: quantity1 || quantity });
        rows.push({ label: 'Leg 2 (SL) trigger', value: `₹${triggerPrice1 || '0'}` });
        if (orderType !== 'MARKET') {
          rows.push({ label: 'Leg 2 (SL) price', value: `₹${price1 || '0'}` });
        }
      }
      setConfirmState({
        summary: {
          title: `Confirm Forever (${orderFlag}) order`,
          subtitle: 'Remains active on Dhan until triggered, cancelled, or expired (up to 365 days).',
          confirmLabel: 'Place Forever order',
          rows,
        },
        run: async () => {
          const res = await placeForeverOrderAction(payload);
          return res.ok ? { ok: true, message: res.message } : { ok: false, message: res.message };
        },
      });
    } else {
      const payload = {
        accountKey,
        symbol: symbol.trim(),
        securityId: securityId.trim(),
        exchangeSegment,
        transactionType,
        productType,
        orderType: orderType === 'MARKET' ? 'MARKET' : 'LIMIT',
        quantity,
        price: orderType === 'MARKET' ? 0 : price,
        targetPrice,
        stopLossPrice,
        trailingJump: trailingJump || 0,
        correlationId,
      };
      const rows = [
        { label: 'Kind', value: 'Super order (entry + target + SL)' },
        ...commonRows,
        ...(orderType !== 'MARKET' ? [{ label: 'Entry price', value: `₹${price || '0'}` }] : []),
        { label: 'Target price', value: `₹${targetPrice || '0'}` },
        { label: 'Stop-loss price', value: `₹${stopLossPrice || '0'}` },
        { label: 'Trailing jump', value: Number(trailingJump) > 0 ? `₹${trailingJump}` : 'Off (0)' },
      ];
      setConfirmState({
        summary: {
          title: `Confirm live Super order`,
          subtitle: 'Places an entry order with attached target and stop-loss legs.',
          confirmLabel: 'Place Super order',
          rows,
        },
        run: async () => {
          const res = await placeSuperOrderAction(payload);
          return res.ok ? { ok: true, message: res.message } : { ok: false, message: res.message };
        },
      });
    }
  };

  const openCancelConfirm = (
    kind: 'regular' | 'forever' | 'super',
    orderId: string,
    sym: string,
    legName?: DhanLegName,
  ) => {
    setDialogError(null);
    setConfirmState({
      summary: {
        title: legName ? `Cancel ${legName}` : `Cancel ${kind} order`,
        subtitle: 'This cancels the live order on Dhan.',
        confirmLabel: 'Confirm cancel',
        rows: [
          { label: 'Account', value: activeAccount.label },
          { label: 'Symbol', value: sym },
          { label: 'Order ID', value: orderId },
          ...(legName ? [{ label: 'Leg', value: legName }] : []),
        ],
      },
      run: async () => {
        const res = await cancelDhanOrderAction({
          accountKey,
          kind,
          orderId,
          symbol: sym,
          ...(legName ? { legName } : {}),
        });
        return res.ok ? { ok: true, message: res.message } : { ok: false, message: res.message };
      },
    });
  };

  const runConfirmed = async () => {
    if (!confirmState) return;
    setSubmitting(true);
    setDialogError(null);
    try {
      const res = await confirmState.run();
      if (res.ok) {
        toast(res.message);
        setConfirmState(null);
        loadSnapshot(accountKey);
      } else {
        setDialogError(res.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const runModify = async (payload: Record<string, unknown>) => {
    setSubmitting(true);
    setModifyError(null);
    try {
      const res = await modifyDhanOrderAction(payload);
      if (res.ok) {
        toast(res.message);
        setModifyTarget(null);
        loadSnapshot(accountKey);
      } else {
        setModifyError(res.message);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const productOptions =
    composerTab === 'forever'
      ? DHAN_FOREVER_PRODUCT_TYPES
      : composerTab === 'super'
        ? DHAN_SUPER_PRODUCT_TYPES
        : DHAN_PRODUCT_TYPES;
  const orderTypeOptions =
    composerTab === 'regular' ? DHAN_ORDER_TYPES : DHAN_BASIC_ORDER_TYPES;

  return (
    <div className={styles.wrap}>
      <Card
        title="Broker account & funds"
        sub="Live balances and static IP status directly from Dhan."
        action={
          <Button
            variant="secondary"
            disabled={loading}
            onClick={() => loadSnapshot(accountKey)}
          >
            {loading ? 'Refreshing…' : 'Refresh'}
          </Button>
        }
      >
        {accounts.length > 1 && (
          <div className={styles.accountRow} style={{ marginBottom: 'var(--space-md)' }}>
            <div className={styles.accountPills}>
              {accounts.map((acc) => (
                <button
                  key={acc.key}
                  type="button"
                  className={styles.accountPill}
                  aria-pressed={acc.key === accountKey}
                  onClick={() => setAccountKey(acc.key)}
                >
                  {acc.label} ({acc.maskedClientId})
                </button>
              ))}
            </div>
          </div>
        )}

        {loadError && <p className={styles.dialogError}>{loadError}</p>}

        <div className={styles.statsGrid}>
          <div className={styles.statBox}>
            <span className={styles.statLabel}>Available balance</span>
            <span className={styles.statVal}>{fmtInr(availFunds)}</span>
            <span className={styles.statSub}>
              {activeAccount.label} · {activeAccount.maskedClientId}
            </span>
          </div>
          <div className={styles.statBox}>
            <span className={styles.statLabel}>Withdrawable</span>
            <span className={styles.statVal}>
              {fmtInr(snapshot?.fundLimit?.withdrawableBalance)}
            </span>
            <span className={styles.statSub}>
              Utilized: {fmtInr(snapshot?.fundLimit?.utilizedAmount)}
            </span>
          </div>
          <div className={styles.statBox}>
            <span className={styles.statLabel}>Collateral & receivable</span>
            <span className={styles.statVal}>
              {fmtInr(snapshot?.fundLimit?.collateralAmount)}
            </span>
            <span className={styles.statSub}>
              Receivable: {fmtInr(snapshot?.fundLimit?.receiveableAmount)}
            </span>
          </div>
          <div className={styles.statBox}>
            <span className={styles.statLabel}>Static IP</span>
            <span className={styles.statVal}>
              {snapshot?.ipStatus?.primaryIP ? 'Active' : '—'}
            </span>
            <span className={styles.statSub}>
              {snapshot?.ipStatus?.primaryIP
                ? `${snapshot.ipStatus.primaryIP}${snapshot.ipStatus.secondaryIP ? `, ${snapshot.ipStatus.secondaryIP}` : ''}`
                : 'Not reported'}
            </span>
          </div>
        </div>

        {snapshot && snapshot.warnings.length > 0 && (
          <ul className={styles.warnings} style={{ marginTop: 'var(--space-sm)' }}>
            {snapshot.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        )}
      </Card>

      <Card
        title="Place order"
        sub="Choose Regular (incl. slicing, AMO, CO/BO), Forever (GTT Single / OCO), or Super (entry + target + trailing SL)."
      >
        <div role="tablist" aria-label="Order type" className={styles.tabBar}>
          {(
            [
              ['regular', 'Regular'],
              ['forever', 'Forever (GTT)'],
              ['super', 'Super'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={composerTab === id}
              className={styles.tabBtn}
              onClick={() => switchComposerTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <form className={styles.form} onSubmit={openPlaceConfirm}>
          <div className={styles.sideRow}>
            <button
              type="button"
              className={`${styles.sideBtn} ${styles.sideBuy}`}
              aria-pressed={transactionType === 'BUY'}
              onClick={() => setTransactionType('BUY')}
            >
              Buy
            </button>
            <button
              type="button"
              className={`${styles.sideBtn} ${styles.sideSell}`}
              aria-pressed={transactionType === 'SELL'}
              onClick={() => setTransactionType('SELL')}
            >
              Sell
            </button>
            {composerTab === 'forever' && (
              <div className={styles.flagToggle} style={{ marginLeft: 'auto' }}>
                <button
                  type="button"
                  className={styles.flagBtn}
                  aria-pressed={orderFlag === 'SINGLE'}
                  onClick={() => setOrderFlag('SINGLE')}
                >
                  Single trigger
                </button>
                <button
                  type="button"
                  className={styles.flagBtn}
                  aria-pressed={orderFlag === 'OCO'}
                  onClick={() => setOrderFlag('OCO')}
                >
                  OCO (Target + SL)
                </button>
              </div>
            )}
          </div>

          <div className={styles.searchWrap}>
            <div className={styles.searchRow}>
              <SelectField
                label="Exchange"
                name="exchangeSegment"
                value={exchangeSegment}
                onChange={(e) => setExchangeSegment(e.target.value as DhanExchangeSegment)}
              >
                {DHAN_EXCHANGE_SEGMENTS.map((seg) => (
                  <option key={seg} value={seg}>
                    {EXCHANGE_LABELS[seg]}
                  </option>
                ))}
              </SelectField>
              <div className={styles.searchInputWrap}>
                <TextField
                  label="Search symbol (Dhan master)"
                  name="searchQuery"
                  placeholder="e.g. KOTAKBANK, MID150BEES"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleSearch(false);
                    }
                  }}
                />
              </div>
              <Button
                variant="secondary"
                disabled={searching}
                onClick={() => void handleSearch(false)}
              >
                {searching ? 'Searching…' : 'Find'}
              </Button>
              <Button
                variant="secondary"
                disabled={searching}
                onClick={() => void handleSearch(true)}
                title="Re-download latest Dhan scrip master CSV"
              >
                Refresh list
              </Button>
            </div>

            {searchResults.length > 0 && (
              <div className={styles.searchResults} role="listbox" aria-label="Matching instruments">
                {searchResults.map((inst) => (
                  <button
                    key={`${inst.exchangeSegment}:${inst.securityId}`}
                    type="button"
                    className={styles.searchOption}
                    onClick={() => selectInstrument(inst)}
                  >
                    <span>
                      <strong>{inst.tradingSymbol}</strong>{' '}
                      <span className={styles.subNote}>{inst.customSymbol}</span>
                    </span>
                    <span className={styles.searchOptionMeta}>
                      {inst.exchangeSegment} · ID {inst.securityId} · Lot {inst.lotSize}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {snapshot && snapshot.holdings.length > 0 && (
              <div className={styles.holdingsChips}>
                <span className={styles.chipLabel}>Holdings:</span>
                {snapshot.holdings.slice(0, 12).map((h) => (
                  <button
                    key={`${h.exchange ?? 'NSE'}:${h.securityId}`}
                    type="button"
                    className={styles.chip}
                    onClick={() => {
                      const ex = (h.exchange ?? 'NSE').toUpperCase();
                      setSymbol(h.tradingSymbol);
                      setSecurityId(h.securityId);
                      setSearchQuery(h.tradingSymbol);
                      setExchangeSegment(ex.includes('BSE') ? 'BSE_EQ' : 'NSE_EQ');
                      if (transactionType === 'SELL') {
                        setQuantity(String(h.availableQty ?? h.totalQty));
                      }
                      setSearchResults([]);
                    }}
                  >
                    {h.tradingSymbol} ({h.totalQty})
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className={styles.grid}>
            <TextField
              label="Symbol"
              name="symbol"
              placeholder="KOTAKBANK"
              value={symbol}
              onChange={(e) => setSymbol(e.target.value.toUpperCase())}
              required
            />
            <TextField
              label="Security ID"
              name="securityId"
              placeholder="Numeric Dhan ID"
              value={securityId}
              onChange={(e) => setSecurityId(e.target.value.trim())}
              required
            />
            <SelectField
              label="Product"
              name="productType"
              value={productType}
              onChange={(e) => setProductType(e.target.value as DhanProductType)}
            >
              {productOptions.map((p) => (
                <option key={p} value={p}>
                  {PRODUCT_LABELS[p]}
                </option>
              ))}
            </SelectField>
            <SelectField
              label="Order type"
              name="orderType"
              value={orderType}
              onChange={(e) => setOrderType(e.target.value as DhanOrderType)}
            >
              {orderTypeOptions.map((t) => (
                <option key={t} value={t}>
                  {ORDER_TYPE_LABELS[t]}
                </option>
              ))}
            </SelectField>
            {composerTab !== 'super' && (
              <SelectField
                label="Validity"
                name="validity"
                value={validity}
                onChange={(e) => setValidity(e.target.value as DhanValidity)}
              >
                {DHAN_VALIDITIES.map((v) => (
                  <option key={v} value={v}>
                    {v}
                  </option>
                ))}
              </SelectField>
            )}
            <TextField
              label="Quantity"
              name="quantity"
              type="number"
              min="1"
              step="1"
              value={quantity}
              onChange={(e) => setQuantity(e.target.value)}
              required
            />
            {orderType !== 'MARKET' && orderType !== 'STOP_LOSS_MARKET' && (
              <TextField
                label={
                  composerTab === 'super'
                    ? 'Entry limit price (₹)'
                    : composerTab === 'forever' && orderFlag === 'OCO'
                      ? 'Leg 1 (Target) limit price (₹)'
                      : 'Limit price (₹)'
                }
                name="price"
                type="number"
                min="0"
                step="0.01"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                required
              />
            )}
            {(composerTab === 'forever' ||
              orderType === 'STOP_LOSS' ||
              orderType === 'STOP_LOSS_MARKET' ||
              (composerTab === 'regular' && productType === 'CO')) && (
              <TextField
                label={
                  composerTab === 'forever' && orderFlag === 'OCO'
                    ? 'Leg 1 (Target) trigger (₹)'
                    : 'Trigger price (₹)'
                }
                name="triggerPrice"
                type="number"
                min="0"
                step="0.01"
                value={triggerPrice}
                onChange={(e) => setTriggerPrice(e.target.value)}
                required
              />
            )}
            {composerTab !== 'super' && (
              <TextField
                label="Disclosed qty (optional)"
                name="disclosedQuantity"
                type="number"
                min="0"
                step="1"
                value={disclosedQuantity}
                onChange={(e) => setDisclosedQuantity(e.target.value)}
              />
            )}
            <TextField
              label="Correlation ID (optional)"
              name="correlationId"
              maxLength={30}
              placeholder="Max 30 chars"
              value={correlationId}
              onChange={(e) => setCorrelationId(e.target.value)}
            />
          </div>

          {composerTab === 'regular' && (
            <>
              <div className={styles.checksRow}>
                <label className={styles.checkLabel}>
                  <input
                    type="checkbox"
                    checked={afterMarketOrder}
                    onChange={(e) => {
                      setAfterMarketOrder(e.target.checked);
                      if (e.target.checked) setSliceOrder(false);
                    }}
                  />
                  After-market order (AMO)
                </label>
                <label className={styles.checkLabel}>
                  <input
                    type="checkbox"
                    checked={sliceOrder}
                    onChange={(e) => {
                      setSliceOrder(e.target.checked);
                      if (e.target.checked) setAfterMarketOrder(false);
                    }}
                  />
                  Slice above freeze qty
                </label>
              </div>
              {(afterMarketOrder || productType === 'BO') && (
                <div className={styles.grid}>
                  {afterMarketOrder && (
                    <SelectField
                      label="AMO execution window"
                      name="amoTime"
                      value={amoTime}
                      onChange={(e) => setAmoTime(e.target.value as DhanAmoTime)}
                    >
                      {DHAN_AMO_TIMES.map((t) => (
                        <option key={t} value={t}>
                          {AMO_TIME_LABELS[t]}
                        </option>
                      ))}
                    </SelectField>
                  )}
                  {productType === 'BO' && (
                    <>
                      <TextField
                        label="BO profit target jump (₹)"
                        name="boProfitValue"
                        type="number"
                        min="0"
                        step="0.05"
                        value={boProfitValue}
                        onChange={(e) => setBoProfitValue(e.target.value)}
                        required
                      />
                      <TextField
                        label="BO stop-loss jump (₹)"
                        name="boStopLossValue"
                        type="number"
                        min="0"
                        step="0.05"
                        value={boStopLossValue}
                        onChange={(e) => setBoStopLossValue(e.target.value)}
                        required
                      />
                    </>
                  )}
                </div>
              )}
            </>
          )}

          {composerTab === 'forever' && orderFlag === 'OCO' && (
            <div className={styles.subSection}>
              <h3 className={styles.subTitle}>Second leg (Stop-loss)</h3>
              <div className={styles.grid}>
                <TextField
                  label="Leg 2 quantity"
                  name="quantity1"
                  type="number"
                  min="1"
                  step="1"
                  placeholder={quantity || 'Same as leg 1'}
                  value={quantity1}
                  onChange={(e) => setQuantity1(e.target.value)}
                  required
                />
                <TextField
                  label="Leg 2 trigger price (₹)"
                  name="triggerPrice1"
                  type="number"
                  min="0"
                  step="0.01"
                  value={triggerPrice1}
                  onChange={(e) => setTriggerPrice1(e.target.value)}
                  required
                />
                {orderType !== 'MARKET' && (
                  <TextField
                    label="Leg 2 limit price (₹)"
                    name="price1"
                    type="number"
                    min="0"
                    step="0.01"
                    value={price1}
                    onChange={(e) => setPrice1(e.target.value)}
                    required
                  />
                )}
              </div>
            </div>
          )}

          {composerTab === 'super' && (
            <div className={styles.subSection}>
              <h3 className={styles.subTitle}>Target & stop-loss legs</h3>
              <div className={styles.grid}>
                <TextField
                  label="Target price (₹)"
                  name="targetPrice"
                  type="number"
                  min="0"
                  step="0.01"
                  value={targetPrice}
                  onChange={(e) => setTargetPrice(e.target.value)}
                  required
                />
                <TextField
                  label="Stop-loss price (₹)"
                  name="stopLossPrice"
                  type="number"
                  min="0"
                  step="0.01"
                  value={stopLossPrice}
                  onChange={(e) => setStopLossPrice(e.target.value)}
                  required
                />
                <TextField
                  label="Trailing jump (₹, 0 = off)"
                  name="trailingJump"
                  type="number"
                  min="0"
                  step="0.05"
                  value={trailingJump}
                  onChange={(e) => setTrailingJump(e.target.value)}
                />
              </div>
            </div>
          )}

          {margin && (
            <div className={styles.marginBox}>
              <span>
                Total margin: <strong>{fmtInr(margin.totalMargin)}</strong>
              </span>
              <span>Available: {fmtInr(margin.availableBalance)}</span>
              {margin.insufficientBalance !== undefined && margin.insufficientBalance > 0 && (
                <span style={{ color: 'var(--loss)' }}>
                  Shortfall: {fmtInr(margin.insufficientBalance)}
                </span>
              )}
              {margin.brokerage !== undefined && (
                <span>Est. brokerage: {fmtInr(margin.brokerage)}</span>
              )}
              {margin.leverage != null && <span>Leverage: {margin.leverage}×</span>}
            </div>
          )}

          <div className={styles.formFooter}>
            <span className={styles.estimate}>
              {estOrderValue !== null
                ? `Est. value: ${fmtInr(estOrderValue)}`
                : orderType === 'MARKET' || orderType === 'STOP_LOSS_MARKET'
                  ? 'Market execution — final fill price determined by exchange.'
                  : 'Enter quantity and price to see estimated value.'}
            </span>
            <div className={styles.actions}>
              <Button
                variant="secondary"
                disabled={checkingMargin || !securityId || !quantity}
                onClick={() => void handleCheckMargin()}
              >
                {checkingMargin ? 'Checking…' : 'Check margin'}
              </Button>
              <Button type="submit">Review {transactionType.toLowerCase()} order</Button>
            </div>
          </div>
        </form>
      </Card>

      <Card
        title="Orders & activity"
        sub="All amounts in ₹. Modify or cancel live orders directly on Dhan."
      >
        <div role="tablist" aria-label="Order books" className={styles.tabBar}>
          {(
            [
              ['regular', `Regular (${snapshot?.regularOrders.length ?? 0})`],
              ['forever', `Forever (${snapshot?.foreverOrders.length ?? 0})`],
              ['super', `Super (${snapshot?.superOrders.length ?? 0})`],
              ['activity', `Activity log (${snapshot?.activity.length ?? 0})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={bookTab === id}
              className={styles.tabBtn}
              onClick={() => setBookTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        {bookTab === 'regular' && (
          <div className={styles.tableWrap}>
            {!snapshot?.regularOrders.length ? (
              <p className={styles.empty}>No regular orders today.</p>
            ) : (
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Symbol</th>
                    <th>Side</th>
                    <th>Type / Product</th>
                    <th className={styles.num}>Qty</th>
                    <th className={styles.num}>Price / Trigger</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.regularOrders.map((o) => {
                    const sym = o.customSymbol || o.tradingSymbol || o.securityId;
                    return (
                      <tr key={o.orderId}>
                        <td>
                          <strong>{sym}</strong>
                          <div className={styles.subNote}>
                            {o.exchangeSegment} · <span className={styles.mono}>{o.orderId}</span>
                          </div>
                          {o.omsErrorDescription && (
                            <div className={styles.subNote}>{o.omsErrorDescription}</div>
                          )}
                        </td>
                        <td>
                          <span
                            className={`${styles.badge} ${o.transactionType === 'BUY' ? styles.badgeBuy : styles.badgeSell}`}
                          >
                            {o.transactionType}
                          </span>
                        </td>
                        <td>
                          {o.orderType} · {o.productType}
                          {o.afterMarketOrder ? <div className={styles.subNote}>AMO</div> : null}
                        </td>
                        <td className={styles.num}>
                          {o.filledQty ?? 0}/{o.quantity}
                        </td>
                        <td className={styles.num}>
                          {fmtPlain(o.price)}
                          {o.triggerPrice ? <div className={styles.subNote}>Trig {fmtPlain(o.triggerPrice)}</div> : null}
                        </td>
                        <td>
                          <span className={statusBadgeClass(o.orderStatus)}>{o.orderStatus}</span>
                        </td>
                        <td>
                          {isModifiable(o.orderStatus) ? (
                            <div className={styles.rowActions}>
                              <button
                                type="button"
                                className={styles.miniBtn}
                                onClick={() => {
                                  setModifyError(null);
                                  setModifyTarget({ kind: 'regular', order: o });
                                }}
                              >
                                Modify
                              </button>
                              <button
                                type="button"
                                className={`${styles.miniBtn} ${styles.miniDanger}`}
                                onClick={() => openCancelConfirm('regular', o.orderId, sym)}
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <span className={styles.subNote}>—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}

        {bookTab === 'forever' && (
          <div className={styles.tableWrap}>
            {!snapshot?.foreverOrders.length ? (
              <p className={styles.empty}>No Forever (GTT) orders active.</p>
            ) : (
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Symbol</th>
                    <th>Side / Flag</th>
                    <th>Product</th>
                    <th className={styles.num}>Qty</th>
                    <th className={styles.num}>Trigger / Limit</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.foreverOrders.map((o) => {
                    const sym = o.tradingSymbol || o.securityId;
                    return (
                      <tr key={o.orderId}>
                        <td>
                          <strong>{sym}</strong>
                          <div className={styles.subNote}>
                            {o.exchangeSegment} · <span className={styles.mono}>{o.orderId}</span>
                          </div>
                          {o.expiryDate && (
                            <div className={styles.subNote}>Expires {o.expiryDate}</div>
                          )}
                        </td>
                        <td>
                          <span
                            className={`${styles.badge} ${o.transactionType === 'BUY' ? styles.badgeBuy : styles.badgeSell}`}
                          >
                            {o.transactionType}
                          </span>{' '}
                          <span className={styles.badge}>{o.orderFlag ?? 'SINGLE'}</span>
                        </td>
                        <td>
                          {o.orderType} · {o.productType}
                        </td>
                        <td className={styles.num}>
                          {o.quantity}
                          {o.orderFlag === 'OCO' && o.quantity1 ? (
                            <div className={styles.subNote}>L2: {o.quantity1}</div>
                          ) : null}
                        </td>
                        <td className={styles.num}>
                          T {fmtPlain(o.triggerPrice)} / {fmtPlain(o.price)}
                          {o.orderFlag === 'OCO' && (
                            <div className={styles.subNote}>
                              L2 T {fmtPlain(o.triggerPrice1)} / {fmtPlain(o.price1)}
                            </div>
                          )}
                        </td>
                        <td>
                          <span className={statusBadgeClass(o.orderStatus)}>{o.orderStatus}</span>
                        </td>
                        <td>
                          {isModifiable(o.orderStatus) ? (
                            <div className={styles.rowActions}>
                              <button
                                type="button"
                                className={styles.miniBtn}
                                onClick={() => {
                                  setModifyError(null);
                                  setModifyTarget({ kind: 'forever', order: o });
                                }}
                              >
                                Modify
                              </button>
                              <button
                                type="button"
                                className={`${styles.miniBtn} ${styles.miniDanger}`}
                                onClick={() => openCancelConfirm('forever', o.orderId, sym)}
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <span className={styles.subNote}>—</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}

        {bookTab === 'super' && (
          <div className={styles.tableWrap}>
            {!snapshot?.superOrders.length ? (
              <p className={styles.empty}>No Super orders today.</p>
            ) : (
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Symbol</th>
                    <th>Side</th>
                    <th className={styles.num}>Qty</th>
                    <th className={styles.num}>Entry / Target / SL</th>
                    <th>Status</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.superOrders.map((o) => {
                    const sym = o.tradingSymbol || o.securityId;
                    return (
                      <tr key={o.orderId}>
                        <td>
                          <strong>{sym}</strong>
                          <div className={styles.subNote}>
                            {o.exchangeSegment} · <span className={styles.mono}>{o.orderId}</span>
                          </div>
                        </td>
                        <td>
                          <span
                            className={`${styles.badge} ${o.transactionType === 'BUY' ? styles.badgeBuy : styles.badgeSell}`}
                          >
                            {o.transactionType}
                          </span>
                        </td>
                        <td className={styles.num}>{o.quantity}</td>
                        <td className={styles.num}>
                          E {fmtPlain(o.price)} · T {fmtPlain(o.targetPrice)} · SL{' '}
                          {fmtPlain(o.stopLossPrice)}
                          {o.trailingJump ? (
                            <div className={styles.subNote}>Trail {fmtPlain(o.trailingJump)}</div>
                          ) : null}
                        </td>
                        <td>
                          <span className={statusBadgeClass(o.orderStatus)}>{o.orderStatus}</span>
                        </td>
                        <td>
                          <div className={styles.rowActions}>
                            <button
                              type="button"
                              className={styles.miniBtn}
                              onClick={() => {
                                setModifyError(null);
                                setModifyTarget({ kind: 'super', order: o });
                              }}
                            >
                              Modify
                            </button>
                            <button
                              type="button"
                              className={`${styles.miniBtn} ${styles.miniDanger}`}
                              onClick={() =>
                                openCancelConfirm('super', o.orderId, sym, 'ENTRY_LEG')
                              }
                            >
                              Cancel entry
                            </button>
                            <button
                              type="button"
                              className={`${styles.miniBtn} ${styles.miniDanger}`}
                              onClick={() =>
                                openCancelConfirm('super', o.orderId, sym, 'TARGET_LEG')
                              }
                            >
                              Cancel target
                            </button>
                            <button
                              type="button"
                              className={`${styles.miniBtn} ${styles.miniDanger}`}
                              onClick={() =>
                                openCancelConfirm('super', o.orderId, sym, 'STOP_LOSS_LEG')
                              }
                            >
                              Cancel SL
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        )}

        {bookTab === 'activity' && (
          <div className={styles.tableWrap}>
            {!snapshot?.activity.length ? (
              <p className={styles.empty}>No orders submitted from Hisaab yet.</p>
            ) : (
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Time</th>
                    <th>Action / Kind</th>
                    <th>Symbol</th>
                    <th className={styles.num}>Qty</th>
                    <th>Result</th>
                    <th>Details</th>
                  </tr>
                </thead>
                <tbody>
                  {snapshot.activity.map((row) => (
                    <tr key={row.id}>
                      <td className={styles.subNote}>{row.createdAt.replace('T', ' ').slice(0, 19)}</td>
                      <td>
                        <strong>{row.action}</strong> · {row.orderKind}
                        {row.orderFlag ? ` (${row.orderFlag})` : ''}
                        {row.legName ? <div className={styles.subNote}>{row.legName}</div> : null}
                      </td>
                      <td>
                        {row.symbol ?? '—'}
                        {row.transactionType ? (
                          <div className={styles.subNote}>
                            {row.transactionType} · {row.productType ?? ''}
                          </div>
                        ) : null}
                      </td>
                      <td className={styles.num}>{row.quantity ?? '—'}</td>
                      <td>
                        <span
                          className={statusBadgeClass(
                            row.status === 'error' ? 'ERROR' : row.orderStatus ?? 'SUCCESS',
                          )}
                        >
                          {row.status === 'error' ? 'ERROR' : row.orderStatus ?? 'SUCCESS'}
                        </span>
                      </td>
                      <td>
                        {row.dhanOrderId && (
                          <div className={styles.mono}>{row.dhanOrderId}</div>
                        )}
                        {row.errorMessage && (
                          <div className={styles.subNote}>{row.errorMessage}</div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </Card>

      <ConfirmDialog
        summary={confirmState?.summary ?? null}
        busy={submitting}
        error={dialogError}
        onConfirm={() => void runConfirmed()}
        onClose={() => {
          setConfirmState(null);
          setDialogError(null);
        }}
      />

      <ModifyOrderDialog
        target={modifyTarget}
        accountKey={accountKey}
        busy={submitting}
        error={modifyError}
        onSubmit={(payload) => void runModify(payload)}
        onClose={() => {
          setModifyTarget(null);
          setModifyError(null);
        }}
      />
    </div>
  );
}
