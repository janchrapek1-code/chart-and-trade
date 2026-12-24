import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../server/app';
import { Corporate } from '../server/corporate';
import { Market } from '../server/market';
import { Store } from '../server/store';
import { preferAroundTheClock, preferSession, Variants } from '../server/variants';
import { asAssets, assetOf, sessionLabel, variantNames } from '../shared/assets';
import { maxDecimals } from '../shared/decimals';
import { parseFormula } from '../shared/formula';
import { extendedAt, extendedParts, sessionEnd, todaysBar } from '../shared/sessions';
import type { Candle, Instrument } from '../shared/types';

const at = (iso: string) => Date.parse(iso.includes('T') ? iso : `${iso}T00:00:00Z`) / 1000;
const bar = (iso: string, close: number): Candle => ({ time: at(iso), open: close, high: close, low: close, close });
const day = (iso: string) => at(iso) / 86400;

describe('assets', () => {
  it('counts listings as one asset, without merging shares with coins', () => {
    expect(['MSTR.RTH', 'AMC.EXT', 'TSLA.24-7', 'NatGas.24-7', 'BRK.B.RTH', 'BF-B.RTH', 'T.RTH', 'CVX.RTH', 'JD.RTH', 'COHR.RTH', 'SP.24-7', 'GOLD.24-7'].map(assetOf))
      .toEqual(['MSTR', 'AMC', 'TSLA', 'NATGAS', 'BRK.B', 'BF-B', 'T.US', 'CVX.US', 'JD.US', 'COHR', 'SPX500', 'GOLD']);
    for (const s of ['MSTR', 'T', 'T.US', 'BP.L', 'POWER.FUT', 'SKHYX.24-7', 'AAPL/MSFT', 'WIG-BANKI.WA', 'SPXUP.YF']) expect([assetOf(s), sessionLabel(s)]).toEqual([s, null]);
    expect(['MSTR.RTH', 'AMC.EXT', 'Silver.24-7'].map(sessionLabel)).toEqual(['RTH', 'EXT', '24/7']);
  });
  it('finds every variant again from its asset', () => {
    for (const v of ['MSTR.RTH', 'T.RTH', 'SP.24-7', 'GOLD.24-7', 'BF-B.RTH']) expect(variantNames(assetOf(v))).toContain(v);
    expect(variantNames('T')).toEqual([]); // the coin
    expect(variantNames('SP')).not.toContain('SP.24-7'); // SP Plus
  });
  it('reads a hyphen in 24-7 as part of the name, and variants in formulas as assets', () => {
    expect(parseFormula('TSLA.24-7')).toBeNull();
    expect(parseFormula('TSLA.24-7/BTC')?.symbols).toEqual(['TSLA.24-7', 'BTC']);
    expect(parseFormula('X.24-70')?.symbols).toEqual(['X.24']);
    expect(asAssets('TSLA.24-7/T.RTH+BF-B.RTH')).toBe('TSLA/T.US+BF-B');
    expect(asAssets('AAPL-MSTR.RTH')).toBe('AAPL-MSTR');
    expect(asAssets('tsla.24-7')).toBe('TSLA');
    expect(maxDecimals('EURUSD.24-7', [])).toBe(4);
  });
});

describe('regular hours', () => {
  it('knows holidays and half days', () => {
    const closed = ['2025-01-09', '2025-11-27', '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25', '2027-12-24', '2026-12-12'];
    for (const d of closed) expect(sessionEnd(day(d)), d).toBeNull();
    for (const d of ['2025-07-03', '2025-12-24', '2026-11-27', '2026-12-24']) expect(sessionEnd(day(d)), d).toBe(780);
    for (const d of ['2021-12-31', '2026-07-02', '2026-12-15', '2026-12-31']) expect(sessionEnd(day(d)), d).toBe(960);
  });
  it('knows the hours in winter and summer', () => {
    expect(['2026-12-15T08:59', '2026-12-15T09:00', '2026-12-15T14:29', '2026-12-15T14:30', '2026-12-15T20:59', '2026-12-15T21:00', '2026-12-16T01:00', '2026-07-15T13:30', '2026-11-27T18:00', '2026-11-27T22:00', '2026-12-13T15:00']
      .map((t) => extendedAt(at(`${t}:00Z`)))).toEqual(['night', 'pre', 'pre', null, null, 'post', 'night', null, 'post', 'night', 'night']);
  });
  it('shades only the part of a bar that is outside', () => {
    const times = ['13', '14', '15', '20', '21'].map((h) => at(`2026-12-15T${h}:00:00Z`));
    expect(extendedParts(times, 3600)).toEqual([{ kind: 'pre', from: -0.5, to: 1 }, { kind: 'post', from: 3.5, to: 4.5 }]);
  });
});

describe('bars of an asset', () => {
  const now = Date.parse('2026-12-15T13:00:00Z'); // before the open
  it('takes days from the regular hours, with the 24/5 ones before them and where one is missing', () => {
    const all = [bar('2026-11-23', 10), bar('2026-11-24', 11), bar('2026-11-25', 12), bar('2026-11-26', 13), bar('2026-11-27', 14), bar('2026-12-15', 15)];
    const rth = [bar('2026-11-24', 11.5), bar('2026-11-26', 12.5), bar('2026-11-27', 14.5)];
    expect(preferSession(all, rth, 'OneDay', true, now).map((c) => c.close)).toEqual([10, 11.5, 12, 14.5]);
    // Today's begins with its session
    expect(preferSession(all, rth, 'OneDay', true, Date.parse('2026-12-15T14:31:00Z')).at(-1)!.close).toBe(15);
  });
  it("shows the extended hours only of today's bar", () => {
    const hour = (iso: string, close: number) => ({ ...bar(iso, close), high: close + 1, low: close - 1 });
    // Yesterday's after hours and today's night stay out; the pre-market from 4:00 in New York counts
    const hours = [hour('2026-12-14T22:00:00Z', 1), hour('2026-12-15T07:00:00Z', 2), hour('2026-12-15T09:00:00Z', 3), hour('2026-12-15T12:00:00Z', 4)];
    const today = todaysBar(hours, now)!;
    expect(today).toMatchObject({ time: at('2026-12-15'), open: 3, high: 5, low: 2, close: 4 });
    const all = [bar('2026-11-24', 13), bar('2026-11-27', 14), bar('2026-12-15', 15)];
    const rth = [bar('2026-11-24', 12.5), bar('2026-11-27', 14.5)];
    expect(preferSession(all, rth, 'OneDay', true, now, today).map((c) => c.close)).toEqual([12.5, 14.5, 4]);
    // The running week keeps its regular days and gains today's
    const weeks = [bar('2026-11-30', 20), bar('2026-12-07', 21), bar('2026-12-14', 22)];
    const regular = [bar('2026-11-30', 20.5), bar('2026-12-07', 21.5), { ...bar('2026-12-14', 22.5), high: 30, low: 3.5 }];
    expect(preferSession(weeks, regular, 'OneWeek', false, now, today).at(-1)).toMatchObject({ time: at('2026-12-14'), open: 22.5, high: 30, low: 2, close: 4 });
    // Nothing of a weekend's hours for shares
    expect(todaysBar(hours, Date.parse('2026-12-19T15:00:00Z'))).toBeNull();
  });
  it("leaves out a bar that isn't adjusted for a split", () => {
    expect(preferSession([bar('2026-12-11', 10.9), bar('2026-12-14', 11)], [bar('2026-12-11', 109), bar('2026-12-14', 11.1)], 'OneDay', true, now).map((c) => c.close)).toEqual([10.9, 11.1]);
  });
  it('adds a day that only the regular hours have', () => {
    expect(preferSession([bar('2026-12-10', 10), bar('2026-12-14', 12)], [bar('2026-12-10', 10), bar('2026-12-11', 11), bar('2026-12-14', 12)], 'OneDay', false, now).map((c) => c.close)).toEqual([10, 11, 12]);
  });
  it('keeps old weeks that eToro dates on Sunday after a holiday', () => {
    const all = [bar('2008-01-14', 7), bar('2008-01-21', 7.1), bar('2008-01-27', 7.2), bar('2026-12-06T22:00:00Z', 60), bar('2026-12-13T22:00:00Z', 61)];
    const rth = [bar('2026-11-29T22:00:00Z', 59), bar('2026-12-06T22:00:00Z', 60.5), bar('2026-12-13T22:00:00Z', 61.5)];
    expect(preferSession(all, rth, 'OneWeek', true, now).map((c) => c.close)).toEqual([7, 7.1, 7.2, 60.5, 61.5]);
  });
  it('takes 24/7 only while it is fresh, with older 24/5 bars in front', () => {
    const hours = (from: string, n: number) => Array.from({ length: n }, (_, i) => ({ ...bar(from, 10), time: at(from) + i * 3600 }));
    const all = hours('2026-12-10', 48);
    const fresh = hours('2026-12-11', 40);
    expect(preferAroundTheClock(all, fresh, 'OneHour', 10)).toBe(fresh);
    expect(preferAroundTheClock(all, fresh, 'OneHour', 1000)).toHaveLength(64);
    expect(preferAroundTheClock(all, hours('2026-12-01', 5), 'OneHour', 1000)).toBe(all);
  });

  const mstr: Instrument = { id: 10, symbol: 'MSTR', name: 'Strategy', market: 'us' };
  const listings = [{ id: 11, symbol: 'MSTR.RTH', name: 'RTH', type: 'Stocks', market: 'stock' as const }, { id: 12, symbol: 'MSTR.24-7', name: '24/7', type: 'Stocks', market: 'stock' as const }];
  const broker = () => ({
    findMany: vi.fn(async () => listings),
    candles: vi.fn(async (i: Instrument, interval: string) => [bar(interval === 'OneDay' ? '2026-12-14' : '2026-12-14T15:00:00Z', i.id)]),
  });
  it('picks the listing by the interval, and asks for the listings once', async () => {
    const b = broker();
    const v = new Variants(b as any, b as any, () => now);
    const close = async (interval: 'OneDay' | 'OneWeek' | 'OneHour' | 'FourHours' | 'FiveMinutes') => (await v.candles(mstr, interval, 1000)).at(-1)!.close;
    expect([await close('OneDay'), await close('OneHour'), await close('FourHours'), await close('FiveMinutes')]).toEqual([11, 12, 12, 12]);
    expect(b.findMany).toHaveBeenCalledTimes(1);
  });
  it('keeps the listings over a restart, until a new one is found', async () => {
    const [b, store] = [broker(), new Store(':memory:')];
    const make = () => new Variants(b as any, b as any, () => now, store);
    await make().of(mstr);
    const again = make();
    expect((await again.of(mstr)).map((v) => v.id)).toEqual([11, 12]);
    expect(b.findMany).toHaveBeenCalledTimes(1);
    again.forget();
    await again.of(mstr);
    expect(b.findMany).toHaveBeenCalledTimes(2);
    store.close();
  });
  it('shows the 24/5 one if the others fail', async () => {
    const b = broker();
    b.findMany.mockRejectedValue(new Error('Too many requests'));
    expect((await new Variants(b as any, b as any, () => now).candles(mstr, 'OneDay', 1000)).at(-1)!.close).toBe(10);
  });

  it('finds the exact listing for trading, and the asset in a search', async () => {
    const found = [mstr, ...listings];
    const b = { findInstrument: async (s: string) => found.find((i) => i.symbol === s.toUpperCase()) ?? null, search: async () => [listings[0], { ...mstr, type: 'Stocks' }, listings[1]] };
    const market = new Market(b as any, () => []);
    expect([(await market.find('MSTR.RTH')).id, (await market.find('MSTR.24-7')).id]).toEqual([11, 12]);
    expect((await market.search('mstr')).map((r) => r.symbol)).toEqual(['MSTR']);
  });
});

describe('a ticker typed in full', () => {
  const make = (id: number, symbol: string, type: string) => ({ id, symbol, name: symbol, type });
  const [coin, share, si, mu, ko] = [make(100528, 'T', 'Crypto'), make(1030, 'T.US', 'Stocks'), make(7, 'SI', 'Stocks'), make(1130, 'MU', 'Stocks'), make(8, 'KO', 'Stocks')];
  const now = new Date().toISOString();
  const market = (times: Record<string, string>, search = [mu], fail = false) => {
    const asked: string[][] = [];
    const broker = {
      search: async () => search,
      findMany: async (s: string[]) => {
        asked.push(s);
        if (fail) throw new Error('Too many requests');
        return [share, coin, si, ko].filter((i) => s.includes(i.symbol));
      },
      quotes: async (list: { symbol: string }[]) => list.map((i) => ({ symbol: i.symbol, time: times[i.symbol] })),
    };
    const m = new Market(broker as any, () => []);
    return { asked, find: async (q: string) => (await m.search(q)).map((r) => r.symbol) };
  };

  it('comes first though the search lacks it, with its share before a coin that stopped', async () => {
    const m = market({ T: '2026-02-08T07:56:53Z', 'T.US': now });
    expect(await m.find('t')).toEqual(['T.US', 'T', 'MU']);
    expect(await market({}).find('SI')).toEqual(['SI', 'MU']);
    await m.find('T');
    expect(m.asked).toEqual([['T', 'T.US']]);
  });
  it('stays before its share while both have prices', async () => {
    expect(await market({ T: now, 'T.US': now }, [share, mu, coin]).find('T')).toEqual(['T', 'T.US', 'MU']);
  });
  it('asks nothing where the search has it and no share has its letters, and for names', async () => {
    const m = market({}, [ko]);
    expect([await m.find('KO'), await m.find('coca-cola')]).toEqual([['KO'], ['KO']]);
    expect(m.asked).toEqual([]);
  });
  it('leaves the search as it is when eToro refuses the lookup', async () => {
    expect(await market({}, [mu], true).find('T')).toEqual(['MU']);
  });
});

describe('the service', () => {
  it('opens the asset, but keeps the listing that an order is for', async () => {
    const all: Instrument[] = [{ id: 10, symbol: 'MSTR', name: 'Strategy', market: 'us' }, { id: 11, symbol: 'MSTR.RTH', name: 'MicroStrategy', market: 'stock' }];
    const broker = { findInstrument: async (s: string) => all.find((i) => i.symbol === s) ?? null, findMany: async () => [{ ...all[1], type: 'Stocks' }] };
    const store = new Store(':memory:');
    const app = buildApp(broker as any, store, { mode: 'demo', maxOrderUsd: 1000 });
    const headers = { host: '127.0.0.1:4100', origin: 'http://127.0.0.1:3000' };
    await app.inject({ method: 'POST', url: '/api/instruments', headers, payload: { symbol: 'MSTR.RTH' } });
    expect(store.instruments().map((i) => i.symbol)).toEqual(['MSTR']);
    expect((await app.inject({ url: '/api/variants?symbol=MSTR', headers })).json()).toEqual([{ symbol: 'MSTR.RTH', label: 'RTH' }]);
    const payload = { requestId: randomUUID(), symbol: 'MSTR.RTH', side: 'buy', triggerRate: 100, amount: 50 };
    expect((await app.inject({ method: 'POST', url: '/api/waiting', headers, payload })).statusCode).toBe(200);
    expect(store.waiting()[0].symbol).toBe('MSTR.RTH');
    await app.close();
  });

  it('checks the company of a held variant once, as the asset', async () => {
    const asked: string[] = [];
    const corporate = new Corporate(new Store(':memory:'), {
      held: async () => ['T.RTH', 'T.US'], find: async (s) => { asked.push(s); throw new Error('enough'); },
      candles: async () => [], quotes: async () => [], describe: async () => [], stores: [], pauseMs: 0,
    });
    await corporate.run();
    expect(asked).toEqual(['T.US']);
  });
});
