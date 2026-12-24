import { describe, expect, it } from 'vitest';
import type { Broker } from '../server/broker';
import { Market } from '../server/market';
import { renamed, shownName, shownTicker, typedTicker } from '../shared/names';

describe('names of US indices', () => {
  it('shows those that the user chose, also in formulas and texts', () => {
    expect(['DJ30', 'SPX500', 'NSDQ100', 'RTY', 'GOLD'].map(shownTicker)).toEqual(['DJI', 'SPX', 'NDQ', 'RUT', 'GOLD']);
    expect(shownTicker('SPX500*US10Y.CNBC/M2SL.FRED')).toBe('SPX*US10Y.CNBC/M2SL.FRED');
    expect(shownTicker('RTY/SPX500')).toBe('RUT/SPX');
    expect(shownTicker('A SPX500 order for $50 is unconfirmed. Check DJ30.')).toBe('A SPX order for $50 is unconfirmed. Check DJI.');
    expect(shownTicker(null)).toBe('');
  });
  it('does not confuse the index with the coin, or with longer tickers', () => {
    expect(shownTicker('SPX')).toBe('SPX6900');
    expect([shownTicker('SPX'), shownTicker('SPX500')].map(typedTicker)).toEqual(['SPX', 'SPX500']);
    for (const s of ['SPXUP.YF', 'NDQ.ASX', 'SP:SPX', 'SPXL', 'SPXTR.YF']) expect([shownTicker(s), typedTicker(s)]).toEqual([s, s]);
  });
  it('changes only the indices in names of instruments', () => {
    const names = ['SPX500 Index (Non Expiry)', 'SPX Technologies Inc', 'SPX6900', 'Gold / DJ30 Index'];
    expect(names.map(shownName)).toEqual(['SPX Index (Non Expiry)', 'SPX Technologies Inc', 'SPX6900', 'Gold / DJI Index']);
  });
  it('understands both names when they are typed', () => {
    expect(['dji', 'SPX', 'ndq/spx', 'RUT', 'SPX500', 'rty'].map(typedTicker)).toEqual(['DJ30', 'SPX500', 'NSDQ100/SPX500', 'RTY', 'SPX500', 'rty']);
    expect([renamed('nd'), renamed('SPX'), renamed('n'), renamed('GOLD')]).toEqual([['NSDQ100'], ['SPX500', 'SPX'], [], []]);
  });
  it('finds them first, although eToro does not', async () => {
    const all = [{ id: 27, symbol: 'SPX500', name: 'SPX500 Index' }, { id: 28, symbol: 'NSDQ100', name: 'NASDAQ100 Index' }, { id: 5, symbol: 'SPX', name: 'SPX6900' }];
    const asx = { id: 9, symbol: 'NDQ.ASX', name: 'Betashares', type: 'ETF' };
    const broker = { search: async (q: string) => (q === 'ndq' ? [asx] : [{ ...all[2], type: 'Crypto' }]), findInstrument: async (s: string) => all.find((i) => i.symbol === s) ?? null } as unknown as Broker;
    const market = new Market(broker, () => []);
    expect(await market.search('ndq')).toEqual([{ ...all[1], type: 'Indices' }, asx]);
    expect((await market.search('SPX')).map((r) => [r.symbol, r.type])).toEqual([['SPX500', 'Indices'], ['SPX', 'Crypto']]);
  });
});

describe('shorter names of commodities and market caps', () => {
  const pairs = [['NATGAS', 'NG'], ['NATGAS.YF', 'NG.YF'], ['EuroNatGas.FUT', 'TTF.FUT'], ['POWER.FUT', 'PWR.FUT'], ['COCOA.FUT', 'CC.FUT'], ['Carbon.FUT', 'CO2.FUT'], ['TOTAL3.CAP', 'TOT3.CAP'], ['TOTALES.CAP', 'TOT.CAP'], ['NatGas.FEB27', 'NG.FEB27']];

  it('are shown and typed, with their endings', () => {
    for (const [etoro, shown] of pairs) expect([shownTicker(etoro), typedTicker(shown)]).toEqual([shown, etoro]);
    expect(shownTicker('EURONATGAS.FUT/NATGAS')).toBe('TTF.FUT/NG');
    expect(typedTicker('TTF.FUT/ng')).toBe('EuroNatGas.FUT/NATGAS');
  });

  it('leave other tickers and names alone', () => {
    for (const s of ['NG.US', 'NG.L', 'UNG', 'PWR', 'CC', 'CC.US', 'POWER', 'CRYPTOCAP:TOTAL3']) expect([shownTicker(s), typedTicker(s)]).toEqual([s, s]);
    for (const n of ['Carbon Emissions (Expiring Future)', 'Natural Gas (Non Expiry)', 'Cocoa (Expiring Future)']) expect(shownName(n)).toBe(n);
  });

  it('are found when the beginning of the shown one is typed', () => {
    expect(renamed('ttf')).toEqual(['EuroNatGas.FUT']);
    expect(renamed('pwr')).toEqual(['POWER.FUT']);
    expect(renamed('ng')).toEqual(['NATGAS']);
  });
});
