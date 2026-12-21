'use server';

import { and, desc, eq } from 'drizzle-orm';
import { revalidatePath } from 'next/cache';
import { AuthError, requireProfileAccess } from '@/lib/auth/session';
import {
  calculateDhanMargin,
  getDhanFundLimit,
  getDhanHoldings,
  getDhanIpStatus,
  type DhanFundLimit,
  type DhanHolding,
  type DhanIpStatus,
  type DhanMarginResult,
} from '@/lib/brokers/dhan/client';
import {
  getDhanAccounts,
  getDhanAccountSummaries,
  type DhanAccountConfig,
  type DhanAccountSummary,
} from '@/lib/brokers/dhan/config';
import { findDhanInstruments } from '@/lib/brokers/dhan/instrumentCache';
import type { DhanInstrument } from '@/lib/brokers/dhan/instruments';
import {
  cancelDhanForeverOrder,
  cancelDhanOrder,
  cancelDhanSuperOrderLeg,
  getDhanForeverOrders,
  getDhanOrders,
  getDhanSuperOrders,
  modifyDhanForeverOrder,
  modifyDhanOrder,
  modifyDhanSuperOrder,
  placeDhanForeverOrder,
  placeDhanOrder,
  placeDhanSlicedOrder,
  placeDhanSuperOrder,
  type DhanForeverOrder,
  type DhanRegularOrder,
  type DhanSuperOrder,
} from '@/lib/brokers/dhan/orders';
import {
  buildForeverOrderPayload,
  buildModifyForeverPayload,
  buildModifyRegularPayload,
  buildModifySuperPayload,
  buildRegularOrderPayload,
  buildSuperOrderPayload,
  cancelOrderSchema,
  modifyForeverOrderSchema,
  modifyRegularOrderSchema,
  modifySuperOrderSchema,
  placeForeverOrderSchema,
  placeRegularOrderSchema,
  placeSuperOrderSchema,
  type DhanExchangeSegment,
} from '@/lib/brokers/dhan/orderSchemas';
import { db } from '@/lib/db/client';
import { brokerOrders, type BrokerOrder } from '@/lib/db/schema';
import { failed, invalid, type ActionFailure } from '@/lib/validation/money';

export type DhanTradingSnapshot = {
  accountKey: string;
  fundLimit: DhanFundLimit | null;
  ipStatus: DhanIpStatus | null;
  regularOrders: DhanRegularOrder[];
  foreverOrders: DhanForeverOrder[];
  superOrders: DhanSuperOrder[];
  holdings: DhanHolding[];
  activity: BrokerOrder[];
  warnings: string[];
};

export type DhanOrderActionResult =
  | {
      ok: true;
      orderId: string;
      orderIds?: string[];
      orderStatus: string;
      message: string;
    }
  | ActionFailure;

function revalidateOrders() {
  revalidatePath('/investments/orders');
  revalidatePath('/investments', 'layout');
}

async function requireDhanOwner(accountKey?: string): Promise<{
  userId: number;
  profileId: number;
  account: DhanAccountConfig | null;
}> {
  const session = await requireProfileAccess({ write: true });
  if (session.activeProfile.role !== 'owner' && session.user.role !== 'admin') {
    throw new AuthError(
      'FORBIDDEN',
      'Only the profile owner or household admin can place or modify Dhan orders.',
    );
  }
  if (!accountKey) {
    return {
      userId: session.user.id,
      profileId: session.activeProfile.id,
      account: null,
    };
  }
  const account = getDhanAccounts().find(
    (a) => a.key === accountKey && a.profileId === session.activeProfile.id,
  );
  if (!account) {
    throw new Error(`Dhan account "${accountKey}" is not configured for this profile.`);
  }
  return { userId: session.user.id, profileId: session.activeProfile.id, account };
}

function logBrokerOrder(row: typeof brokerOrders.$inferInsert) {
  try {
    db.insert(brokerOrders).values(row).run();
  } catch {
    // Do not mask an already-executed Dhan API response if local audit logging fails.
  }
}

export async function listDhanOrderAccounts(): Promise<
  { ok: true; accounts: DhanAccountSummary[] } | ActionFailure
> {
  try {
    const { activeProfile } = await requireProfileAccess({ write: false });
    const accounts = getDhanAccountSummaries().filter((a) => a.profileId === activeProfile.id);
    return { ok: true, accounts };
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    return failed(error instanceof Error ? error.message : 'Invalid Dhan configuration.');
  }
}

export async function getDhanTradingSnapshot(input: {
  accountKey: string;
}): Promise<{ ok: true; data: DhanTradingSnapshot } | ActionFailure> {
  try {
    const { profileId, account } = await requireDhanOwner(input.accountKey);
    if (!account) return failed('Select a Dhan account.');

    const warnings: string[] = [];
    const safe = async <T>(label: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        return await fn();
      } catch (error) {
        warnings.push(`${label}: ${error instanceof Error ? error.message : 'unavailable'}`);
        return fallback;
      }
    };

    const [fundLimit, ipStatus, regularOrders, foreverOrders, superOrders, holdings] =
      await Promise.all([
        safe('Funds', () => getDhanFundLimit(account), null),
        safe('Static IP', () => getDhanIpStatus(account), null),
        safe('Regular orders', () => getDhanOrders(account), []),
        safe('Forever orders', () => getDhanForeverOrders(account), []),
        safe('Super orders', () => getDhanSuperOrders(account), []),
        safe('Holdings', () => getDhanHoldings(account), []),
      ]);

    const activity = db
      .select()
      .from(brokerOrders)
      .where(
        and(eq(brokerOrders.profileId, profileId), eq(brokerOrders.accountKey, account.key)),
      )
      .orderBy(desc(brokerOrders.id))
      .limit(50)
      .all();

    return {
      ok: true,
      data: {
        accountKey: account.key,
        fundLimit,
        ipStatus,
        regularOrders,
        foreverOrders,
        superOrders,
        holdings,
        activity,
        warnings,
      },
    };
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    return failed(error instanceof Error ? error.message : 'Could not load Dhan orders.');
  }
}

export async function searchDhanInstrumentsAction(input: {
  query: string;
  exchangeSegment?: DhanExchangeSegment | '';
  refresh?: boolean;
}): Promise<{ ok: true; items: DhanInstrument[] } | ActionFailure> {
  try {
    await requireDhanOwner();
    if (!input.query.trim()) return { ok: true, items: [] };
    const items = await findDhanInstruments(input.query, input.exchangeSegment, {
      limit: 20,
      forceRefresh: input.refresh ?? false,
    });
    return { ok: true, items };
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    return failed(error instanceof Error ? error.message : 'Instrument search failed.');
  }
}

export async function previewDhanMarginAction(input: {
  accountKey: string;
  exchangeSegment: string;
  transactionType: 'BUY' | 'SELL';
  quantity: number;
  productType: string;
  securityId: string;
  price: number;
  triggerPrice?: number;
}): Promise<{ ok: true; margin: DhanMarginResult } | ActionFailure> {
  try {
    const { account } = await requireDhanOwner(input.accountKey);
    if (!account) return failed('Select a Dhan account.');
    if (!/^\d+$/.test(input.securityId.trim())) {
      return failed('Enter a numeric Dhan security ID first.', 'securityId');
    }
    if (!Number.isFinite(input.quantity) || input.quantity <= 0) {
      return failed('Enter a quantity greater than zero.', 'quantity');
    }
    const margin = await calculateDhanMargin(account, {
      exchangeSegment: input.exchangeSegment,
      transactionType: input.transactionType,
      quantity: Math.round(input.quantity),
      productType: input.productType,
      securityId: input.securityId.trim(),
      price: Number.isFinite(input.price) && input.price >= 0 ? input.price : 0,
      ...(input.triggerPrice && input.triggerPrice > 0 ? { triggerPrice: input.triggerPrice } : {}),
    });
    return { ok: true, margin };
  } catch (error) {
    if (error instanceof AuthError) return failed(error.message);
    return failed(error instanceof Error ? error.message : 'Could not calculate margin.');
  }
}

export async function placeRegularOrderAction(
  raw: unknown,
): Promise<DhanOrderActionResult> {
  const parsed = placeRegularOrderSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;

  let ctx: Awaited<ReturnType<typeof requireDhanOwner>>;
  try {
    ctx = await requireDhanOwner(input.accountKey);
  } catch (error) {
    return failed(error instanceof Error ? error.message : 'Unauthorized.');
  }
  const account = ctx.account!;
  const payload = buildRegularOrderPayload(account.clientId, input);

  try {
    if (input.kind === 'slice') {
      const acks = await placeDhanSlicedOrder(account, payload);
      const primary = acks[0];
      const orderIds = acks.map((a) => a.orderId);
      const statusText = primary?.orderStatus ?? 'TRANSIT';
      logBrokerOrder({
        accountKey: account.key,
        profileId: ctx.profileId,
        userId: ctx.userId,
        broker: 'dhan',
        orderKind: 'slice',
        action: 'place',
        correlationId: payload.correlationId,
        dhanOrderId: orderIds.join(','),
        securityId: input.securityId,
        symbol: input.symbol,
        exchangeSegment: input.exchangeSegment,
        transactionType: input.transactionType,
        productType: input.productType,
        orderType: input.orderType,
        quantity: input.quantity,
        price: String(payload.price),
        triggerPrice: String(payload.triggerPrice),
        requestJson: JSON.stringify(payload),
        responseJson: JSON.stringify(acks),
        status: 'success',
        orderStatus: statusText,
        errorMessage: null,
      });
      revalidateOrders();
      return {
        ok: true,
        orderId: primary?.orderId ?? '',
        orderIds,
        orderStatus: statusText,
        message: `Sliced order placed (${acks.length} slice${acks.length === 1 ? '' : 's'}).`,
      };
    }

    const ack = await placeDhanOrder(account, payload);
    const statusText = ack.orderStatus ?? 'TRANSIT';
    logBrokerOrder({
      accountKey: account.key,
      profileId: ctx.profileId,
      userId: ctx.userId,
      broker: 'dhan',
      orderKind: 'regular',
      action: 'place',
      correlationId: payload.correlationId,
      dhanOrderId: ack.orderId,
      securityId: input.securityId,
      symbol: input.symbol,
      exchangeSegment: input.exchangeSegment,
      transactionType: input.transactionType,
      productType: input.productType,
      orderType: input.orderType,
      quantity: input.quantity,
      price: String(payload.price),
      triggerPrice: String(payload.triggerPrice),
      requestJson: JSON.stringify(payload),
      responseJson: JSON.stringify(ack),
      status: 'success',
      orderStatus: statusText,
      errorMessage: null,
    });
    revalidateOrders();
    return {
      ok: true,
      orderId: ack.orderId,
      orderStatus: statusText,
      message: `${input.transactionType} ${input.quantity} ${input.symbol} placed (${statusText}).`,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Order placement failed.';
    logBrokerOrder({
      accountKey: account.key,
      profileId: ctx.profileId,
      userId: ctx.userId,
      broker: 'dhan',
      orderKind: input.kind,
      action: 'place',
      correlationId: payload.correlationId,
      securityId: input.securityId,
      symbol: input.symbol,
      exchangeSegment: input.exchangeSegment,
      transactionType: input.transactionType,
      productType: input.productType,
      orderType: input.orderType,
      quantity: input.quantity,
      price: String(payload.price),
      triggerPrice: String(payload.triggerPrice),
      requestJson: JSON.stringify(payload),
      responseJson: null,
      status: 'error',
      orderStatus: null,
      errorMessage: msg,
    });
    revalidateOrders();
    return failed(msg);
  }
}

export async function placeForeverOrderAction(
  raw: unknown,
): Promise<DhanOrderActionResult> {
  const parsed = placeForeverOrderSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;

  let ctx: Awaited<ReturnType<typeof requireDhanOwner>>;
  try {
    ctx = await requireDhanOwner(input.accountKey);
  } catch (error) {
    return failed(error instanceof Error ? error.message : 'Unauthorized.');
  }
  const account = ctx.account!;
  const payload = buildForeverOrderPayload(account.clientId, input);

  try {
    const ack = await placeDhanForeverOrder(account, payload);
    const statusText = ack.orderStatus ?? 'PENDING';
    logBrokerOrder({
      accountKey: account.key,
      profileId: ctx.profileId,
      userId: ctx.userId,
      broker: 'dhan',
      orderKind: 'forever',
      action: 'place',
      correlationId: payload.correlationId,
      dhanOrderId: ack.orderId,
      securityId: input.securityId,
      symbol: input.symbol,
      exchangeSegment: input.exchangeSegment,
      transactionType: input.transactionType,
      productType: input.productType,
      orderType: input.orderType,
      orderFlag: input.orderFlag,
      quantity: input.quantity,
      price: String(payload.price),
      triggerPrice: String(payload.triggerPrice),
      requestJson: JSON.stringify(payload),
      responseJson: JSON.stringify(ack),
      status: 'success',
      orderStatus: statusText,
      errorMessage: null,
    });
    revalidateOrders();
    return {
      ok: true,
      orderId: ack.orderId,
      orderStatus: statusText,
      message: `Forever (${input.orderFlag}) order placed for ${input.symbol} (${statusText}).`,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Forever order placement failed.';
    logBrokerOrder({
      accountKey: account.key,
      profileId: ctx.profileId,
      userId: ctx.userId,
      broker: 'dhan',
      orderKind: 'forever',
      action: 'place',
      correlationId: payload.correlationId,
      securityId: input.securityId,
      symbol: input.symbol,
      exchangeSegment: input.exchangeSegment,
      transactionType: input.transactionType,
      productType: input.productType,
      orderType: input.orderType,
      orderFlag: input.orderFlag,
      quantity: input.quantity,
      price: String(payload.price),
      triggerPrice: String(payload.triggerPrice),
      requestJson: JSON.stringify(payload),
      responseJson: null,
      status: 'error',
      orderStatus: null,
      errorMessage: msg,
    });
    revalidateOrders();
    return failed(msg);
  }
}

export async function placeSuperOrderAction(
  raw: unknown,
): Promise<DhanOrderActionResult> {
  const parsed = placeSuperOrderSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;

  let ctx: Awaited<ReturnType<typeof requireDhanOwner>>;
  try {
    ctx = await requireDhanOwner(input.accountKey);
  } catch (error) {
    return failed(error instanceof Error ? error.message : 'Unauthorized.');
  }
  const account = ctx.account!;
  const payload = buildSuperOrderPayload(account.clientId, input);

  try {
    const ack = await placeDhanSuperOrder(account, payload);
    const statusText = ack.orderStatus ?? 'TRANSIT';
    logBrokerOrder({
      accountKey: account.key,
      profileId: ctx.profileId,
      userId: ctx.userId,
      broker: 'dhan',
      orderKind: 'super',
      action: 'place',
      correlationId: payload.correlationId,
      dhanOrderId: ack.orderId,
      securityId: input.securityId,
      symbol: input.symbol,
      exchangeSegment: input.exchangeSegment,
      transactionType: input.transactionType,
      productType: input.productType,
      orderType: input.orderType,
      quantity: input.quantity,
      price: String(payload.price),
      triggerPrice: String(payload.stopLossPrice),
      requestJson: JSON.stringify(payload),
      responseJson: JSON.stringify(ack),
      status: 'success',
      orderStatus: statusText,
      errorMessage: null,
    });
    revalidateOrders();
    return {
      ok: true,
      orderId: ack.orderId,
      orderStatus: statusText,
      message: `Super order placed for ${input.symbol} (${statusText}).`,
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Super order placement failed.';
    logBrokerOrder({
      accountKey: account.key,
      profileId: ctx.profileId,
      userId: ctx.userId,
      broker: 'dhan',
      orderKind: 'super',
      action: 'place',
      correlationId: payload.correlationId,
      securityId: input.securityId,
      symbol: input.symbol,
      exchangeSegment: input.exchangeSegment,
      transactionType: input.transactionType,
      productType: input.productType,
      orderType: input.orderType,
      quantity: input.quantity,
      price: String(payload.price),
      triggerPrice: String(payload.stopLossPrice),
      requestJson: JSON.stringify(payload),
      responseJson: null,
      status: 'error',
      orderStatus: null,
      errorMessage: msg,
    });
    revalidateOrders();
    return failed(msg);
  }
}

export async function modifyDhanOrderAction(
  raw: unknown,
): Promise<DhanOrderActionResult> {
  const kind = (raw as { kind?: unknown } | null)?.kind;
  if (kind === 'regular') {
    const parsed = modifyRegularOrderSchema.safeParse(raw);
    if (!parsed.success) return invalid(parsed.error);
    const input = parsed.data;
    let ctx: Awaited<ReturnType<typeof requireDhanOwner>>;
    try {
      ctx = await requireDhanOwner(input.accountKey);
    } catch (error) {
      return failed(error instanceof Error ? error.message : 'Unauthorized.');
    }
    const account = ctx.account!;
    const payload = buildModifyRegularPayload(account.clientId, input);
    try {
      const ack = await modifyDhanOrder(account, input.orderId, payload);
      const statusText = ack.orderStatus ?? 'MODIFIED';
      logBrokerOrder({
        accountKey: account.key,
        profileId: ctx.profileId,
        userId: ctx.userId,
        broker: 'dhan',
        orderKind: 'regular',
        action: 'modify',
        dhanOrderId: ack.orderId,
        symbol: input.symbol ?? null,
        orderType: input.orderType,
        legName: input.legName ?? null,
        quantity: input.quantity,
        price: String(payload.price),
        triggerPrice: String(payload.triggerPrice),
        requestJson: JSON.stringify(payload),
        responseJson: JSON.stringify(ack),
        status: 'success',
        orderStatus: statusText,
        errorMessage: null,
      });
      revalidateOrders();
      return { ok: true, orderId: ack.orderId, orderStatus: statusText, message: 'Order modified.' };
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Order modification failed.';
      logBrokerOrder({
        accountKey: account.key,
        profileId: ctx.profileId,
        userId: ctx.userId,
        broker: 'dhan',
        orderKind: 'regular',
        action: 'modify',
        dhanOrderId: input.orderId,
        symbol: input.symbol ?? null,
        requestJson: JSON.stringify(payload),
        status: 'error',
        errorMessage: msg,
      });
      revalidateOrders();
      return failed(msg);
    }
  }

  if (kind === 'forever') {
    const parsed = modifyForeverOrderSchema.safeParse(raw);
    if (!parsed.success) return invalid(parsed.error);
    const input = parsed.data;
    let ctx: Awaited<ReturnType<typeof requireDhanOwner>>;
    try {
      ctx = await requireDhanOwner(input.accountKey);
    } catch (error) {
      return failed(error instanceof Error ? error.message : 'Unauthorized.');
    }
    const account = ctx.account!;
    const payload = buildModifyForeverPayload(account.clientId, input);
    try {
      const ack = await modifyDhanForeverOrder(account, input.orderId, payload);
      const statusText = ack.orderStatus ?? 'MODIFIED';
      logBrokerOrder({
        accountKey: account.key,
        profileId: ctx.profileId,
        userId: ctx.userId,
        broker: 'dhan',
        orderKind: 'forever',
        action: 'modify',
        dhanOrderId: ack.orderId,
        symbol: input.symbol ?? null,
        orderFlag: input.orderFlag,
        orderType: input.orderType,
        legName: input.legName,
        quantity: input.quantity,
        price: String(payload.price),
        triggerPrice: String(payload.triggerPrice),
        requestJson: JSON.stringify(payload),
        responseJson: JSON.stringify(ack),
        status: 'success',
        orderStatus: statusText,
        errorMessage: null,
      });
      revalidateOrders();
      return {
        ok: true,
        orderId: ack.orderId,
        orderStatus: statusText,
        message: 'Forever order modified.',
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Forever order modification failed.';
      logBrokerOrder({
        accountKey: account.key,
        profileId: ctx.profileId,
        userId: ctx.userId,
        broker: 'dhan',
        orderKind: 'forever',
        action: 'modify',
        dhanOrderId: input.orderId,
        symbol: input.symbol ?? null,
        orderFlag: input.orderFlag,
        legName: input.legName,
        requestJson: JSON.stringify(payload),
        status: 'error',
        errorMessage: msg,
      });
      revalidateOrders();
      return failed(msg);
    }
  }

  if (kind === 'super') {
    const parsed = modifySuperOrderSchema.safeParse(raw);
    if (!parsed.success) return invalid(parsed.error);
    const input = parsed.data;
    let ctx: Awaited<ReturnType<typeof requireDhanOwner>>;
    try {
      ctx = await requireDhanOwner(input.accountKey);
    } catch (error) {
      return failed(error instanceof Error ? error.message : 'Unauthorized.');
    }
    const account = ctx.account!;
    const payload = buildModifySuperPayload(account.clientId, input);
    try {
      const ack = await modifyDhanSuperOrder(account, input.orderId, payload);
      const statusText = ack.orderStatus ?? 'MODIFIED';
      logBrokerOrder({
        accountKey: account.key,
        profileId: ctx.profileId,
        userId: ctx.userId,
        broker: 'dhan',
        orderKind: 'super',
        action: 'modify',
        dhanOrderId: ack.orderId,
        symbol: input.symbol ?? null,
        legName: input.legName,
        quantity: input.quantity ?? null,
        price: input.price !== undefined ? String(input.price) : null,
        requestJson: JSON.stringify(payload),
        responseJson: JSON.stringify(ack),
        status: 'success',
        orderStatus: statusText,
        errorMessage: null,
      });
      revalidateOrders();
      return {
        ok: true,
        orderId: ack.orderId,
        orderStatus: statusText,
        message: 'Super order modified.',
      };
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Super order modification failed.';
      logBrokerOrder({
        accountKey: account.key,
        profileId: ctx.profileId,
        userId: ctx.userId,
        broker: 'dhan',
        orderKind: 'super',
        action: 'modify',
        dhanOrderId: input.orderId,
        symbol: input.symbol ?? null,
        legName: input.legName,
        requestJson: JSON.stringify(payload),
        status: 'error',
        errorMessage: msg,
      });
      revalidateOrders();
      return failed(msg);
    }
  }

  return failed('Unknown order type.');
}

export async function cancelDhanOrderAction(
  raw: unknown,
): Promise<DhanOrderActionResult> {
  const parsed = cancelOrderSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const input = parsed.data;

  let ctx: Awaited<ReturnType<typeof requireDhanOwner>>;
  try {
    ctx = await requireDhanOwner(input.accountKey);
  } catch (error) {
    return failed(error instanceof Error ? error.message : 'Unauthorized.');
  }
  const account = ctx.account!;

  try {
    const ack =
      input.kind === 'regular'
        ? await cancelDhanOrder(account, input.orderId)
        : input.kind === 'forever'
          ? await cancelDhanForeverOrder(account, input.orderId)
          : await cancelDhanSuperOrderLeg(
              account,
              input.orderId,
              input.legName ?? 'ENTRY_LEG',
            );
    const statusText = ack.orderStatus ?? 'CANCELLED';
    logBrokerOrder({
      accountKey: account.key,
      profileId: ctx.profileId,
      userId: ctx.userId,
      broker: 'dhan',
      orderKind: input.kind,
      action: 'cancel',
      dhanOrderId: ack.orderId,
      symbol: input.symbol ?? null,
      legName: input.legName ?? null,
      responseJson: JSON.stringify(ack),
      status: 'success',
      orderStatus: statusText,
      errorMessage: null,
    });
    revalidateOrders();
    return {
      ok: true,
      orderId: ack.orderId,
      orderStatus: statusText,
      message: 'Order cancelled.',
    };
  } catch (error) {
    const msg = error instanceof Error ? error.message : 'Order cancellation failed.';
    logBrokerOrder({
      accountKey: account.key,
      profileId: ctx.profileId,
      userId: ctx.userId,
      broker: 'dhan',
      orderKind: input.kind,
      action: 'cancel',
      dhanOrderId: input.orderId,
      symbol: input.symbol ?? null,
      legName: input.legName ?? null,
      status: 'error',
      errorMessage: msg,
    });
    revalidateOrders();
    return failed(msg);
  }
}
