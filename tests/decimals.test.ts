import { describe, expect, it } from 'vitest';
import { maxDecimals, shownDecimals } from '../shared/decimals';
import type { Instrument } from '../shared/types';

const known: Instrument[] = ([
  [1, 'EURUSD', 'always'], [73, 'USDPLN', 'always'], [18, 'GOLD', 'always'], [319, 'EuroNatGas.FUT', 'always'], [100000, 'BTC', 'always'], [100001, 'ETH', 'always'],
  [100450, 'SPX', 'always'], [27, 'SPX500', 'always'], [1001, 'AAPL', 'us'], [206022, 'NatGas.JAN27', 'always'], [211006, 'EURUSD.MAR27', 'always'],
] as const).map(([id, symbol, market]) => ({ id, symbol, name: symbol, market }));

describe('decimals on the chart', () => {
  it('allows 4 only for forex and crypto', () => {
    for (const s of ['EURUSD', 'USDPLN', 'EURUSD.MAR27', 'BTC', 'SPX', 'SONIC.GATE', 'BTC3X', 'GBPJPY']) expect(maxDecimals(s, known), s).toBe(4);
    for (const s of ['GOLD', 'EuroNatGas.FUT', 'NatGas.JAN27', 'SPX500', 'AAPL', 'DNP.WA', 'US10Y.CNBC', 'VIX.YF', 'UNKNOWN', 'TOTAL.CAP', 'BTC.D.CAP']) expect(maxDecimals(s, known), s).toBe(2);
  });

  it('counts formulas of only these as forex or crypto', () => {
    for (const s of ['ETH/BTC', '1/USDPLN', 'RUNE/BTC', 'USDJPY/USDPLN']) expect(maxDecimals(s, known), s).toBe(4);
    for (const s of ['BTC/GOLD', 'AAPL/SPY', 'WIG20.WA/USDPLN', 'EURONATGAS.FUT/BTC', 'TOTAL3.CAP/BTC.CAP', 'BTC.CAP/ETH']) expect(maxDecimals(s, known), s).toBe(2);
  });

  it('allows 4 below 10, never more than there are, and keeps tiny prices readable', () => {
    expect(shownDecimals(6, 2, [35.75, 37.090000152587891])).toBe(2);
    expect(shownDecimals(5, 4, [1.16543])).toBe(4);
    expect(shownDecimals(2, 4, [44580.97])).toBe(2);
    expect(shownDecimals(3, 2, [0.26])).toBe(3);
    expect(shownDecimals(6, 2, [4.856])).toBe(4);
    expect(shownDecimals(6, 2, [10])).toBe(2);
    expect(shownDecimals(6, 2, [12, -9.99])).toBe(4);
    expect(shownDecimals(6, 2, [9.99, 12])).toBe(2);
    expect(shownDecimals(2, 2, [1.85])).toBe(2);
    expect(shownDecimals(6, 2, [0.0307])).toBe(4);
    expect(shownDecimals(8, 4, [0.0000123])).toBe(7);
    expect(shownDecimals(2, 2, [0])).toBe(2);
  });
});
