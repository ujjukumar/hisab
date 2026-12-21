import 'server-only';
import { z } from 'zod';
import { dhanRequest } from './client';
import type { DhanAccountConfig } from './config';

const orderAckSchema = z
  .object({
    orderId: z.string(),
    orderStatus: z.string().optional(),
  })
  .passthrough();

const regularOrderRowSchema = z
  .object({
    dhanClientId: z.string().nullable().optional(),
    orderId: z.string(),
    exchangeOrderId: z.string().nullable().optional(),
    correlationId: z.string().nullable().optional(),
    orderStatus: z.string(),
    transactionType: z.string(),
    exchangeSegment: z.string(),
    productType: z.string(),
    orderType: z.string(),
    validity: z.string().nullable().optional(),
    tradingSymbol: z.string().nullable().optional(),
    customSymbol: z.string().nullable().optional(),
    securityId: z.string(),
    quantity: z.number(),
    disclosedQuantity: z.number().nullable().optional(),
    price: z.number().nullable().optional(),
    triggerPrice: z.number().nullable().optional(),
    afterMarketOrder: z.boolean().nullable().optional(),
    boProfitValue: z.number().nullable().optional(),
    boStopLossValue: z.number().nullable().optional(),
    legName: z.string().nullable().optional(),
    createTime: z.string().nullable().optional(),
    updateTime: z.string().nullable().optional(),
    filledQty: z.number().nullable().optional(),
    remainingQuantity: z.number().nullable().optional(),
    averageTradedPrice: z.number().nullable().optional(),
    omsErrorDescription: z.string().nullable().optional(),
  })
  .passthrough();

const foreverOrderRowSchema = z
  .object({
    dhanClientId: z.string().nullable().optional(),
    orderId: z.string(),
    orderStatus: z.string(),
    transactionType: z.string(),
    exchangeSegment: z.string(),
    productType: z.string(),
    orderType: z.string(),
    orderFlag: z.string().nullable().optional(),
    validity: z.string().nullable().optional(),
    tradingSymbol: z.string().nullable().optional(),
    securityId: z.string(),
    quantity: z.number(),
    price: z.number().nullable().optional(),
    triggerPrice: z.number().nullable().optional(),
    price1: z.number().nullable().optional(),
    triggerPrice1: z.number().nullable().optional(),
    quantity1: z.number().nullable().optional(),
    legName: z.string().nullable().optional(),
    createTime: z.string().nullable().optional(),
    updateTime: z.string().nullable().optional(),
    expiryDate: z.string().nullable().optional(),
    omsErrorDescription: z.string().nullable().optional(),
  })
  .passthrough();

const superOrderLegSchema = z
  .object({
    orderId: z.string().nullable().optional(),
    legName: z.string(),
    transactionType: z.string().nullable().optional(),
    totalQuantity: z.number().nullable().optional(),
    remainingQuantity: z.number().nullable().optional(),
    triggeredQuantity: z.number().nullable().optional(),
    price: z.number().nullable().optional(),
    orderStatus: z.string().nullable().optional(),
    trailingJump: z.number().nullable().optional(),
  })
  .passthrough();

const superOrderRowSchema = z
  .object({
    dhanClientId: z.string().nullable().optional(),
    orderId: z.string(),
    correlationId: z.string().nullable().optional(),
    orderStatus: z.string(),
    transactionType: z.string(),
    exchangeSegment: z.string(),
    productType: z.string(),
    orderType: z.string(),
    tradingSymbol: z.string().nullable().optional(),
    securityId: z.string(),
    quantity: z.number(),
    remainingQuantity: z.number().nullable().optional(),
    ltp: z.number().nullable().optional(),
    price: z.number().nullable().optional(),
    targetPrice: z.number().nullable().optional(),
    stopLossPrice: z.number().nullable().optional(),
    trailingJump: z.number().nullable().optional(),
    afterMarketOrder: z.boolean().nullable().optional(),
    legName: z.string().nullable().optional(),
    createTime: z.string().nullable().optional(),
    updateTime: z.string().nullable().optional(),
    omsErrorDescription: z.string().nullable().optional(),
    legDetails: z.array(superOrderLegSchema).nullable().optional(),
  })
  .passthrough();

export type DhanOrderAck = z.infer<typeof orderAckSchema>;
export type DhanRegularOrder = z.infer<typeof regularOrderRowSchema>;
export type DhanForeverOrder = z.infer<typeof foreverOrderRowSchema>;
export type DhanSuperOrder = z.infer<typeof superOrderRowSchema>;

export async function getDhanOrders(account: DhanAccountConfig): Promise<DhanRegularOrder[]> {
  const raw = await dhanRequest(account, 'GET', '/v2/orders');
  if (!Array.isArray(raw)) return [];
  return z.array(regularOrderRowSchema).parse(raw);
}

export async function placeDhanOrder(
  account: DhanAccountConfig,
  payload: Record<string, unknown>,
): Promise<DhanOrderAck> {
  const raw = await dhanRequest(account, 'POST', '/v2/orders', payload);
  return orderAckSchema.parse(raw);
}

export async function placeDhanSlicedOrder(
  account: DhanAccountConfig,
  payload: Record<string, unknown>,
): Promise<DhanOrderAck[]> {
  const raw = await dhanRequest(account, 'POST', '/v2/orders/slicing', payload);
  if (Array.isArray(raw)) return z.array(orderAckSchema).parse(raw);
  return [orderAckSchema.parse(raw)];
}

export async function modifyDhanOrder(
  account: DhanAccountConfig,
  orderId: string,
  payload: Record<string, unknown>,
): Promise<DhanOrderAck> {
  const raw = await dhanRequest(
    account,
    'PUT',
    `/v2/orders/${encodeURIComponent(orderId)}`,
    payload,
  );
  return orderAckSchema.parse(raw);
}

export async function cancelDhanOrder(
  account: DhanAccountConfig,
  orderId: string,
): Promise<DhanOrderAck> {
  const raw = await dhanRequest(
    account,
    'DELETE',
    `/v2/orders/${encodeURIComponent(orderId)}`,
  );
  return orderAckSchema.parse(raw);
}

export async function getDhanForeverOrders(
  account: DhanAccountConfig,
): Promise<DhanForeverOrder[]> {
  const raw = await dhanRequest(account, 'GET', '/v2/forever/orders');
  if (!Array.isArray(raw)) return [];
  return z.array(foreverOrderRowSchema).parse(raw);
}

export async function placeDhanForeverOrder(
  account: DhanAccountConfig,
  payload: Record<string, unknown>,
): Promise<DhanOrderAck> {
  const raw = await dhanRequest(account, 'POST', '/v2/forever/orders', payload);
  return orderAckSchema.parse(raw);
}

export async function modifyDhanForeverOrder(
  account: DhanAccountConfig,
  orderId: string,
  payload: Record<string, unknown>,
): Promise<DhanOrderAck> {
  const raw = await dhanRequest(
    account,
    'PUT',
    `/v2/forever/orders/${encodeURIComponent(orderId)}`,
    payload,
  );
  return orderAckSchema.parse(raw);
}

export async function cancelDhanForeverOrder(
  account: DhanAccountConfig,
  orderId: string,
): Promise<DhanOrderAck> {
  const raw = await dhanRequest(
    account,
    'DELETE',
    `/v2/forever/orders/${encodeURIComponent(orderId)}`,
  );
  return orderAckSchema.parse(raw);
}

export async function getDhanSuperOrders(account: DhanAccountConfig): Promise<DhanSuperOrder[]> {
  const raw = await dhanRequest(account, 'GET', '/v2/super/orders');
  if (!Array.isArray(raw)) return [];
  return z.array(superOrderRowSchema).parse(raw);
}

export async function placeDhanSuperOrder(
  account: DhanAccountConfig,
  payload: Record<string, unknown>,
): Promise<DhanOrderAck> {
  const raw = await dhanRequest(account, 'POST', '/v2/super/orders', payload);
  return orderAckSchema.parse(raw);
}

export async function modifyDhanSuperOrder(
  account: DhanAccountConfig,
  orderId: string,
  payload: Record<string, unknown>,
): Promise<DhanOrderAck> {
  const raw = await dhanRequest(
    account,
    'PUT',
    `/v2/super/orders/${encodeURIComponent(orderId)}`,
    payload,
  );
  return orderAckSchema.parse(raw);
}

export async function cancelDhanSuperOrderLeg(
  account: DhanAccountConfig,
  orderId: string,
  legName: 'ENTRY_LEG' | 'TARGET_LEG' | 'STOP_LOSS_LEG',
): Promise<DhanOrderAck> {
  const raw = await dhanRequest(
    account,
    'DELETE',
    `/v2/super/orders/${encodeURIComponent(orderId)}/${encodeURIComponent(legName)}`,
  );
  return orderAckSchema.parse(raw);
}
