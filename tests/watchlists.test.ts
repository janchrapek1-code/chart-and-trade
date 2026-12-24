import { describe, expect, it, vi } from 'vitest';
import { guessTvSymbol } from '../shared/tradingview';
import { buildApp } from '../server/app';
import { Closings, dayView, newYork, weekdayBefore, type KnownClosing } from '../server/closings';
import { EtoroBroker } from '../server/etoro';
import { QuoteBoard } from '../server/quoteBoard';
import { SimBroker } from '../server/sim';
import { Store } from '../server/store';
import { figures } from '../shared/positions';
import { named, typedAt } from '../shared/tickerText';
import { badge, candidates, crossOf, moveItem, outsideSymbol, tickersOf, visible, withoutStable, withTicker, withTickerBelow } from '../shared/tvWatchlist';
import type { MarketQuote } from '../shared/types';

const headers = { host: '127.0.0.1:4100', origin: 'http://127.0.0.1:3000' };

describe('ticker window', () => {
  it('searches for the ticker at the cursor', () => {
    expect(typedAt('aapl/s', 6)).toEqual({ before: 'aapl/', word: 's', after: '' });
    expect(typedAt('aapl/s', 2)).toEqual({ before: '', word: 'aapl', after: '/s' });
    expect(typedAt('(aapl + ms) / 2', 10)).toEqual({ before: '(aapl + ', word: 'ms', after: ') / 2' });
    expect(typedAt('aapl/', 5)).toEqual({ before: 'aapl/', word: '', after: '' });
    expect(typedAt('', 0)).toEqual({ before: '', word: '', after: '' });
    expect(typedAt('jp morgan', 9).word).toBe('jp morgan');
  });
  it('recognises names that look like a calculation', () => {
    const r = [{ id: 1, symbol: 'EURUSD', name: 'EUR/USD', type: '' }, { id: 2, symbol: 'KO', name: 'Coca-Cola', type: '' }];
    expect(named(r, 'eur / us').map((x) => x.symbol)).toEqual(['EURUSD']);
    expect(named(r, 'coca-c').map((x) => x.symbol)).toEqual(['KO']);
    expect(named(r, 'aapl/s')).toEqual([]);
  });
});

describe('Last, Chg% and Ext', () => {
  const at = (s: string) => Date.parse(s);
  const c = (official: number, price: number, date: string, before: number | null = null): KnownClosing => ({ id: 1, official, price, date, before });
  const us = (now: string, closing: KnownClosing, price = 110) => dayView('us', price, now, closing, at(now));

  it('knows the time in New York, also in summer', () => {
    expect(newYork(at('2026-12-11T14:30:00Z'))).toEqual({ day: '2026-12-11', minutes: 570, weekend: false });
    expect(newYork(at('2026-07-11T03:00:00Z'))).toEqual({ day: '2026-07-10', minutes: 23 * 60, weekend: false });
    expect(newYork(at('2026-12-12T18:00:00Z')).weekend).toBe(true);
    expect(weekdayBefore('2026-12-14')).toBe('2026-12-11');
  });
  it('compares with the previous close during the US session', () => {
    expect(us('2026-12-11T15:00:00Z', c(100, 100, '2026-12-10', 90))).toEqual({ last: 110, previous: 100, ext: null });
  });
  it('shows the close and what happened since, after the US session', () => {
    // The new close is there, the broker's day goes on
    const view = us('2026-12-11T22:00:00Z', c(105, 100, '2026-12-10', 90), 115.5);
    expect(view).toMatchObject({ last: 105, previous: 100 });
    expect(view.ext).toBeCloseTo(10);
    // Not published yet
    expect(us('2026-12-11T21:01:00Z', c(100, 100, '2026-12-10', 90))).toEqual({ last: 110, previous: 100, ext: null });
    // The broker's day is over, on the same evening and before the next session
    for (const now of ['2026-12-11T23:30:00Z', '2026-12-12T15:00:00Z', '2026-12-14T13:00:00Z']) {
      expect(us(now, c(105, 105, '2026-12-11', 100)), now).toMatchObject({ last: 105, previous: 100, ext: expect.closeTo(4.76, 1) });
    }
  });
  it('other markets: today, after the close, and without live prices', () => {
    const day = (kind: 'stock' | 'always', time: string, closing: KnownClosing) => dayView(kind, 110, time, closing, at('2026-12-11T18:00:00Z'));
    expect(day('stock', '2026-12-11T12:00:00', c(100, 100, '2026-12-10', 90))).toEqual({ last: 110, previous: 100, ext: null });
    expect(day('stock', '2026-12-11T16:30:00', c(109, 100, '2026-12-10', 90))).toEqual({ last: 109, previous: 100, ext: null });
    expect(day('stock', '2026-12-11T16:30:00', c(109, 109, '2026-12-11', 100))).toEqual({ last: 109, previous: 100, ext: null });
    expect(day('stock', '2023-07-02T09:19:06', c(106.9, 106.9, '2026-12-11'))).toEqual({ last: 106.9, previous: null, ext: null });
    expect(day('always', '2026-12-11T18:00:00', c(101, 100, '2026-12-10'))).toEqual({ last: 110, previous: 100, ext: null });
  });
  it('remembers the close before, and reads it from the daily bars if it was missed', async () => {
    const store = new Store(':memory:');
    let today = [{ id: 1, official: 100, price: 100, date: '2026-12-10' }, { id: 2, official: 50, price: 50, date: '2026-12-08' }];
    const candles = vi.fn(async () => [{ time: Date.parse('2026-12-10T00:00:00Z') / 1000, open: 1, high: 1, low: 1, close: 55 }, { time: Date.parse('2026-12-11T00:00:00Z') / 1000, open: 1, high: 1, low: 1, close: 60 }]);
    const broker = { closings: async () => today, candles } as any;
    await new Closings(broker, store, 0).refresh();
    today = [{ id: 1, official: 105, price: 105, date: '2026-12-11' }, { id: 2, official: 60, price: 60, date: '2026-12-11' }];
    const later = new Closings(broker, store, 0);
    await later.refresh();
    expect(later.get({ id: 1, symbol: 'A', name: '' })?.before).toBe(100);
    expect(later.get({ id: 2, symbol: 'B', name: '' })?.before).toBeNull();
    await vi.waitFor(() => expect(later.get({ id: 2, symbol: 'B', name: '' })?.before).toBe(55));
    expect(candles).toHaveBeenCalledTimes(1);
    expect(store.closings().map((x) => x.before)).toEqual([100, 55]);
  });
});

it('shares one request for prices, and adds what is missing', async () => {
  const load = vi.fn(async (all: any[]) => all.map((i) => ({ symbol: i.symbol }) as MarketQuote));
  const board = new QuoteBoard(load);
  const [a, b] = ['A', 'B'].map((symbol, id) => ({ id, symbol, name: '' }));
  expect(await board.get([])).toEqual([]);
  await board.get([a]);
  expect((await board.get([b])).map((q) => q.symbol)).toEqual(['B']);
  expect((await board.get([a])).map((q) => q.symbol)).toEqual(['A']);
  expect(load.mock.calls.map(([x]) => x.length)).toEqual([1, 2]);
});

describe('TradingView watchlists', () => {
  it('finds the eToro symbol', () => {
    const first = (s: string) => candidates(s)[0];
    expect(first('NASDAQ:AAPL')).toEqual({ symbol: 'AAPL', kind: 'share' });
    expect(candidates('NYSE:COMP').map((c) => c.symbol)).toEqual(['COMP', 'COMP.US']);
    expect(first('GPW:PKO').symbol).toBe('PKO.WA');
    expect(first('OMXCOP:NOVO_B').symbol).toBe('NOVO-B.CO');
    expect(first('HKEX:700').symbol).toBe('0700.HK');
    for (const s of ['BINANCE:BTCUSDT', 'CRYPTO:BTCUSD', 'BYBIT:BTCUSDT.P']) expect(candidates(s).some((c) => c.symbol === 'BTC' && c.kind === 'crypto'), s).toBe(true);
    expect(first('FX:EURUSD')).toEqual({ symbol: 'EURUSD', kind: 'other' });
    expect(first('TVC:GOLD').symbol).toBe('GOLD');
    for (const s of ['FRED:UNRATE', 'FRED:FEDFUNDS', 'TVC:US10Y', 'CRYPTOCAP:BTC.D', 'CME_MINI:ES2!', 'GATE:BTCUSDT.3L', 'BUY NOW']) expect(candidates(s), s).toEqual([]);
  });
  it('finds what eToro has instead of futures, pairs and renamed tickers', () => {
    const last = (s: string) => candidates(s).at(-1)?.symbol;
    expect(['CME_MINI:ES1!', 'NYMEX:TTF1!', 'ICEENDEX:GAB2!', 'NYSE:SQ', 'CRYPTO:PEPEUSD', 'BITFINEX:EOSUSD'].map(last)).toEqual(['SPX500', 'EuroNatGas.FUT', 'POWER.FUT', 'XYZ', 'PEPExM', 'A']);
    expect(crossOf('BINANCE:SOLETH')).toBe('CRYPTO:SOLUSD/CRYPTO:ETHUSD');
    expect(crossOf('OANDA:GBPPLN')).toBe('FX:GBPUSD*FX:USDPLN');
    for (const s of ['BINANCE:BTCUSDT', 'NASDAQ:ABNB', 'BUY NOW']) expect(crossOf(s), s).toBeNull();
    expect(['(CRYPTOCAP:TOTAL3-CRYPTOCAP:USDT)/CRYPTOCAP:BTC', 'CRYPTOCAP:TOTAL3-CRYPTOCAP:USDT-CRYPTOCAP:USDC', 'CRYPTOCAP:TOTAL3-CRYPTOCAP:SOL', 'CRYPTOCAP:USDT.D'].map(withoutStable)).toEqual(['CRYPTOCAP:TOTAL3/CRYPTOCAP:BTC', 'CRYPTOCAP:TOTAL3', 'CRYPTOCAP:TOTAL3-CRYPTOCAP:SOL', 'CRYPTOCAP:USDT.D']);
    expect(['NASDAQ:NCID', 'PEPPERSTONE:JPYX', 'SIX:HODLV', 'TVC:XMI'].map(outsideSymbol)).toEqual(['NCIQ.YF', 'FXY.YF', 'HODLV.YF', null]);
    expect(crossOf('SIX:HODLV.USD')).toBe('SIX:HODLV/FX:USDCHF');
    expect(['USI:UVOL/(USI:DVOL+USI:UVOL)', 'usi:uvol / (usi:dvol + usi:uvol)'].map(outsideSymbol)).toEqual(['SPXUP.YF', 'SPXUP.YF']);
    expect(guessTvSymbol('SPXUP.YF')).toBe('USI:UVOL/(USI:DVOL+USI:UVOL)');
    expect(['INDEX:S5TH', 'INDEX:S5TW', 'INDEX:MMTH', 'ECONOMICS:USBCOI', 'ECONOMICS:USNMPMI'].map(outsideSymbol)).toEqual(['S5TH.YF', 'S5TW.YF', null, 'PMIEST.FRED', null]);
    expect(['ECONOMICS:USCBBS', 'ECONOMICS:USNFP', 'ECONOMICS:USCCI', 'TVC:PL10Y', 'CBOT:ZQ1!', 'TVC:PL10'].map(outsideSymbol)).toEqual(['WALCL.FRED', 'NFPCHG.FRED', 'UMCSENT.FRED', 'IRLTLT01PLM156N.FRED', 'ZQ1.YF', null]);
    for (const s of ['NETLIQ.WORLD', 'M2.WORLD', 'M2DXY.WORLD']) expect(outsideSymbol(guessTvSymbol(s))).toBe(s);
    expect(guessTvSymbol('BTC/M2.WORLD')).toMatch(/^BITSTAMP:BTCUSD\/\(FRED:WM2NS\+.*GBPUSD\)$/);
    expect(['CBOE:VX1!', 'CBOE:VX2!', 'CBOE:VX3!'].map(outsideSymbol)).toEqual(['VX1.CBOE', 'VX2.CBOE', null]);
    expect(['GPW:WIG_BANKI', 'GPW:CCC', 'BINANCE:MELANIAUSDT.P', 'GATE:BTCUSDT.3L', 'AMEX:EPOL', 'TVC:TNX', 'DJCFD:DJT', 'TVC:US02Y', 'FRED:FEDFUNDS', 'FRED:M2SL', 'ECONOMICS:USCBBS', 'CRYPTOCAP:TOTAL3', 'CRYPTOCAP:BTC.D', 'CRYPTOCAP:MEME.C', 'FX:EURUSD'].map(outsideSymbol)).toEqual(['WIG-BANKI.WA', 'MDV.WA', 'MELANIA.GATE', 'BTC3L.GATE', 'EPOL.YF', 'US10Y.CNBC', 'DJT.YF', 'US02Y.CNBC', 'FEDFUNDS.FED', 'M2SL.FRED', 'WALCL.FRED', 'TOTAL3.CAP', 'BTC.D.CAP', null, null]);
  });
  it('tells tickers from sections, labels and spacers', () => {
    expect(tickersOf('###Banks')).toEqual([]);
    expect(tickersOf('BUY NOW')).toEqual([]);
    expect(tickersOf('SIMULATED:EMPTY')).toEqual([]);
    expect(tickersOf('NASDAQ:AAPL/AMEX:SPY')).toEqual(['NASDAQ:AAPL', 'AMEX:SPY']);
    expect(visible('\u2064CRT \u{1F468}\u200D\u{1F4BB}')).toBe('CRT \u{1F468}\u200D\u{1F4BB}');
  });

  const setup = () => {
    const store = new Store(':memory:');
    const app = buildApp(new SimBroker(), store, { mode: 'sim', maxOrderUsd: 1000 });
    const call = async (method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
      const r = await app.inject({ method, url: `/api${url}`, headers, payload });
      return { status: r.statusCode, body: r.json() };
    };
    return { store, call };
  };
  const data = (symbols: string[], red = ['NASDAQ:AAPL', 'FRED:UNRATE']) => ({
    format: 'etoro-trading-watchlists-1',
    lists: [{ key: '7', type: 'custom', name: '☀️PREMARKET', symbols }, { key: '8', type: 'custom', name: 'Other', symbols: ['NYSE:KO'] }, { key: 'red', type: 'colored', name: '', color: 'red', symbols: red }],
  });

  it('imports lists with sections and flags, and updates them', async () => {
    const { store, call } = setup();
    const first = data(['###⁤US', 'NASDAQ:AAPL', 'AMEX:SPY/NASDAQ:AAPL', 'FRED:UNRATE', '###Coins', 'BINANCE:BTCUSDT', 'SIMULATED:EMPTY', 'BUY NOW']);
    const preview = (await call('POST', '/import/watchlists', { data: first })).body;
    expect(preview).toEqual({
      lists: [{ key: '7', name: '☀️PREMARKET', items: 6, sections: 2, missing: 1, exists: false }, { key: '8', name: 'Other', items: 1, sections: 0, missing: 0, exists: false }], flags: 2,
    });
    expect(store.lists()).toHaveLength(1);

    await call('POST', '/import/watchlists', { data: first, keys: ['7'] });
    expect(store.lists().map((l) => l.name)).toEqual(['Watchlist', '☀️PREMARKET']);
    const { id } = store.lists()[1];
    const items = (await call('GET', `/lists/${id}`)).body;
    expect(items).toEqual([{ section: 'US' }, { symbol: 'AAPL' }, { symbol: 'SPY/AAPL' }, { tv: 'FRED:UNRATE' }, { section: 'Coins' }, { symbol: 'BTC' }, { tv: '' }, { tv: 'BUY NOW' }]);
    expect(store.flags()).toEqual({ AAPL: 'red', 'tv:FRED:UNRATE': 'red' });
    expect(store.instruments().map((i) => i.symbol)).toEqual(['AAPL', 'SPY/AAPL', 'BTC']);

    // Folding is kept, and so is a flag given in this app
    await call('PUT', `/lists/${id}`, items.map((i: any) => (i.section === 'US' ? { ...i, folded: true } : i)));
    await call('PUT', '/flags', { key: 'BTC', color: 'blue' });
    await call('POST', '/import/watchlists', { data: data(['###US', 'NASDAQ:MSFT'], ['NASDAQ:MSFT']), keys: ['7'] });
    expect(store.listItems(id)).toEqual([{ section: 'US', folded: true }, { symbol: 'MSFT' }]);
    expect(store.flags()).toEqual({ BTC: 'blue', MSFT: 'red' });
  });

  it('gives the prices of a list and of other symbols', async () => {
    const { store, call } = setup();
    await call('POST', '/import/watchlists', { data: data(['NASDAQ:AAPL', 'AMEX:SPY/NASDAQ:AAPL', 'FRED:UNRATE']), keys: ['7'] });
    const { body } = await call('GET', `/quotes?list=${store.lists()[1].id}&symbols=KO,NOPE`);
    expect(body.map((q: any) => q.symbol).sort()).toEqual(['AAPL', 'KO', 'SPY/AAPL']);
    for (const q of body) expect(q.last, q.symbol).toBeGreaterThan(0);
  });

  it('checks changes to lists', async () => {
    const { store, call } = setup();
    const { id } = store.lists()[0];
    expect((await call('DELETE', `/lists/${id}`)).body.error).toMatch(/last watchlist/);
    expect((await call('PUT', `/lists/${id}`, [{ symbol: 'NOPE' }])).status).toBe(400);
    expect((await call('PUT', `/lists/${id}`, [{ section: 'A', symbol: 'AAPL' }])).status).toBe(400);
    expect((await call('GET', '/lists/none')).status).toBe(404);
    const { lists } = (await call('POST', '/lists', { name: 'Mine' })).body;
    expect((await call('PATCH', `/lists/${lists[1].id}`, { name: 'Yours' })).body.lists[1].name).toBe('Yours');
    expect((await call('DELETE', `/lists/${id}`)).body.lists).toHaveLength(1);
  });

  it('keeps favourites in the order they were chosen, also after another import', async () => {
    const { store, call } = setup();
    await call('POST', '/import/watchlists', { data: data(['NASDAQ:AAPL']), keys: ['7', '8'] });
    const [own, pre, other] = store.lists().map((l) => l.id);
    for (const id of [other, pre, own, other]) await call('PATCH', `/lists/${id}`, { favorite: true });
    const places = () => store.lists().map((l) => l.favorite);
    expect(places()).toEqual([3, 2, 1]);
    await call('POST', '/import/watchlists', { data: data(['NYSE:KO']), keys: ['7'] });
    const { lists } = (await call('PATCH', `/lists/${own}`, { favorite: false })).body;
    expect(lists.map((l: any) => l.favorite)).toEqual([null, 2, 1]);
    expect(lists[0].name).toBe('Watchlist');
  });

  it('moves tickers, and sections with what is in them', () => {
    const items = [{ symbol: 'X' }, { section: 'A' }, { symbol: 'Y' }, { symbol: 'Z' }, { section: 'B' }, { symbol: 'W' }];
    const order = (from: number, to: number) => moveItem(items, from, to).map((i) => i.section ?? i.symbol).join('');
    expect(order(0, 3)).toBe('AYXZBW');
    expect(order(5, 0)).toBe('WXAYZB');
    expect(order(2, 6)).toBe('XAZBWY');
    expect(order(1, 6)).toBe('XBWAYZ');
    expect(order(4, 1)).toBe('XBWAYZ');
    expect(moveItem(items, 2, 3)).toBe(items);
    expect(moveItem(items, 1, 4)).toBe(items);
  });

  it('puts the emoji or the first letters on the button of a list', () => {
    expect(['☀️PREMARKET', '🇦🇷DEGIRO', '🖥Crypto', '👨‍💻Work', '📉 CRASH', 'Other', '10 best'].map(badge)).toEqual(['☀️', '🇦🇷', '🖥️', '👨‍💻', '📉️', 'Ot', '10']);
  });

  it('puts a new ticker behind the open one, once in a section', () => {
    const items = [{ section: 'A' }, { symbol: 'X' }, { section: 'B' }];
    expect(withTicker(items, 'Y', 'X')).toEqual([{ section: 'A' }, { symbol: 'X' }, { symbol: 'Y' }, { section: 'B' }]);
    expect(withTicker(items, 'Y', null).at(-1)).toEqual({ symbol: 'Y' });
    expect(withTicker(items, 'X', 'X')).toBe(items);
    // At the end it is in the other section
    expect(withTicker(items, 'X', null)).toEqual([...items, { symbol: 'X' }]);
    // Behind the one that was clicked, if the open one is in two sections
    const twice = [...items, { symbol: 'X' }];
    expect(withTicker(twice, 'Y', 'X', twice[3])).toEqual([...twice, { symbol: 'Y' }]);
  });

  it('puts tickers below the row that was clicked, in the order they were added', () => {
    const items = [{ symbol: 'X' }, { section: 'A', folded: true }, { symbol: 'Y' }, {}, { section: 'B' }];
    const one = withTickerBelow(items, 'P', [items[0]]);
    expect(one.slice(0, 3)).toEqual([{ symbol: 'X' }, { symbol: 'P' }, items[1]]);
    expect(withTickerBelow(one, 'Q', [items[0], one[1]]).slice(0, 3)).toEqual([{ symbol: 'X' }, { symbol: 'P' }, { symbol: 'Q' }]);
    expect(withTickerBelow(items, 'P', [items[1]]).slice(1, 3)).toEqual([{ section: 'A', folded: false }, { symbol: 'P' }]);
    expect(withTickerBelow(items, 'P', [items[3]])[4]).toEqual({ symbol: 'P' });
    expect(withTickerBelow(items, 'P', [items[4]]).at(-1)).toEqual({ symbol: 'P' });
    expect(withTickerBelow(items, 'Y', [items[2]])).toBe(items);
    expect(withTickerBelow(items, 'Y', [items[1]])).toBe(items);
    expect(withTickerBelow(items, 'Y', [items[0]])[1]).toEqual({ symbol: 'Y' });
  });
});

it('takes the listing that has a price, when eToro has two', async () => {
  const fetcher = (async (url: string) => new Response(JSON.stringify(url.includes('/rates')
    ? { results: [{ instrumentId: 2, bid: 5, ask: 5 }] }
    : { results: [1, 2].map((instrumentId) => ({ instrumentId, symbol: 'SAP.DE', displayName: 'SAP', type: 'Stocks', exchangeId: 6 })) }))) as unknown as typeof fetch;
  const broker = new EtoroBroker('a', 'u', fetcher);
  expect(await broker.findInstrument('sap.de')).toEqual({ id: 2, symbol: 'SAP.DE', name: 'SAP', market: 'stock' });
  expect((await broker.findMany(['SAP.DE'])).map((i) => i.id)).toEqual([2]);
});

describe('figures of a position', () => {
  const quote = { symbol: 'SPXS', bid: 30.1, ask: 30.12, time: '', delayed: false, last: 30.1, change: null, ext: null, dayStart: { price: 30.61, date: '2026-12-10' } };
  const p = { positionId: '1', symbol: 'SPXS', side: 'buy' as const, openRate: 30.11, amount: 48.99, units: 8.136831, leverage: 5, conversion: 1, opened: '2026-12-11T19:53:01Z' };
  it('are the ones eToro shows', () => {
    const f = figures(p, quote);
    expect([f.change, f.changePercent, f.profit, f.profitPercent, f.value, f.daily].map((n) => n!.toFixed(2))).toEqual(['-0.51', '-1.67', '-0.08', '-0.17', '48.91', '-0.08']);
  });
  it('count the day from the close for older positions, turn around for shorts, and convert the currency', () => {
    const f = figures({ ...p, side: 'sellShort', opened: '2026-12-01T10:00:00Z', units: 10, conversion: 2 }, quote);
    expect(f.daily).toBeCloseTo((30.61 - 30.12) * 20);
    expect(f.profit).toBeCloseTo((30.11 - 30.12) * 20);
    expect(figures(p, undefined).value).toBeNull();
  });
});
