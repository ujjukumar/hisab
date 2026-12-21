import { describe, expect, it } from 'vitest';
import {
  buildForeverOrderPayload,
  buildModifyForeverPayload,
  buildModifyRegularPayload,
  buildModifySuperPayload,
  buildRegularOrderPayload,
  buildSuperOrderPayload,
  modifyForeverOrderSchema,
  modifyRegularOrderSchema,
  modifySuperOrderSchema,
  placeForeverOrderSchema,
  placeRegularOrderSchema,
  placeSuperOrderSchema,
  sanitizeCorrelationId,
} from '../lib/brokers/dhan/orderSchemas';
import { parseScripMasterCsv, searchInstruments } from '../lib/brokers/dhan/instruments';

describe('dhan orderSchemas', () => {
  it('sanitizes correlationId to <= 30 allowed chars', () => {
    expect(sanitizeCorrelationId('my_order-123!@#$% abcdefghijklmnopqrstuvwxyz')).toBe(
      'my_order-123 abcdefghijklmnopq',
    );
    const auto = sanitizeCorrelationId('');
    expect(auto.length).toBeGreaterThan(0);
    expect(auto.length).toBeLessThanOrEqual(30);
  });

  it('builds regular LIMIT, MARKET, SL, AMO, and BO payloads safely', () => {
    const mkt = placeRegularOrderSchema.parse({
      accountKey: 'sample',
      symbol: 'SAMPLEETF',
      securityId: '10001',
      exchangeSegment: 'NSE_EQ',
      transactionType: 'BUY',
      productType: 'CNC',
      orderType: 'MARKET',
      quantity: 10,
      price: 250,
    });
    const mktPayload = buildRegularOrderPayload('111', mkt);
    expect(mktPayload.price).toBe(0);
    expect(mktPayload.triggerPrice).toBe(0);
    expect('amoTime' in mktPayload).toBe(false);

    const amoFail = placeRegularOrderSchema.safeParse({
      accountKey: 'sample',
      symbol: 'SAMPLEETF',
      securityId: '10001',
      exchangeSegment: 'NSE_EQ',
      transactionType: 'BUY',
      productType: 'CNC',
      orderType: 'LIMIT',
      quantity: 5,
      price: 200,
      afterMarketOrder: true,
    });
    expect(amoFail.success).toBe(false);

    const amoOk = placeRegularOrderSchema.parse({
      accountKey: 'sample',
      symbol: 'SAMPLEETF',
      securityId: '10001',
      exchangeSegment: 'NSE_EQ',
      transactionType: 'BUY',
      productType: 'CNC',
      orderType: 'LIMIT',
      quantity: 5,
      price: 200,
      afterMarketOrder: true,
      amoTime: 'OPEN',
    });
    expect(buildRegularOrderPayload('111', amoOk).amoTime).toBe('OPEN');

    const boFail = placeRegularOrderSchema.safeParse({
      accountKey: 'sample',
      symbol: 'DEMOEQ',
      securityId: '10002',
      exchangeSegment: 'NSE_EQ',
      transactionType: 'BUY',
      productType: 'BO',
      orderType: 'LIMIT',
      quantity: 10,
      price: 500,
    });
    expect(boFail.success).toBe(false);

    const slFail = placeRegularOrderSchema.safeParse({
      accountKey: 'sample',
      symbol: 'DEMOEQ',
      securityId: '10002',
      exchangeSegment: 'NSE_EQ',
      transactionType: 'SELL',
      productType: 'CNC',
      orderType: 'STOP_LOSS',
      quantity: 10,
      price: 490,
      triggerPrice: 0,
    });
    expect(slFail.success).toBe(false);
  });

  it('omits price1/triggerPrice1/quantity1 on SINGLE forever orders and includes them on OCO', () => {
    const single = placeForeverOrderSchema.parse({
      accountKey: 'demo',
      symbol: 'DEMOEQ',
      securityId: '10002',
      exchangeSegment: 'NSE_EQ',
      orderFlag: 'SINGLE',
      transactionType: 'SELL',
      productType: 'CNC',
      orderType: 'LIMIT',
      quantity: 25,
      price: 480,
      triggerPrice: 482,
    });
    const singlePayload = buildForeverOrderPayload('222', single);
    expect('price1' in singlePayload).toBe(false);
    expect('triggerPrice1' in singlePayload).toBe(false);
    expect('quantity1' in singlePayload).toBe(false);

    const ocoMissing = placeForeverOrderSchema.safeParse({
      accountKey: 'demo',
      symbol: 'TESTETF',
      securityId: '10003',
      exchangeSegment: 'NSE_EQ',
      orderFlag: 'OCO',
      transactionType: 'SELL',
      productType: 'CNC',
      orderType: 'LIMIT',
      quantity: 50,
      price: 120,
      triggerPrice: 119,
    });
    expect(ocoMissing.success).toBe(false);

    const oco = placeForeverOrderSchema.parse({
      accountKey: 'demo',
      symbol: 'TESTETF',
      securityId: '10003',
      exchangeSegment: 'NSE_EQ',
      orderFlag: 'OCO',
      transactionType: 'SELL',
      productType: 'CNC',
      orderType: 'LIMIT',
      quantity: 50,
      price: 120,
      triggerPrice: 119,
      price1: 95,
      triggerPrice1: 96,
      quantity1: 50,
    });
    const ocoPayload = buildForeverOrderPayload('222', oco);
    expect(ocoPayload).toMatchObject({
      orderFlag: 'OCO',
      price: 120,
      triggerPrice: 119,
      price1: 95,
      triggerPrice1: 96,
      quantity1: 50,
    });
  });

  it('builds super order and modify payloads per leg', () => {
    const sup = placeSuperOrderSchema.parse({
      accountKey: 'demo',
      symbol: 'ACMECORP',
      securityId: '10004',
      exchangeSegment: 'NSE_EQ',
      transactionType: 'BUY',
      productType: 'CNC',
      orderType: 'LIMIT',
      quantity: 12,
      price: 1000,
      targetPrice: 1150,
      stopLossPrice: 940,
      trailingJump: 10,
    });
    expect(buildSuperOrderPayload('222', sup)).toMatchObject({
      price: 1000,
      targetPrice: 1150,
      stopLossPrice: 940,
      trailingJump: 10,
    });

    const modReg = modifyRegularOrderSchema.parse({
      accountKey: 'sample',
      kind: 'regular',
      orderId: 'ORD1',
      orderType: 'LIMIT',
      quantity: 5,
      price: 100,
    });
    expect(buildModifyRegularPayload('111', modReg)).toMatchObject({ orderId: 'ORD1', price: 100 });

    const modFor = modifyForeverOrderSchema.parse({
      accountKey: 'demo',
      kind: 'forever',
      orderId: 'FOR1',
      orderFlag: 'OCO',
      orderType: 'LIMIT',
      legName: 'STOP_LOSS_LEG',
      quantity: 25,
      price: 470,
      triggerPrice: 472,
    });
    expect(buildModifyForeverPayload('222', modFor)).toMatchObject({
      legName: 'STOP_LOSS_LEG',
      triggerPrice: 472,
    });

    const modSupSl = modifySuperOrderSchema.parse({
      accountKey: 'demo',
      kind: 'super',
      orderId: 'SUP1',
      legName: 'STOP_LOSS_LEG',
      stopLossPrice: 960,
      trailingJump: 0,
    });
    expect(buildModifySuperPayload('222', modSupSl)).toEqual({
      dhanClientId: '222',
      orderId: 'SUP1',
      legName: 'STOP_LOSS_LEG',
      stopLossPrice: 960,
      trailingJump: 0,
    });
  });
});

describe('dhan instruments CSV parser and search', () => {
  const sampleCsv = [
    'SEM_EXM_EXCH_ID,SEM_SEGMENT,SEM_SMST_SECURITY_ID,SEM_INSTRUMENT_NAME,SEM_TRADING_SYMBOL,SEM_CUSTOM_SYMBOL,SEM_LOT_UNITS,SEM_TICK_SIZE',
    'NSE,E,10002,EQUITY,DEMOEQ,Demo Equity Ltd,1.0,0.05',
    'BSE,E,500002,EQUITY,DEMOEQ,Demo Equity Ltd,1.0,0.05',
    'NSE,E,10001,EQUITY,SAMPLEETF,Sample Nifty Index ETF,1.0,0.01',
    'NSE,D,55555,OPTIDX,INDEX-Dec2026-25000-CE,INDEX Dec 25000 CE,25.0,0.05',
  ].join('\n');

  it('parses segments and ranks exact matches first', () => {
    const items = parseScripMasterCsv(sampleCsv);
    expect(items).toHaveLength(4);
    expect(items[0]).toMatchObject({
      exchangeSegment: 'NSE_EQ',
      securityId: '10002',
      tradingSymbol: 'DEMOEQ',
      lotSize: 1,
    });
    expect(items[3]).toMatchObject({
      exchangeSegment: 'NSE_FNO',
      lotSize: 25,
    });

    const nseOnly = searchInstruments(items, 'DEMOEQ', 'NSE_EQ');
    expect(nseOnly).toHaveLength(1);
    expect(nseOnly[0]?.securityId).toBe('10002');

    const byId = searchInstruments(items, '10001');
    expect(byId[0]?.tradingSymbol).toBe('SAMPLEETF');
  });
});
