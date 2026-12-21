import { z } from 'zod';

export const DHAN_EXCHANGE_SEGMENTS = [
  'NSE_EQ',
  'BSE_EQ',
  'NSE_FNO',
  'BSE_FNO',
  'NSE_CURRENCY',
  'BSE_CURRENCY',
  'MCX_COMM',
] as const;

export const DHAN_TRANSACTION_TYPES = ['BUY', 'SELL'] as const;

export const DHAN_PRODUCT_TYPES = [
  'CNC',
  'INTRADAY',
  'MARGIN',
  'MTF',
  'CO',
  'BO',
] as const;

export const DHAN_FOREVER_PRODUCT_TYPES = ['CNC', 'MTF', 'MARGIN'] as const;
export const DHAN_SUPER_PRODUCT_TYPES = ['CNC', 'INTRADAY', 'MARGIN', 'MTF'] as const;

export const DHAN_ORDER_TYPES = [
  'LIMIT',
  'MARKET',
  'STOP_LOSS',
  'STOP_LOSS_MARKET',
] as const;

export const DHAN_BASIC_ORDER_TYPES = ['LIMIT', 'MARKET'] as const;
export const DHAN_VALIDITIES = ['DAY', 'IOC'] as const;
export const DHAN_AMO_TIMES = ['PRE_OPEN', 'OPEN', 'OPEN_30', 'OPEN_60'] as const;
export const DHAN_FOREVER_FLAGS = ['SINGLE', 'OCO'] as const;
export const DHAN_LEG_NAMES = ['ENTRY_LEG', 'TARGET_LEG', 'STOP_LOSS_LEG'] as const;
export const DHAN_FOREVER_LEG_NAMES = ['TARGET_LEG', 'STOP_LOSS_LEG'] as const;

export type DhanExchangeSegment = (typeof DHAN_EXCHANGE_SEGMENTS)[number];
export type DhanTransactionType = (typeof DHAN_TRANSACTION_TYPES)[number];
export type DhanProductType = (typeof DHAN_PRODUCT_TYPES)[number];
export type DhanOrderType = (typeof DHAN_ORDER_TYPES)[number];
export type DhanValidity = (typeof DHAN_VALIDITIES)[number];
export type DhanAmoTime = (typeof DHAN_AMO_TIMES)[number];
export type DhanForeverFlag = (typeof DHAN_FOREVER_FLAGS)[number];
export type DhanLegName = (typeof DHAN_LEG_NAMES)[number];

export const EXCHANGE_LABELS: Record<DhanExchangeSegment, string> = {
  NSE_EQ: 'NSE Equity',
  BSE_EQ: 'BSE Equity',
  NSE_FNO: 'NSE F&O',
  BSE_FNO: 'BSE F&O',
  NSE_CURRENCY: 'NSE Currency',
  BSE_CURRENCY: 'BSE Currency',
  MCX_COMM: 'MCX Commodity',
};

export const PRODUCT_LABELS: Record<DhanProductType, string> = {
  CNC: 'Delivery (CNC)',
  INTRADAY: 'Intraday (MIS)',
  MARGIN: 'Carry Forward (NRML)',
  MTF: 'MTF',
  CO: 'Cover Order (CO)',
  BO: 'Bracket Order (BO)',
};

export const ORDER_TYPE_LABELS: Record<DhanOrderType, string> = {
  LIMIT: 'Limit',
  MARKET: 'Market',
  STOP_LOSS: 'Stop-Loss Limit (SL)',
  STOP_LOSS_MARKET: 'Stop-Loss Market (SL-M)',
};

export const AMO_TIME_LABELS: Record<DhanAmoTime, string> = {
  PRE_OPEN: 'Pre-open (9:00 AM)',
  OPEN: 'Market open (9:15 AM)',
  OPEN_30: '30 min after open',
  OPEN_60: '60 min after open',
};

export const LEG_LABELS: Record<DhanLegName, string> = {
  ENTRY_LEG: 'Entry leg',
  TARGET_LEG: 'Target leg',
  STOP_LOSS_LEG: 'Stop-loss leg',
};

/**
 * Sanitize correlationId for DhanHQ v2: max 30 chars, only [a-zA-Z0-9 _-].
 */
export function sanitizeCorrelationId(raw?: string | null): string {
  const cleaned = (raw ?? '')
    .replace(/[^a-zA-Z0-9 _-]/g, '')
    .trim()
    .slice(0, 30);
  if (cleaned) return cleaned;
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `hsb_${ts}_${rand}`.slice(0, 30);
}

const positiveNumber = (msg: string) =>
  z.coerce.number({ error: msg }).finite(msg).positive(msg);

const nonNegativeNumber = (msg: string) =>
  z.coerce.number({ error: msg }).finite(msg).min(0, msg);

const optionalPositive = (msg: string) =>
  z.preprocess(
    (v) => (v === '' || v == null ? undefined : v),
    positiveNumber(msg).optional(),
  );

const optionalNonNegative = (msg: string) =>
  z.preprocess(
    (v) => (v === '' || v == null ? 0 : v),
    nonNegativeNumber(msg),
  );

const positiveInt = (msg: string) =>
  z.coerce.number({ error: msg }).int(msg).positive(msg);

const optionalNonNegInt = (msg: string) =>
  z.preprocess(
    (v) => (v === '' || v == null ? 0 : v),
    z.coerce.number({ error: msg }).int(msg).min(0, msg),
  );

const securityIdSchema = z
  .string()
  .trim()
  .regex(/^\d+$/, 'Enter a numeric Dhan security ID (or pick from search).');

const optionalCorrelationId = z
  .string()
  .trim()
  .max(30, 'Keep correlation ID within 30 characters.')
  .regex(/^[a-zA-Z0-9 _-]*$/, 'Use only letters, numbers, spaces, hyphens, or underscores.')
  .optional()
  .or(z.literal(''));

export const placeRegularOrderSchema = z
  .object({
    accountKey: z.string().trim().min(1, 'Select a Dhan account.'),
    kind: z.enum(['regular', 'slice']).default('regular'),
    symbol: z.string().trim().min(1, 'Enter or pick a symbol.').max(60),
    securityId: securityIdSchema,
    exchangeSegment: z.enum(DHAN_EXCHANGE_SEGMENTS),
    transactionType: z.enum(DHAN_TRANSACTION_TYPES),
    productType: z.enum(DHAN_PRODUCT_TYPES),
    orderType: z.enum(DHAN_ORDER_TYPES),
    validity: z.enum(DHAN_VALIDITIES).default('DAY'),
    quantity: positiveInt('Enter a whole-number quantity greater than zero.'),
    disclosedQuantity: optionalNonNegInt('Disclosed quantity must be zero or a whole number.'),
    price: optionalNonNegative('Price cannot be negative.'),
    triggerPrice: optionalNonNegative('Trigger price cannot be negative.'),
    afterMarketOrder: z.boolean().default(false),
    amoTime: z.enum(DHAN_AMO_TIMES).optional().or(z.literal('')),
    boProfitValue: optionalPositive('BO target jump must be greater than zero.'),
    boStopLossValue: optionalPositive('BO stop-loss jump must be greater than zero.'),
    drvExpiryDate: z.string().trim().optional(),
    drvOptionType: z.enum(['CALL', 'PUT']).optional().or(z.literal('')),
    drvStrikePrice: optionalPositive('Strike price must be greater than zero.'),
    correlationId: optionalCorrelationId,
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });

    if ((v.orderType === 'LIMIT' || v.orderType === 'STOP_LOSS') && v.price <= 0) {
      issue('price', 'Enter a limit price greater than zero.');
    }
    if (
      (v.orderType === 'STOP_LOSS' || v.orderType === 'STOP_LOSS_MARKET') &&
      v.triggerPrice <= 0
    ) {
      issue('triggerPrice', 'Enter a trigger price greater than zero.');
    }
    if (v.disclosedQuantity > 0 && v.disclosedQuantity >= v.quantity) {
      issue('disclosedQuantity', 'Disclosed quantity must be less than total quantity.');
    }
    if (v.afterMarketOrder && !v.amoTime) {
      issue('amoTime', 'Choose an AMO execution window.');
    }
    if (v.productType === 'BO') {
      if (!v.boProfitValue) issue('boProfitValue', 'Enter a BO target profit value.');
      if (!v.boStopLossValue) issue('boStopLossValue', 'Enter a BO stop-loss value.');
    }
    if (v.productType === 'CO' && v.triggerPrice <= 0) {
      issue('triggerPrice', 'Enter a trigger price for Cover Orders.');
    }
    if (v.kind === 'slice' && v.afterMarketOrder) {
      issue('afterMarketOrder', 'Sliced orders cannot be combined with AMO.');
    }
  });

export const placeForeverOrderSchema = z
  .object({
    accountKey: z.string().trim().min(1, 'Select a Dhan account.'),
    symbol: z.string().trim().min(1, 'Enter or pick a symbol.').max(60),
    securityId: securityIdSchema,
    exchangeSegment: z.enum(DHAN_EXCHANGE_SEGMENTS),
    orderFlag: z.enum(DHAN_FOREVER_FLAGS),
    transactionType: z.enum(DHAN_TRANSACTION_TYPES),
    productType: z.enum(DHAN_FOREVER_PRODUCT_TYPES),
    orderType: z.enum(DHAN_BASIC_ORDER_TYPES),
    validity: z.enum(DHAN_VALIDITIES).default('DAY'),
    quantity: positiveInt('Enter a whole-number quantity greater than zero.'),
    price: optionalNonNegative('Price cannot be negative.'),
    triggerPrice: positiveNumber('Enter a trigger price greater than zero.'),
    disclosedQuantity: optionalNonNegInt('Disclosed quantity must be zero or a whole number.'),
    price1: optionalNonNegative('Second-leg price cannot be negative.'),
    triggerPrice1: optionalPositive('Second-leg trigger price must be greater than zero.'),
    quantity1: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      positiveInt('Second-leg quantity must be a whole number greater than zero.').optional(),
    ),
    correlationId: optionalCorrelationId,
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });

    if (v.orderType === 'LIMIT' && v.price <= 0) {
      issue('price', 'Enter a limit price greater than zero.');
    }
    if (v.disclosedQuantity > 0 && v.disclosedQuantity >= v.quantity) {
      issue('disclosedQuantity', 'Disclosed quantity must be less than total quantity.');
    }
    if (v.orderFlag === 'OCO') {
      if (!v.triggerPrice1) issue('triggerPrice1', 'Enter a trigger price for the second OCO leg.');
      if (!v.quantity1) issue('quantity1', 'Enter a quantity for the second OCO leg.');
      if (v.orderType === 'LIMIT' && v.price1 <= 0) {
        issue('price1', 'Enter a limit price for the second OCO leg.');
      }
    }
  });

export const placeSuperOrderSchema = z
  .object({
    accountKey: z.string().trim().min(1, 'Select a Dhan account.'),
    symbol: z.string().trim().min(1, 'Enter or pick a symbol.').max(60),
    securityId: securityIdSchema,
    exchangeSegment: z.enum(DHAN_EXCHANGE_SEGMENTS),
    transactionType: z.enum(DHAN_TRANSACTION_TYPES),
    productType: z.enum(DHAN_SUPER_PRODUCT_TYPES),
    orderType: z.enum(DHAN_BASIC_ORDER_TYPES),
    quantity: positiveInt('Enter a whole-number quantity greater than zero.'),
    price: optionalNonNegative('Entry price cannot be negative.'),
    targetPrice: positiveNumber('Enter a target price greater than zero.'),
    stopLossPrice: positiveNumber('Enter a stop-loss price greater than zero.'),
    trailingJump: optionalNonNegative('Trailing jump cannot be negative.'),
    correlationId: optionalCorrelationId,
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: 'custom', path: [path], message });

    if (v.orderType === 'LIMIT' && v.price <= 0) {
      issue('price', 'Enter an entry limit price greater than zero.');
    }
  });

export const modifyRegularOrderSchema = z
  .object({
    accountKey: z.string().trim().min(1),
    kind: z.literal('regular'),
    orderId: z.string().trim().min(1, 'Order ID is required.'),
    symbol: z.string().trim().optional(),
    orderType: z.enum(DHAN_ORDER_TYPES),
    legName: z.enum(DHAN_LEG_NAMES).optional(),
    quantity: positiveInt('Enter a whole-number quantity greater than zero.'),
    price: optionalNonNegative('Price cannot be negative.'),
    disclosedQuantity: optionalNonNegInt('Disclosed quantity must be zero or a whole number.'),
    triggerPrice: optionalNonNegative('Trigger price cannot be negative.'),
    validity: z.enum(DHAN_VALIDITIES).default('DAY'),
  })
  .superRefine((v, ctx) => {
    if ((v.orderType === 'LIMIT' || v.orderType === 'STOP_LOSS') && v.price <= 0) {
      ctx.addIssue({ code: 'custom', path: ['price'], message: 'Enter a limit price greater than zero.' });
    }
    if ((v.orderType === 'STOP_LOSS' || v.orderType === 'STOP_LOSS_MARKET') && v.triggerPrice <= 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['triggerPrice'],
        message: 'Enter a trigger price greater than zero.',
      });
    }
  });

export const modifyForeverOrderSchema = z
  .object({
    accountKey: z.string().trim().min(1),
    kind: z.literal('forever'),
    orderId: z.string().trim().min(1, 'Order ID is required.'),
    symbol: z.string().trim().optional(),
    orderFlag: z.enum(DHAN_FOREVER_FLAGS),
    orderType: z.enum(DHAN_BASIC_ORDER_TYPES),
    legName: z.enum(DHAN_FOREVER_LEG_NAMES).default('TARGET_LEG'),
    quantity: positiveInt('Enter a whole-number quantity greater than zero.'),
    price: optionalNonNegative('Price cannot be negative.'),
    disclosedQuantity: optionalNonNegInt('Disclosed quantity must be zero or a whole number.'),
    triggerPrice: positiveNumber('Enter a trigger price greater than zero.'),
    validity: z.enum(DHAN_VALIDITIES).default('DAY'),
  })
  .superRefine((v, ctx) => {
    if (v.orderType === 'LIMIT' && v.price <= 0) {
      ctx.addIssue({ code: 'custom', path: ['price'], message: 'Enter a limit price greater than zero.' });
    }
  });

export const modifySuperOrderSchema = z
  .object({
    accountKey: z.string().trim().min(1),
    kind: z.literal('super'),
    orderId: z.string().trim().min(1, 'Order ID is required.'),
    symbol: z.string().trim().optional(),
    legName: z.enum(DHAN_LEG_NAMES),
    orderType: z.enum(DHAN_BASIC_ORDER_TYPES).optional(),
    quantity: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      positiveInt('Quantity must be a whole number greater than zero.').optional(),
    ),
    price: optionalPositive('Price must be greater than zero.'),
    targetPrice: optionalPositive('Target price must be greater than zero.'),
    stopLossPrice: optionalPositive('Stop-loss price must be greater than zero.'),
    trailingJump: z.preprocess(
      (v) => (v === '' || v == null ? undefined : v),
      nonNegativeNumber('Trailing jump cannot be negative.').optional(),
    ),
  })
  .superRefine((v, ctx) => {
    if (v.legName === 'TARGET_LEG' && v.targetPrice === undefined) {
      ctx.addIssue({ code: 'custom', path: ['targetPrice'], message: 'Enter the new target price.' });
    }
    if (v.legName === 'STOP_LOSS_LEG' && v.stopLossPrice === undefined && v.trailingJump === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['stopLossPrice'],
        message: 'Enter a new stop-loss price or trailing jump.',
      });
    }
  });

export const cancelOrderSchema = z.object({
  accountKey: z.string().trim().min(1),
  kind: z.enum(['regular', 'forever', 'super']),
  orderId: z.string().trim().min(1, 'Order ID is required.'),
  legName: z.enum(DHAN_LEG_NAMES).optional(),
  symbol: z.string().trim().optional(),
});

export type PlaceRegularOrderInput = z.infer<typeof placeRegularOrderSchema>;
export type PlaceForeverOrderInput = z.infer<typeof placeForeverOrderSchema>;
export type PlaceSuperOrderInput = z.infer<typeof placeSuperOrderSchema>;
export type ModifyRegularOrderInput = z.infer<typeof modifyRegularOrderSchema>;
export type ModifyForeverOrderInput = z.infer<typeof modifyForeverOrderSchema>;
export type ModifySuperOrderInput = z.infer<typeof modifySuperOrderSchema>;
export type CancelOrderInput = z.infer<typeof cancelOrderSchema>;

export function buildRegularOrderPayload(clientId: string, input: PlaceRegularOrderInput) {
  const correlationId = sanitizeCorrelationId(input.correlationId);
  const price = input.orderType === 'MARKET' || input.orderType === 'STOP_LOSS_MARKET' ? 0 : input.price;
  const triggerPrice =
    input.orderType === 'STOP_LOSS' ||
    input.orderType === 'STOP_LOSS_MARKET' ||
    input.productType === 'CO'
      ? input.triggerPrice
      : 0;

  return {
    dhanClientId: clientId,
    correlationId,
    transactionType: input.transactionType,
    exchangeSegment: input.exchangeSegment,
    productType: input.productType,
    orderType: input.orderType,
    validity: input.validity,
    securityId: input.securityId,
    quantity: input.quantity,
    disclosedQuantity: input.disclosedQuantity,
    price,
    triggerPrice,
    afterMarketOrder: input.afterMarketOrder,
    ...(input.afterMarketOrder && input.amoTime ? { amoTime: input.amoTime } : {}),
    ...(input.productType === 'BO' && input.boProfitValue !== undefined
      ? { boProfitValue: input.boProfitValue }
      : {}),
    ...(input.productType === 'BO' && input.boStopLossValue !== undefined
      ? { boStopLossValue: input.boStopLossValue }
      : {}),
    ...(input.drvExpiryDate ? { drvExpiryDate: input.drvExpiryDate } : {}),
    ...(input.drvOptionType ? { drvOptionType: input.drvOptionType } : {}),
    ...(input.drvStrikePrice !== undefined ? { drvStrikePrice: input.drvStrikePrice } : {}),
  };
}

export function buildForeverOrderPayload(clientId: string, input: PlaceForeverOrderInput) {
  const correlationId = sanitizeCorrelationId(input.correlationId);
  const price = input.orderType === 'MARKET' ? 0 : input.price;

  const base = {
    dhanClientId: clientId,
    correlationId,
    orderFlag: input.orderFlag,
    transactionType: input.transactionType,
    exchangeSegment: input.exchangeSegment,
    productType: input.productType,
    orderType: input.orderType,
    validity: input.validity,
    securityId: input.securityId,
    quantity: input.quantity,
    price,
    disclosedQuantity: input.disclosedQuantity,
    triggerPrice: input.triggerPrice,
  };

  // Never include price1/triggerPrice1/quantity1 on SINGLE — Dhan throws DH-905/DH-906.
  if (input.orderFlag === 'OCO') {
    const price1 = input.orderType === 'MARKET' ? 0 : input.price1;
    return {
      ...base,
      price1,
      triggerPrice1: input.triggerPrice1,
      quantity1: input.quantity1 ?? input.quantity,
    };
  }
  return base;
}

export function buildSuperOrderPayload(clientId: string, input: PlaceSuperOrderInput) {
  const correlationId = sanitizeCorrelationId(input.correlationId);
  const price = input.orderType === 'MARKET' ? 0 : input.price;
  return {
    dhanClientId: clientId,
    correlationId,
    transactionType: input.transactionType,
    exchangeSegment: input.exchangeSegment,
    productType: input.productType,
    orderType: input.orderType,
    securityId: input.securityId,
    quantity: input.quantity,
    price,
    targetPrice: input.targetPrice,
    stopLossPrice: input.stopLossPrice,
    trailingJump: input.trailingJump,
  };
}

export function buildModifyRegularPayload(clientId: string, input: ModifyRegularOrderInput) {
  const price = input.orderType === 'MARKET' || input.orderType === 'STOP_LOSS_MARKET' ? 0 : input.price;
  const triggerPrice =
    input.orderType === 'STOP_LOSS' || input.orderType === 'STOP_LOSS_MARKET'
      ? input.triggerPrice
      : 0;
  return {
    dhanClientId: clientId,
    orderId: input.orderId,
    orderType: input.orderType,
    ...(input.legName ? { legName: input.legName } : {}),
    quantity: input.quantity,
    price,
    disclosedQuantity: input.disclosedQuantity,
    triggerPrice,
    validity: input.validity,
  };
}

export function buildModifyForeverPayload(clientId: string, input: ModifyForeverOrderInput) {
  const price = input.orderType === 'MARKET' ? 0 : input.price;
  return {
    dhanClientId: clientId,
    orderId: input.orderId,
    orderFlag: input.orderFlag,
    orderType: input.orderType,
    legName: input.legName,
    quantity: input.quantity,
    price,
    disclosedQuantity: input.disclosedQuantity,
    triggerPrice: input.triggerPrice,
    validity: input.validity,
  };
}

export function buildModifySuperPayload(clientId: string, input: ModifySuperOrderInput) {
  if (input.legName === 'TARGET_LEG') {
    return {
      dhanClientId: clientId,
      orderId: input.orderId,
      legName: 'TARGET_LEG' as const,
      targetPrice: input.targetPrice,
    };
  }
  if (input.legName === 'STOP_LOSS_LEG') {
    return {
      dhanClientId: clientId,
      orderId: input.orderId,
      legName: 'STOP_LOSS_LEG' as const,
      ...(input.stopLossPrice !== undefined ? { stopLossPrice: input.stopLossPrice } : {}),
      ...(input.trailingJump !== undefined ? { trailingJump: input.trailingJump } : {}),
    };
  }
  return {
    dhanClientId: clientId,
    orderId: input.orderId,
    legName: 'ENTRY_LEG' as const,
    ...(input.orderType ? { orderType: input.orderType } : {}),
    ...(input.quantity !== undefined ? { quantity: input.quantity } : {}),
    ...(input.price !== undefined ? { price: input.price } : {}),
    ...(input.targetPrice !== undefined ? { targetPrice: input.targetPrice } : {}),
    ...(input.stopLossPrice !== undefined ? { stopLossPrice: input.stopLossPrice } : {}),
    ...(input.trailingJump !== undefined ? { trailingJump: input.trailingJump } : {}),
  };
}
