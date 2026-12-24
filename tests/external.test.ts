import { describe, expect, it, vi } from 'vitest';
import { buildApp } from '../server/app';
import { External } from '../server/external';
import { Breadth, closesOf, Counter, readMembers } from '../server/breadth';
import { daily, dollarIndex, monthEnd, World } from '../server/world';
import { frontFunds, fundsBars } from '../server/fedfunds';
import { calculated, changes, estimate, figures, Fred, steps } from '../server/fred';
import { between, MarketCap, pointBars } from '../server/marketcap';
import { below, expiry, frontGas, rolls, spotDays, spotHours } from '../server/spotgas';
import { cboeDays, contractName, nearest, vixExpiry, VixFutures } from '../server/vixfutures';
import { IndexCoop, tokenBars } from '../server/indexcoop';
import { SimBroker } from '../server/sim';
import { Store } from '../server/store';
import { linkParts } from '../shared/links';
import { isEconomic, isLine, isPublished, notOnEtoro as markedNotOnEtoro } from '../shared/external';
import { plainText } from '../shared/hints';
/** Without the hint's bold marks */
const notOnEtoro = (...a: Parameters<typeof markedNotOnEtoro>) => { const t = markedNotOnEtoro(...a); return t === null ? null : plainText(t); };
import type { MarketQuote } from '../shared/types';

const headers = { host: '127.0.0.1:4100', origin: 'http://127.0.0.1:3000' };
const at = (s: string) => Date.parse(s) / 1000;

/** Yahoo and Gate.io with two Warsaw tickers and one coin */
const fetcher = vi.fn(async (input: any) => {
  const url = decodeURIComponent(String(input));
  const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
  const meta = (symbol: string) => ({ symbol, response: [{ meta: { longName: `${symbol} S.A.`, regularMarketPrice: 110, regularMarketChangePercent: 10, regularMarketTime: symbol === 'EPOL' ? Date.now() / 1000 - 60 : symbol === '^VIX' ? Date.now() / 1000 - 900 : Date.now() / 1000 } }] });
  if (url.includes('/spark')) return json({ spark: { result: /symbols=([^&]+)/.exec(url)![1].split(',').filter((s) => /^((XTB|WIG20)\.WA|\^VIX|EPOL)$/.test(s)).map(meta) } });
  if (url.includes('/chart/')) {
    const daily = url.includes('interval=1d');
    const times = daily && url.includes('WIG20') ? ['2026-12-14T14:04:00Z']
      : daily ? ['07', '08', '09', '10', '11', '14'].map((d) => `2026-12-${d}T08:00:00Z`)
        : ['2026-12-11T08:00:00Z', '2026-12-11T16:00:00Z', '2026-12-14T08:00:00Z', '2026-12-14T08:04:00Z'];
    const row = (k: number) => times.map((_, i) => 100 + i + k);
    return json({ chart: { result: [{ meta: { gmtoffset: 3600 }, timestamp: times.map(at), indicators: { quote: [{ open: row(0), high: row(2), low: row(-2), close: row(1), volume: row(0) }] } }] } });
  }
  if (!url.includes('LUNA_USDT')) return json({ label: 'INVALID_CURRENCY' }, 400);
  if (url.includes('/currency_pairs/')) return json({ id: 'LUNA_USDT', base: 'LUNA', base_name: 'Terra', trade_status: 'tradable' });
  return json([[String(at('2026-12-13T00:00:00Z')), '1', '0.02', '0.03', '0.01', '0.02', '5', 'true'], [String(at('2026-12-14T00:00:00Z')), '1', '0.03', '0.03', '0.01', '0.02', '5', 'false']]);
});

const setup = () => {
  const store = new Store(':memory:');
  const external = new External(fetcher as unknown as typeof fetch);
  const app = buildApp(new SimBroker(), store, { mode: 'sim', maxOrderUsd: 1000, external });
  const call = async (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
    const r = await app.inject({ method, url: `/api${url}`, headers, payload });
    return { status: r.statusCode, body: r.json() };
  };
  return { store, external, call };
};

describe('prices from outside eToro', () => {
  it('joins the newest price with the last bar, and makes days of hours where Yahoo has no days', async () => {
    const { external } = setup();
    const i = (symbol: string) => ({ id: -1, symbol, name: '' });
    expect(await external.candles(i('WIG20.WA'), 'OneHour', 10)).toHaveLength(3);
    const days = await external.candles(i('WIG20.WA'), 'OneDay', 10);
    expect(days.map((d) => [d.time, d.open, d.close])).toEqual([[at('2026-12-11T00:00:00Z'), 100, 102], [at('2026-12-14T00:00:00Z'), 102, 104]]);
    expect((await external.candles(i('XTB.WA'), 'OneWeek', 10)).map((w) => w.time)).toEqual([at('2026-12-07T00:00:00Z'), at('2026-12-14T00:00:00Z')]);
  });

  it('shows them, alone and in formulas, but refuses to trade them', async () => {
    const { store, call } = setup();
    for (const symbol of ['XTB.WA', 'LUNA.GATE', 'XTB.WA/AAPL']) expect((await call('POST', '/instruments', { symbol })).status, symbol).toBe(200);
    expect((await call('POST', '/instruments', { symbol: 'NOPE.WA' })).status).toBe(404);
    expect(store.instruments().map((i) => i.id)).toEqual([-1, -1, 0]);
    const prices = async () => new Map((await call('GET', '/quotes?symbols=XTB.WA,LUNA.GATE,XTB.WA/AAPL')).body.map((q: MarketQuote) => [q.symbol, q]));
    await prices();
    await vi.waitFor(async () => expect((await prices()).size).toBe(3), { timeout: 4000, interval: 300 });
    const got = await prices() as Map<string, MarketQuote>;
    expect(got.get('XTB.WA')).toMatchObject({ last: 110, change: expect.closeTo(10), delayed: true });
    expect(got.get('LUNA.GATE')).toMatchObject({ last: 0.03, change: expect.closeTo(50), delayed: false });
    const order = { requestId: crypto.randomUUID(), symbol: 'XTB.WA', side: 'buy', triggerRate: 100, amount: 50 };
    expect((await call('POST', '/orders', order)).body.error).toMatch(/not available on eToro/);
  });

  it('replaces what had no price, merges duplicates, and takes flags and notes along', async () => {
    const { store, external, call } = setup();
    const { WatchlistImporter } = await import('../server/watchlists');
    const { id } = store.lists()[0];
    store.saveListItems(id, [{ section: 'A' }, { tv: 'GPW:XTB' }, { tv: 'BINANCE:LUNAUSDT' }, { tv: 'COINBASE:LUNAUSD' }, { tv: 'CRYPTO:ETHBTC' }, { tv: 'FRED:UNRATE' }, { tv: 'BUY NOW' }, { tv: '' }, { tv: '' }]);
    store.setFlag('tv:GPW:XTB', 'red');
    store.setFlag('tv:FRED:UNRATE', 'blue');
    store.saveNote({ id: 'n1', tvSymbol: 'COINBASE:LUNAUSD', title: '', text: 'mine', created: 1, modified: 1 });
    const result = await new WatchlistImporter(new SimBroker(), store, external).replaceMissing();
    expect(result).toMatchObject({ merged: 1, complete: true });
    expect(store.listItems(id)).toEqual([{ section: 'A' }, { symbol: 'XTB.WA' }, { symbol: 'LUNA.GATE' }, { symbol: 'ETH/BTC' }, { tv: 'FRED:UNRATE' }, { tv: 'BUY NOW' }, { tv: '' }, { tv: '' }]);
    expect(store.flags()).toEqual({ 'XTB.WA': 'red', 'tv:FRED:UNRATE': 'blue' });
    expect((await call('GET', '/notes?symbol=LUNA.GATE')).body.map((n: any) => n.text)).toEqual(['mine']);
    expect((await call('GET', '/notes/search?q=mine')).body.notes[0].symbol).toBe('LUNA.GATE');
  });

  it('finds the notes of bitcoin even if a list has its future', async () => {
    const { store, external, call } = setup();
    const { WatchlistImporter } = await import('../server/watchlists');
    store.saveListItems(store.lists()[0].id, [{ tv: 'CME:BTC1!' }]);
    for (const [id, tvSymbol] of [['a', 'BITSTAMP:BTCUSD'], ['b', 'BTCUSD'], ['c', 'CME:BTC1!'], ['d', 'BITSTAMP:ETHUSD']]) store.saveNote({ id, tvSymbol, title: '', text: id, created: 1, modified: 1 });
    await new WatchlistImporter(new SimBroker(), store, external).replaceMissing();
    expect(store.listItems(store.lists()[0].id)).toEqual([{ symbol: 'BTC' }]);
    expect((await call('GET', '/notes?symbol=BTC')).body.map((n: any) => n.id).sort()).toEqual(['a', 'b', 'c']);
  });

  it('finds web addresses in a text', () => {
    const urls = (text: string) => { const parts = linkParts(text); expect(parts.map((p) => p.text).join('')).toBe(text); return parts.flatMap((p) => p.url ?? []); };
    expect(urls('QE or QT')).toEqual([]);
    expect(urls('See https://a.io/x?t=1&b=2.\nAlso (http://b.com/c), [https://c.com/d] and https://en.wikipedia.org/wiki/Gas_(state)!')).toEqual(['https://a.io/x?t=1&b=2', 'http://b.com/c', 'https://c.com/d', 'https://en.wikipedia.org/wiki/Gas_(state)']);
    expect(urls('javascript:alert(1) https://')).toEqual([]);
  });

  it('remembers which tickers of a formula without a price have one', async () => {
    const { store, external, call } = setup();
    const { WatchlistImporter } = await import('../server/watchlists');
    expect((await call('GET', '/state')).body.availableParts).toEqual([]);
    store.saveListItems(store.lists()[0].id, [{ tv: 'CRYPTOCAP:MEME.C-GPW:XTB' }, { tv: 'COINBASE:LUNAUSD' }]);
    await new WatchlistImporter(new SimBroker(), store, external).replaceMissing();
    expect((await call('GET', '/state')).body.availableParts).toEqual(['GPW:XTB']);
  });

  it('values Index Coop tokens by what they held at each time', () => {
    // 3x at 100; at 80 the leverage is brought down from 6 to 3 without changing the value
    const held = [{ time: 0, coins: 3, debt: 200 }, { time: 5000, coins: 1.5, debt: 80 }];
    const bar = (time: number, open: number, high: number, low: number, close: number) => ({ time, open, high, low, close });
    expect(tokenBars([bar(0, 100, 110, 90, 90), bar(3600, 90, 90, 80, 100), bar(7200, 100, 120, 100, 120)], held, 3600)).toEqual([
      bar(0, 100, 130, 70, 70), bar(3600, 70, 70, 40, 70), bar(7200, 70, 100, 70, 100),
    ]);
    expect(tokenBars([bar(0, 1, 1, 1, 1)], [{ time: 10_000, coins: 1, debt: 0 }], 3600)).toEqual([]);
  });

  it('reads the holdings from the blockchain once, then only what is new', async () => {
    const store = new Store(':memory:');
    const word = (n: bigint) => `0x${BigInt.asUintN(256, n).toString(16).padStart(64, '0')}`;
    const topic = (a: string) => `0x${a.slice(2).padStart(64, '0')}`;
    let latest = 205_000_000;
    const asked: any[] = [];
    const node = vi.fn(async (_: any, init: any) => {
      const { method, params } = JSON.parse(init.body);
      const result = method === 'eth_blockNumber' ? `0x${latest.toString(16)}`
        : method === 'eth_getBlockByNumber' ? { timestamp: `0x${(Number(params[0]) / 4).toString(16)}` }
          : (asked.push(params[0]), Number(params[0].fromBlock) <= 204_000_000 ? [
            { blockNumber: '0xc28cb00', topics: ['0x8133e2bf34edab764b55c59d1d41f9df637e7c22828bb6b0a9d55b429d008a97', topic('0x078f358208685046a11c85e8ad32895ded33a249')], data: word(200_000n) },
            { blockNumber: '0xc28cb00', topics: ['0x81a422e27f503e1b92cdb616a6e653aac10a8e0c3fa6832a58dc616c080fd7bd', topic('0xaf88d065e77c8cc2239327c5edb3a432268e5831')], data: word(-60_000_000n) },
          ] : []);
      return new Response(JSON.stringify({ result }));
    });
    let now = 1e12;
    const coop = new IndexCoop(node as unknown as typeof fetch, () => now, store, async () => [{ time: 60_000_000, open: 1, high: 1, low: 1, close: 45_000 }, { time: 60_086_400, open: 1, high: 1, low: 1, close: 50_000 }]);
    await coop.update('BTC3X');
    expect(store.holdings('BTC3X')).toEqual([{ time: Number('0xc28cb00') / 4, coins: 0.002, debt: 60 }]);
    expect(await coop.quote('BTC3X')).toEqual({ price: 40, previous: 30 });
    latest += 1000; now += 61_000;
    await coop.update('BTC3X');
    expect(Number(asked.at(-1).fromBlock)).toBe(205_000_001);
    expect(store.holdings('BTC3X')).toHaveLength(1);
  });

  it('asks Yahoo with its own symbols, and leaves out what is gone', async () => {
    const { external } = setup();
    expect(await external.findInstrument('VIX.YF')).toMatchObject({ id: -1, symbol: 'VIX.YF' });
    expect(await external.findInstrument('EPOL.YF')).toMatchObject({ symbol: 'EPOL.YF' });
    const later = new External(fetcher as unknown as typeof fetch, () => Date.now() + 30 * 86_400_000);
    expect(await later.findInstrument('EPOL.YF')).toBeNull();
    external.quotes(['VIX.YF', 'EPOL.YF']);
    await vi.waitFor(() => expect(external.quotes(['VIX.YF', 'EPOL.YF']).map((q) => [q.symbol, q.delayed])).toEqual([['VIX.YF', true], ['EPOL.YF', false]]));
  });

  it('reads the short US yields from CNBC, with today made of hours', async () => {
    const bar = (tradeTime: string, close: string, open = close) => ({ open, high: open === '0.0000' ? open : '4.9000', low: open === '0.0000' ? open : '4.7000', close, tradeTime, tradeTimeinMills: at(`${tradeTime.slice(0, 4)}-${tradeTime.slice(4, 6)}-${tradeTime.slice(6, 8)}T${tradeTime.slice(8, 10)}:00:00-05:00`) * 1000 });
    const cnbc = vi.fn(async (url: any) => new Response(JSON.stringify(String(url).includes('restQuote')
      ? { FormattedQuoteResult: { FormattedQuote: [{ symbol: 'US2Y', last: '4.772%', last_time: '2026-12-14T09:58:10.000-0500', previous_day_closing: '4.757%' }, { symbol: 'US3M', code: 1 }] } }
      : { barData: { priceBars: String(url).includes('/1D/') ? [bar('20261210000000', '4.7800', '0.0000'), bar('20261211000000', '4.7570')]
        : [bar('20261211160000', '4.7570'), bar('20261213180000', '4.7600'), bar('20261214090000', '4.7720')] } })));
    const external = new External(cnbc as unknown as typeof fetch, () => Date.parse('2026-12-14T15:00:00Z'));
    const instrument = (await external.findInstrument('US02Y.CNBC'))!;
    expect(instrument).toMatchObject({ id: -1, name: 'US 2-year Treasury yield' });
    expect(await external.findInstrument('AAPL.CNBC')).toBeNull();
    external.quotes(['US02Y.CNBC', 'US03MY.CNBC']);
    await vi.waitFor(() => expect(external.quotes(['US02Y.CNBC', 'US03MY.CNBC'])).toEqual([{ symbol: 'US02Y.CNBC', bid: 4.772, ask: 4.772, time: '2026-12-14T14:58:10.000Z', delayed: false, previous: 4.757 }]));
    expect(await external.candles(instrument, 'OneDay', 10)).toEqual([
      { time: at('2026-12-10'), open: 4.78, high: 4.78, low: 4.78, close: 4.78 },
      { time: at('2026-12-11'), open: 4.757, high: 4.9, low: 4.7, close: 4.757 },
      { time: at('2026-12-14'), open: 4.76, high: 4.9, low: 4.7, close: 4.772 },
    ]);
  });

  it('puts Yahoo\'s older hours before those of CNBC', async () => {
    const asked: string[] = [];
    const both = vi.fn(async (input: any) => {
      const url = decodeURIComponent(String(input));
      asked.push(url);
      const hour = (iso: string, n: number) => ({ open: n, high: n, low: n, close: n, tradeTime: '', tradeTimeinMills: at(iso) * 1000 });
      if (url.includes('cnbc')) return new Response(JSON.stringify({ barData: { priceBars: [hour('2026-12-14T14:00:00Z', 4.8), hour('2026-12-14T15:00:00Z', 4.9)] } }));
      const row = [4.5, 4.6];
      return new Response(JSON.stringify({ chart: { result: [{ meta: {}, timestamp: [at('2026-06-01T14:20:00Z'), at('2026-12-14T14:20:00Z')], indicators: { quote: [{ open: row, high: row, low: row, close: row }] } }] } }));
    });
    const external = new External(both as unknown as typeof fetch, () => Date.parse('2026-12-14T15:30:00Z'));
    const bars = async (s: string) => (await external.candles((await external.findInstrument(s))!, 'OneHour', 10)).map((c) => c.close);
    expect(await bars('US10Y.CNBC')).toEqual([4.5, 4.8, 4.9]);
    expect(asked.some((u) => u.includes('^TNX'))).toBe(true);
    expect(await bars('US02Y.CNBC')).toEqual([4.8, 4.9]);
  });

  it('keeps the Fed\'s rate until the next one, except at weekends', async () => {
    const fed = vi.fn(async (_: any) => new Response(JSON.stringify({ refRates: [['2026-12-11', 4.14], ['2026-12-10', 4.14], ['2026-12-09', 3.89]].map(([effectiveDate, percentRate]) => ({ effectiveDate, percentRate })) })));
    const external = new External(fed as unknown as typeof fetch, () => Date.parse('2026-12-14T15:30:00Z'));
    const rate = (await external.findInstrument('FEDFUNDS.FED'))!;
    expect((await external.candles(rate, 'OneDay', 10)).map((c) => [c.time, c.close])).toEqual([['2026-12-09', 3.89], ['2026-12-10', 4.14], ['2026-12-11', 4.14], ['2026-12-14', 4.14]].map(([d, r]) => [at(d as string), r]));
    const hours = (await external.candles(rate, 'OneHour', 10)).map((c) => c.time);
    expect(hours.slice(-17, -15)).toEqual([at('2026-12-13T23:00:00Z'), at('2026-12-14T00:00:00Z')]);
    expect(hours).not.toContain(at('2026-12-12T12:00:00Z'));
    external.quotes(['FEDFUNDS.FED']);
    await vi.waitFor(() => expect(external.quotes(['FEDFUNDS.FED'])).toMatchObject([{ bid: 4.14, previous: 4.14, time: '2026-12-11T00:00:00.000Z' }]));
  });

  it('reads economic data from FRED, dollar totals in billions, and keeps it', async () => {
    const store = new Store(':memory:');
    const asked: string[] = [];
    const api = vi.fn(async (input: any) => {
      const url = new URL(String(input));
      asked.push(url.pathname);
      const [id, json] = [url.searchParams.get('series_id'), (x: unknown, status = 200) => new Response(JSON.stringify(x), { status })];
      if (url.searchParams.get('api_key') !== 'good') return json({ error_message: 'Bad Request.  The value for variable api_key is not registered.' }, 400);
      if (id !== 'WALCL') return json({ error_message: 'Bad Request.  The series does not exist.' }, 400);
      if (url.pathname.endsWith('/observations')) return json({ observations: [{ date: '2026-12-02', value: '6500000' }, { date: '2026-12-09', value: '6510000.0' }, { date: '2026-12-16', value: '.' }] });
      return json({ seriess: [{ title: 'Total Assets', units: 'Millions of U.S. Dollars' }] });
    });
    const now = () => Date.parse('2026-12-14T15:30:00Z');
    const fred = new Fred(api as unknown as typeof fetch, now, store, 'good', 0);
    expect(await fred.name('WALCL')).toBe('Total Assets (Billions of U.S. Dollars)');
    expect(await fred.name('NOTHING')).toBeNull();
    const count = asked.length;
    const later = new Fred(api as unknown as typeof fetch, now, store, 'good', 0);
    expect(later.latest('WALCL')).toEqual({ last: { time: at('2026-12-09'), value: 6510 }, previous: { time: at('2026-12-02'), value: 6500 } });
    expect((await later.bars('WALCL', 'OneDay')).map((c) => c.close)).toEqual([6500, 6500, 6500, 6500, 6500, 6510, 6510, 6510, 6510]);
    expect(asked).toHaveLength(count);
    await expect(new Fred(api as unknown as typeof fetch, now, new Store(':memory:'), 'secret', 0).name('WALCL')).rejects.toThrow(/^FRED refused the key: check FRED_API_KEY in config\.env\.$/);
  });

  it('estimates the PMI from months that all surveys have', () => {
    const list = (...values: number[]) => values.map((value, time) => ({ time, value }));
    expect(estimate([list(10, -20, 4), list(0, -10)])).toEqual([{ time: 0, value: 52.5 }, { time: 1, value: 42.5 }]);
  });

  it('calculates changes from month to month', () => {
    const points = [['2026-08-01', 100], ['2026-09-01', 150], ['2026-11-01', 160], ['2026-12-01', 154]].map(([d, value]) => ({ time: at(String(d)), value: Number(value) }));
    expect(changes(points, (a, b) => a - b)).toEqual([{ time: at('2026-09-01'), value: 50 }, { time: at('2026-12-01'), value: -6 }]);
  });

  it('takes the fed funds future of each month', () => {
    const start = at('2026-12-01');
    expect(frontFunds(at('2026-12-14') * 1000)).toEqual({ yahoo: 'ZQZ26.CBT', start });
    expect(frontFunds(at('2027-01-01') * 1000).yahoo).toBe('ZQF27.CBT');
    const bar = (time: number, close: number) => ({ time, open: close, high: close, low: close, close });
    const [old, later] = [start - 86400, start + 86400];
    expect(fundsBars([bar(old, 96.12), bar(later, 95.65)], [bar(old, 95.9), bar(later, 95.93)], start)).toEqual([bar(old, 96.12), bar(later, 95.93)]);
    expect(fundsBars([bar(old, 96.1), bar(old + 3600, 95.7)], [], start, [bar(old, 96.12)])).toEqual([bar(old, 96.1)]);
  });

  it('adds up amounts of several currencies at the rates of each day', () => {
    expect(monthEnd(at('2024-02-01'))).toBe(at('2024-02-29'));
    const rates = [{ time: 10, USD: 1, CNY: 7 }, { time: 20, USD: 1.1, CNY: 7 }, { time: 30, USD: 2 }];
    expect(daily(rates, [[{ time: 20, value: 700 }, { time: 25, value: 8277 }]], ([a], r) => (a / r.CNY) * r.USD)).toEqual([{ time: 20, value: 110 }, { time: 30, value: 1000 }]);
    expect(dollarIndex({ time: 0, USD: 1.0754, JPY: 174.07, GBP: 0.83538, CNY: 7.1966, CAD: 1.5507, SEK: 11.2915, CHF: 0.9306 })).toBeCloseTo(105.8, 1);
  });

  it('calculates global liquidity and money supply, and keeps the figures when a source fails', async () => {
    let down = false;
    let time = at('2026-12-14T16:00:00Z') * 1000;
    const api = vi.fn(async (input: any) => {
      const host = new URL(String(input)).hostname;
      if (down) return new Response('', { status: 500 });
      if (host === 'stats.bis.org') return new Response('TIME_PERIOD,OBS_VALUE\n2026-10,700\n');
      if (host === 'sdmx.oecd.org') return new Response(`\uFEFFREF_AREA,ADJUSTMENT,TIME_PERIOD,OBS_VALUE\n${['CHN,N', 'JPN,N', 'EA20,N', 'GBR,Y', 'GBR,N'].map((a, i) => `${a},2026-10,${[700, 15000, 100, 80, 999][i]}000`).join('\n')}`);
      return new Response(`CURRENCY,TIME_PERIOD,OBS_VALUE\n${Object.entries({ USD: 1, JPY: 150, GBP: 0.8, CNY: 7, CAD: 1.5, SEK: 11, CHF: 0.9 }).map(([c, v]) => `${c},2026-12-11,${v}`).join('\n')}`);
    });
    const fred: Record<string, number> = { WALCL: 6000, WDTGAL: 800, RRPONTSYD: 100, ECBASSETSW: 500_000, JPNASSETS: 150_000, WM2NS: 20_000 };
    const store = new Store(':memory:');
    const world = new World(api as unknown as typeof fetch, () => time, store, async (id) => [{ time: at('2026-11-01'), value: fred[id] }]);
    const day = at('2026-12-11');
    expect(await world.points('NETLIQ.WORLD')).toEqual([{ time: day, value: 6000 - 800 - 100 + 500 + 100 + 100 }]);
    expect(await world.points('M2.WORLD')).toEqual([{ time: day, value: 20_000 + 100 + 100 + 100 + 100 }]);
    down = true;
    time += 4 * 3_600_000;
    expect(await world.points('M2.WORLD')).toHaveLength(1);
    await vi.waitFor(() => expect(api).toHaveBeenCalledTimes(6));
    expect(await world.points('M2.WORLD')).toHaveLength(1);
    expect(isLine('NETLIQ.WORLD') && isPublished('NETLIQ.WORLD') && isEconomic('M2.WORLD')).toBe(true);
  });

  it('counts the shares above their averages', () => {
    expect(readMembers('Symbol,Security,Date added\nBRK.B,"Berkshire, Inc.",2010-02-16\nABC,Abc,\n')).toEqual([{ yahoo: 'BRK-B', since: at('2010-02-16') }, { yahoo: 'ABC', since: 0 }]);
    const day = 86400;
    const own = (last: number) => closesOf([...Array.from({ length: 20 }, (_, i) => ({ time: i * day + 52_200, price: 100 })), { time: 20 * day, price: last }]);
    const counter = new Counter();
    for (const [last, since] of [[101, 0], [99, 0], [99, 0], [120, 21 * day]]) counter.add(own(last), since, [{ time: 20 * day, price: last }]);
    // The last one hasn't joined yet, and there are too few days for the longer averages
    expect(counter.result()).toEqual([{ time: 20 * day, values: { 0: 0.3333, 20: 33.33 } }]);
    const split = new Counter();
    split.add(own(100), 0, [{ time: 21 * day, price: 50 }]);
    expect(split.result()).toEqual([]);
  });

  it('gives the breadth of the index with the newest prices as the last bar', async () => {
    const now = at('2026-12-14T16:00:00Z');
    const day = 86400;
    const today = at('2026-12-14');
    const api = vi.fn(async (input: any) => {
      const url = new URL(String(input));
      if (url.hostname !== 'query1.finance.yahoo.com') return new Response(`Symbol,Security,Date added\n${Array.from({ length: 460 }, (_, i) => `A${String.fromCharCode(65 + Math.floor(i / 26), 65 + (i % 26))},x,2000-01-01`).join('\n')}`);
      const days = Array.from({ length: 30 }, (_, i) => today - (30 - i) * day + 52_200);
      return Response.json({ spark: { result: url.searchParams.get('symbols')!.split(',').map((symbol) => ({
        symbol, response: [url.searchParams.get('range') === '1d' ? { meta: { regularMarketPrice: symbol < 'AJ' ? 110 : 90, regularMarketTime: now - 60 } } : { timestamp: days, indicators: { quote: [{ close: days.map(() => 100) }] } }],
      })) } });
    });
    const breadth = new Breadth(api as unknown as typeof fetch, () => now * 1000, new Store(':memory:'));
    expect(breadth.latest('S5TW.YF')).toBeNull();
    await vi.waitFor(() => expect(breadth.latest('S5TW.YF')).toEqual({ value: 50.87, previous: 0, time: now - 60 }));
    expect((await breadth.bars('S5TW.YF', 'OneDay')).slice(-2)).toEqual([{ time: today - day, open: 0, high: 0, low: 0, close: 0 }, { time: today, open: 0, high: 50.87, low: 0, close: 50.87 }]);
    expect(breadth.latest('S5TH.YF')).toBeNull();
    expect(breadth.latest('SPXUP.YF')).toMatchObject({ value: 0.5087 });
  });

  it('makes bars of single market values, and lines between them', () => {
    const points = [[0, 10], [3600, 14], [7200, 8], [9000, 9]].map(([time, value]) => ({ time, value }));
    expect(pointBars(points, 7200)).toEqual([{ time: 0, open: 10, high: 14, low: 8, close: 8 }, { time: 7200, open: 8, high: 9, low: 8, close: 9 }]);
    expect([-1, 0, 1800, 9999].map((t) => between(points, t, (p) => p.value))).toEqual([null, 10, 12, 9]);
  });

  it('leaves stablecoins out of market caps and shares, except their own', async () => {
    const now = Date.parse('2026-12-14T16:00:00Z');
    const day = at('2026-12-14T00:00:00Z');
    const ok = (data: unknown) => new Response(JSON.stringify({ data }));
    const coin = (id: number, symbol: string, marketCap: number) => ({ id, symbol, name: symbol, quotes: [{ marketCap }] });
    const api = vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes('llama')) return new Response(JSON.stringify([{ date: String(at('2017-11-29T00:00:00Z')), totalCirculatingUSD: { peggedUSD: 1e9 } }]));
      if (url.includes('quotes/latest')) return ok({ ethDominance: 10, stablecoinMarketCap: 200e9, quotes: [{ totalMarketCap: 1000e9, altcoinMarketCap: 500e9 }] });
      if (url.includes('listing')) return ok({ cryptoCurrencyList: [coin(1, 'BTC', 500e9), coin(1027, 'ETH', 100e9), coin(825, 'USDT', 150e9), coin(3408, 'USDC', 40e9), coin(5426, 'SOL', 80e9)] });
      if (url.includes('v4/global')) return ok({ points: [{ timestamp: String(day - 86400), stableValue: 200e9 }, { timestamp: String(day), stableValue: 200e9 }] });
      if (url.includes('v3/global')) return ok({ quotes: [['2018-01-01T00:00:00Z', 0], ['2026-12-14T00:00:00Z', 10]].map(([timestamp, ethDominance]) => ({ timestamp, btcDominance: 50, ethDominance, quote: [{ totalMarketCap: 1000e9 }] })) });
      return ok({ points: [{ s: String(day), v: [0, 0, 100e9] }] });
    });
    const caps = new MarketCap(api as unknown as typeof fetch, () => now, new Store(':memory:'), 0);
    const last = async (s: string) => (await caps.bars(`${s}.CAP`, 'OneDay')).at(-1)?.close;
    expect(await Promise.all(['TOTAL', 'TOTALES', 'TOTAL2', 'TOTAL3', 'BTC.D', 'SOL.D', 'USDT.D', 'USDT'].map(last))).toEqual([800, 800, 300, 200, 62.5, 10, 15, 150]);
    expect((await caps.bars('TOTAL3.CAP', 'OneDay'))[0].time).toBe(day);
    expect((await caps.bars('TOTAL.CAP', 'OneDay'))[0].time).toBe(at('2018-01-01T00:00:00Z'));
    expect(await caps.name('USDT.D.CAP')).toBe('USDT market cap (% of all crypto)');
    expect(await caps.name('SOL.D.CAP')).toBe('SOL market cap (% of crypto without stablecoins)');
  });

  it('calculates spot gas from the futures', () => {
    const now = Date.parse('2026-12-14T16:00:00Z');
    const day = (s: string) => at(`${s}T00:00:00Z`);
    expect([expiry(2026, 10), expiry(2026, 11), expiry(2026, 4)]).toEqual(['2026-11-25', '2026-12-29', '2026-05-27'].map(day));
    expect(frontGas(now)).toEqual({ yahoo: 'NGF27.NYM', start: day('2026-11-25'), end: day('2026-12-29') });
    expect([Date.parse('2026-12-29T12:00:00Z'), Date.parse('2026-12-30T12:00:00Z')].map((t) => frontGas(t).yahoo)).toEqual(['NGF27.NYM', 'NGG27.NYM']);
    const bar = (time: number, open: number, close = open) => ({ time, open, high: Math.max(open, close), low: Math.min(open, close), close });
    const days = [bar(day('2026-11-24'), 3.3), bar(day('2026-11-25'), 3.27), bar(day('2026-11-27'), 3.6), bar(day('2026-12-11'), 3.97)];
    const list = rolls(days, [bar(day('2026-11-25'), 3.61)], now);
    expect(list.at(-1)!.gap).toBeCloseTo(0.34);
    expect(below(list, day('2026-12-12'))).toBeCloseTo(0.17);
    expect(below(list, day('2026-12-29'))).toBe(0);
    expect(spotDays(days, list).map((d) => d.close)).toEqual([3.3, 3.27, 3.28, 3.79]);
    // The old one jumped before its end: that isn't followed
    expect(rolls([bar(day('2026-11-25'), 5), bar(day('2026-11-27'), 3.6)], [bar(day('2026-11-25'), 3.61)], now).at(-1)!.gap).toBe(0);
    // Yahoo's hours change to the next future early, also within a bar
    const hour = day('2026-11-24') + 36000;
    expect(spotHours([bar(hour, 3.3), bar(hour + 3600, 3.3, 3.65), bar(hour + 7200, 3.66), bar(hour + 10800, 3.31)], days, list).map((b) => [b.open, b.close])).toEqual([[3.3, 3.3], [3.3, 3.31], [3.32, 3.32], [3.31, 3.31]]);
  });

  it('puts VIX futures together from the contracts of each month', async () => {
    const day = (s: string) => at(`${s}T00:00:00Z`);
    const month = (y: number, m: number) => y * 12 + m - 1;
    // Juneteenth and Good Friday move the end
    expect([[2026, 12], [2027, 1], [2026, 5], [2025, 3], [2024, 6]].map(([y, m]) => vixExpiry(month(y, m)))).toEqual(['2026-12-16', '2027-01-20', '2026-05-19', '2025-03-18', '2024-06-18'].map(day));
    expect(['2026-12-15T10:59:00Z', '2026-12-15T11:00:00Z'].map((t) => contractName(nearest(at(t))))).toEqual(['VIX.DEC26', 'VIX.JAN27']);
    expect(cboeDays('Trade Date,Futures,Open\n2026-12-10,Z (Dec 2026),0,17.5,0,0,23.7,0,0,0,0\n2026-12-11,Z (Dec 2026),25,26,22,23,23.3,-1.5,100,0,5')).toEqual([
      { time: day('2026-12-10'), open: 23.7, high: 23.7, low: 23.7, close: 23.7 }, { time: day('2026-12-11'), open: 25, high: 26, low: 22, close: 23, volume: 100 }]);

    let now = Date.parse('2026-12-14T16:00:00Z');
    const store = new Store(':memory:');
    const bar = (time: number, price: number) => ({ time, open: price, high: price, low: price, close: price });
    // The price is the month's number
    const files = vi.fn(async (url: any) => {
      const end = /VX_(.+)\.csv/.exec(String(url))![1];
      const price = Number(end.slice(5, 7));
      const days = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-12-11'].filter((d) => d < end);
      return new Response(['Trade Date', ...days.map((d) => `${d},X,${price},${price},${price},${price},${price},0,10,0,0`)].join('\n'));
    });
    const broker = {
      findMany: async (symbols: string[]) => symbols.map((symbol) => ({ id: nearest(0) + symbols.indexOf(symbol), symbol, name: symbol, type: 'Indices' })),
      candles: async ({ symbol }: any, interval: string) => (interval === 'OneDay' ? ['2026-12-11', '2026-12-14'].map((d) => bar(day(d), 99)) : ['2026-11-17T10:00:00Z', '2026-11-17T11:00:00Z', '2026-12-14T15:00:00Z'].map((t) => bar(at(t), symbol === 'VIX.NOV26' ? 11 : symbol === 'VIX.DEC26' ? 12 : 1))),
      quotes: async ([i]: any[]) => [{ symbol: i.symbol, bid: 22, ask: 22.1, time: i.symbol === 'VIX.FEB27' ? '2025-11-02T08:03:36' : '2026-12-14T15:59:00', delayed: false }],
    };
    const vix = new VixFutures(files as unknown as typeof fetch, () => now, store, broker as any);
    const days = async (s: string) => (await vix.bars(s, 'OneDay')).filter((d) => d.time >= day('2026-11-16')).map((d) => d.close);
    expect(await days('VX1.CBOE')).toEqual([11, 11, 12, 12, 99]);
    expect(await days('VX2.CBOE')).toEqual([12, 12, 1, 1, 99]);
    expect((await vix.bars('VX1.CBOE', 'OneHour')).map((b) => b.close)).toEqual([11, 12, 12]);
    expect(await vix.quote('VX1.CBOE')).toEqual({ bid: 22, ask: 22.1, time: '2026-12-14T15:59:00.000Z', previous: 12 });
    const count = files.mock.calls.length;
    await new VixFutures(files as unknown as typeof fetch, () => now, store, broker as any).bars('VX1.CBOE', 'OneDay');
    expect(files.mock.calls.length - count).toBeLessThan(3);
    // February has no price at eToro yet
    now = Date.parse('2026-12-15T12:00:00Z');
    expect(await vix.quote('VX2.CBOE')).toBeNull();
    expect(notOnEtoro({ symbol: 'VX1.CBOE' }, { id: -1, symbol: 'VX1.CBOE', name: '' }, undefined)).toBeNull();
  });

  it('finds tickers from elsewhere in the search, by name or typed in full', async () => {
    const { call } = setup();
    const search = async (q: string) => (await call('GET', `/search?q=${encodeURIComponent(q)}`)).body.map((r: any) => r.symbol);
    expect((await search('fedfunds.fed'))[0]).toBe('FEDFUNDS.FED');
    expect(await search('2-year')).toContain('US02Y.CNBC');
    expect((await search('EPOL.YF'))[0]).toBe('EPOL.YF');
    expect((await search('AAPL'))[0]).toBe('AAPL');
  });

  it('shows economic data by its figures, also calculated with each other', () => {
    expect(['M2SL.FRED', '0-NFCI.FRED', 'M2SL.FRED/GDP.FRED', 'FEDFUNDS.FED'].every((s) => isEconomic(s) && isPublished(s))).toBe(true);
    expect(['US10Y.CNBC', '0-US10Y.CNBC', 'US10Y.CNBC-FEDFUNDS.FED'].every((s) => isEconomic(s) && !isPublished(s))).toBe(true);
    expect(['SPX500/M2SL.FRED', 'SPY*US10Y.CNBC', 'AAPL', 'TOTAL.CAP', 'S5TH.YF'].some(isEconomic)).toBe(false);
    expect(['S5TH.YF', 'S5TH.YF+S5TW.YF', 'PMIEST.FRED', 'US10Y.CNBC'].every(isLine)).toBe(true);
    expect(['S5TH.YF*SPY', 'VIX.YF', 'AAPL'].some(isLine)).toBe(false);
    expect(isPublished('S5TH.YF')).toBe(false);
    const [months, quarters] = [[{ time: at('2026-01-01'), value: 10 }, { time: at('2026-02-01'), value: 12 }, { time: at('2026-04-01'), value: 9 }], [{ time: at('2026-01-01'), value: 2 }, { time: at('2026-04-01'), value: 3 }]];
    expect(calculated([months, quarters], ([a, b]) => a / b).map((p) => p.value)).toEqual([5, 6, 3]);
    expect(figures(months, 'FiveMinutes').map((c) => c.time)).toEqual(months.map((p) => p.time));
    expect(figures([{ time: at('2026-12-08'), value: 1 }, { time: at('2026-12-10'), value: 2 }], 'OneWeek')).toMatchObject([{ time: at('2026-12-07'), close: 2 }]);
  });

  it('opens only its own settings folder', async () => {
    const showFolder = vi.fn();
    const app = buildApp(new SimBroker(), new Store(':memory:'), { mode: 'sim', maxOrderUsd: 1000, dataDir: 'C:/data', showFolder });
    const open = (origin: string) => app.inject({ method: 'POST', url: '/api/settings-folder', headers: { ...headers, origin }, payload: { path: 'C:/Windows' } });
    expect((await open('http://evil.example')).statusCode).toBe(403);
    expect(showFolder).not.toHaveBeenCalled();
    expect((await open(headers.origin)).statusCode).toBe(200);
    expect(showFolder.mock.calls).toEqual([['C:/data']]);
  });

  it('ends a series that is no longer published', () => {
    const bars = steps([{ time: at('2024-01-01'), value: 1 }, { time: at('2024-02-01'), value: 2 }], 'OneDay', Date.parse('2026-12-14T00:00:00Z'));
    expect(new Date(bars.at(-1)!.time * 1000).toISOString().slice(0, 7)).toBe('2024-07');
  });

  it('tells what is not on eToro', () => {
    const now = Date.parse('2026-12-14T12:00:00Z');
    const quote = (time: string) => ({ time }) as MarketQuote;
    const f = { id: 0, symbol: '', name: '' };
    expect(notOnEtoro({ tv: 'FRED:UNRATE' }, undefined, undefined, now)).toMatch(/Not available/);
    expect(notOnEtoro({ symbol: 'XTB.WA' }, undefined, quote('2026-12-14T11:45:00Z'), now)).toMatch(/Yahoo Finance, about 15 minutes late\. Last price: 14 Dec/);
    expect(notOnEtoro({ symbol: 'EPOL.YF' }, undefined, undefined, now)).toBe('Not available on eToro. Price from Yahoo Finance');
    expect(notOnEtoro({ symbol: 'M2SL.FRED' }, undefined, quote('2026-11-01T00:00:00Z'), now)).toBe('Not available on eToro. Price from FRED (economic data). Newest figure: 1 Nov 2026');
    expect(notOnEtoro({ symbol: 'GER40/WIG20.WA' }, f, undefined, now)).toMatch(/WIG20\.WA: not available/);
    expect(notOnEtoro({ symbol: 'DFS' }, undefined, quote('2025-05-22T08:57:51'), now)).toMatch(/2025-05-22/);
    for (const item of [{ tv: 'BUY NOW' }, { tv: '' }, { section: 'A' }, { symbol: 'SOL/ETH' }]) expect(notOnEtoro(item, f, undefined, now)).toBeNull();
    expect(notOnEtoro({ symbol: 'AAPL' }, undefined, quote('2026-12-11T21:00:00'), now)).toBeNull();
  });
});
