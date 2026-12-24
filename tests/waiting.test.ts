import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../server/app';
import { AutoFill } from '../server/autofill';
import { BrokerError } from '../server/broker';
import { EtoroBroker } from '../server/etoro';
import { barsOf, Dividends, dividendsOf, inFront, OlderPrices, yahooNames } from '../server/older';
import { SimBroker } from '../server/sim';
import { Store } from '../server/store';
import { Trading } from '../server/trading';
import { defaultStyle } from '../shared/drawings';
import type { Candle, OrderRequest, PendingOrder, WaitingOrder } from '../shared/types';

const headers = { host: '127.0.0.1:4100', origin: 'http://127.0.0.1:3000' };
const aapl = { id: 1, symbol: 'AAPL', name: 'Apple', market: 'us' as const };
const order = (extra: Partial<OrderRequest> = {}): OrderRequest => ({ requestId: randomUUID(), symbol: 'AAPL', side: 'buy', triggerRate: 100, amount: 50, ...extra });
const bar = (time: number, close: number): Candle => ({ time, open: close, high: close, low: close, close });

describe('alarm of an order', () => {
  const setup = () => {
    const store = new Store(':memory:');
    const listed: PendingOrder[] = [];
    let status: any = { orderId: '7', state: 'pending', waitsForTrigger: true };
    const sent: any[] = [];
    const broker = {
      account: async () => ({ cash: 1000, invested: 0, copyProfit: 0, orders: [...listed], positions: [] }),
      placeOrder: async (o: OrderRequest) => { sent.push(o); return { orderId: '7' }; }, orderStatus: async () => status, findOrder: async () => null,
      cancelOrder: async () => { listed.length = 0; status = { orderId: '7', state: 'cancelled' }; },
    } as any;
    return { store, listed, sent, trading: new Trading(broker, store, 1000, 1), become: (s: any) => { status = { orderId: '7', ...s }; } };
  };
  const { requestId: _, ...details } = order();

  it('is watched from the fill, if the app was off then', async () => {
    const store = new Store(':memory:');
    let opened = '';
    const broker = {
      account: async () => ({ cash: 1000, invested: 0, copyProfit: 0, orders: [], positions: opened ? [{ positionId: 'p', symbol: 'AAPL', side: order().side, openRate: 100, amount: 100, units: 1, opened }] : [] }),
      placeOrder: async () => ({ orderId: '7' }), orderStatus: async () => ({ orderId: '7', state: 'filled' }), findOrder: async () => null,
    } as any;
    await new Trading(broker, store, 1000, 1).place(order({ alarm: 120 }), aapl);
    opened = new Date(Date.now() - 2000).toISOString();
    await new Trading(broker, store, 1000, 1).account();
    const [alarm] = store.alarms();
    expect(JSON.parse(store.setting('alarms-looked')!)[alarm.id]).toMatchObject({ price: 120, at: Date.parse(opened) });
  });

  it('is set once, when the order is filled', async () => {
    const { store, listed, trading, become } = setup();
    await trading.place(order({ alarm: 120 }), aapl);
    listed.push({ orderId: '7', ...details });
    expect((await trading.account()).orders[0].alarm).toBe(120);
    expect(trading.needsWatching()).toBe(true);
    trading.setAlarm('7', 90);
    expect((await trading.account()).orders[0].alarm).toBe(90);
    expect(store.alarms()).toEqual([]);
    listed.length = 0;
    become({ state: 'filled' });
    await Promise.all([trading.account(), trading.account()]);
    await trading.account();
    expect(store.alarms()).toHaveLength(1);
    expect(store.alarms()[0]).toMatchObject({ symbol: 'AAPL', price: 90, above: false });
    expect(trading.needsWatching()).toBe(false);
  });
  it('can be removed, and only orders of this app can have one', async () => {
    const { listed, trading } = setup();
    await trading.place(order({ alarm: 120 }), aapl);
    listed.push({ orderId: '7', ...details });
    trading.setAlarm('7');
    expect((await trading.account()).orders[0].alarm).toBeUndefined();
    expect(() => trading.setAlarm('8', 5)).toThrow('placed in this app');
  });
  it('goes to the waiting list and back with the order, as the leverage does', async () => {
    const { listed, sent, store, trading } = setup();
    await trading.place(order({ alarm: 120, leverage: 5, stopLoss: 95 }), aapl);
    listed.push({ orderId: '7', ...details, leverage: 5, stopLoss: 95 });
    await trading.account();
    await trading.park('7');
    const [w] = trading.waiting();
    expect(w).toMatchObject({ alarm: 120, leverage: 5, stopLoss: 95 });
    store.saveWaiting({ ...w, auto: true });
    await trading.placeWaiting(w.id, aapl);
    expect(sent[1]).toMatchObject({ alarm: 120, leverage: 5 });
    expect(sent[1]).not.toHaveProperty('auto');
    expect(sent[1]).not.toHaveProperty('market');
  });
});

describe('automatic orders of the waiting list', () => {
  const setup = (extra: Partial<WaitingOrder> = {}) => {
    const store = new Store(':memory:');
    const s = { bid: 110, cash: 1000, now: Date.parse('2026-12-14T15:00:00Z'), stale: 0, refuse: null as BrokerError | null, bars: [] as Candle[], sent: [] as OrderRequest[] };
    const broker = {
      account: async () => ({ cash: s.cash, invested: 0, copyProfit: 0, orders: [], positions: [] }), findOrder: async () => null, orderStatus: async () => null,
      placeOrder: async (o: OrderRequest) => { if (s.refuse) throw s.refuse; s.sent.push(o); return { orderId: String(s.sent.length) }; },
    } as any;
    const trading = new Trading(broker, store, 1000, 1);
    const fill = new AutoFill(trading, store, {
      find: async (symbol) => ({ ...aapl, symbol }), candles: async () => s.bars,
      quotes: async () => [{ symbol: 'AAPL', bid: s.bid, ask: s.bid + 0.1, time: new Date(s.now - s.stale).toISOString(), delayed: false }],
    }, () => s.now);
    trading.addWaiting({ ...order(), auto: true, ...extra } as any);
    const look = async (bid = s.bid, seconds = 10) => { s.bid = bid; s.now += seconds * 1000; await fill.check(); };
    return { store, s, trading, look, news: () => store.corporateEvents().map((e) => e.text) };
  };

  it('are placed once at the market price when the line is touched', async () => {
    const { s, trading, look, news } = setup({ takeProfit: 150 });
    await look(110);
    // A buy pays the ask: 100.05
    await look(99.95);
    expect(s.sent).toEqual([]);
    await look(99.8);
    await look(99);
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({ market: true, amount: 50, triggerRate: 100, takeProfit: 150 });
    expect(trading.waiting()).toEqual([]);
    expect(news()[0]).toContain('placed it at the market price');
  });
  it('of the real account are only placed while the key may trade, and say which account it was', async () => {
    const [messages, own] = [new Store(':memory:'), new Store(':memory:')];
    const s = { ask: 110, now: Date.parse('2026-12-14T15:00:00Z'), allowed: false, sent: 0 };
    const trading = new Trading({ account: async () => ({ cash: 1000, orders: [], positions: [] }), placeOrder: async () => ({ orderId: String(++s.sent) }) } as any, own, 1000, 1, messages);
    const fill = new AutoFill(trading, own, {
      find: async (symbol) => ({ ...aapl, symbol }), candles: async () => [],
      quotes: async () => [{ symbol: 'AAPL', bid: s.ask - 0.1, ask: s.ask, time: new Date(s.now).toISOString(), delayed: false }],
    }, () => s.now, { messages, label: 'Real account: ', allowed: async () => s.allowed });
    const look = async (ask: number) => { s.ask = ask; s.now += 10_000; await fill.check(); };
    trading.addWaiting({ ...order(), auto: true });
    for (const ask of [110, 99]) await look(ask);
    expect([s.sent, own.waiting().length]).toEqual([0, 1]);
    s.allowed = true;
    for (const ask of [110, 99, 98]) await look(ask);
    expect([s.sent, own.waiting().length]).toEqual([1, 0]);
    expect(messages.corporateEvents().map((e) => e.text)).toEqual([expect.stringMatching(/^Real account: AAPL.*placed it at the market price/)]);
    expect(own.corporateEvents()).toEqual([]);
  });
  it('also wait for a price above, and shorts too', async () => {
    const up = setup();
    for (const n of [95, 99, 101]) await up.look(n);
    expect(up.s.sent).toHaveLength(1);
    const short = setup({ side: 'sellShort', stopLoss: 130 });
    for (const n of [95, 99]) await short.look(n);
    expect(short.s.sent).toEqual([]);
    await short.look(100);
    expect(short.s.sent).toHaveLength(1);
  });
  it('leave the others alone', async () => {
    const { s, look } = setup({ auto: undefined });
    for (const n of [110, 90]) await look(n);
    expect(s.sent).toEqual([]);
  });
  it('wait for money, but not at any price', async () => {
    const { s, look, news } = setup();
    s.cash = 20;
    for (const n of [110, 99, 99]) await look(n);
    expect(news()).toHaveLength(1);
    expect(news()[0]).toContain('only $20 is available');
    s.cash = 500;
    await look(103);
    expect(s.sent).toEqual([]);
    await look(100.3);
    expect(s.sent).toHaveLength(1);
  });
  it('are no longer automatic after a refusal', async () => {
    const { s, trading, look, news } = setup();
    s.refuse = new BrokerError('eToro: no.', 400);
    for (const n of [110, 99, 99]) await look(n);
    expect(trading.waiting()).toHaveLength(1);
    expect(trading.waiting()[0].auto).toBeUndefined();
    expect(news()).toHaveLength(1);
    expect(news()[0]).toContain('not filled: eToro: no.');
  });
  it('are not sent twice if no confirmation comes', async () => {
    const { s, trading, look, news } = setup();
    let tries = 0;
    Object.defineProperty(s, 'refuse', { get: () => { tries++; return new BrokerError('timeout', 504, true); } });
    for (const n of [110, 99, 99, 98]) await look(n);
    // Read twice for one order: for the check and for throwing it
    expect(tries).toBe(2);
    expect(trading.waiting()[0].sent).toBe(true);
    expect(news()[0]).toContain('no confirmation arrived');
  });
  it('are not placed past their stop loss', async () => {
    const { s, look, news } = setup({ stopLoss: 95 });
    for (const n of [110, 90]) await look(n);
    expect(s.sent).toEqual([]);
    expect(news()[0]).toContain('no longer automatic');
  });
  it('only tell if the price was reached while the app was off', async () => {
    const { s, look, news } = setup();
    await look(110);
    s.bars = [bar(s.now / 1000 + 600, 98)];
    await look(108, 3600);
    expect(s.sent).toEqual([]);
    expect(news()).toHaveLength(1);
    expect(news()[0]).toContain('while the app was off');
    await look(99);
    expect(s.sent).toHaveLength(1);
    const other = setup();
    await other.look(110);
    other.s.bars = [bar(other.s.now / 1000 + 600, 105)];
    await other.look(108, 3600);
    expect(other.news()).toEqual([]);
  });
  it('wait while the market is closed', async () => {
    const { s, look } = setup();
    await look(110);
    s.stale = 3_600_000;
    await look(90);
    expect(s.sent).toEqual([]);
  });
  it('come back if the broker refuses them later', async () => {
    const store = new Store(':memory:');
    const broker = {
      account: async () => ({ cash: 1, invested: 0, copyProfit: 0, orders: [], positions: [] }),
      placeOrder: async () => ({ orderId: '3' }), orderStatus: async () => ({ orderId: '3', state: 'rejected', message: 'Insufficient funds' }),
    } as any;
    const trading = new Trading(broker, store, 1000, 1);
    trading.addWaiting({ ...order({ alarm: 120 }), auto: true });
    await trading.placeWaiting(trading.waiting()[0].id, aapl, true);
    await Promise.all([trading.account(), trading.account()]);
    expect(trading.waiting()).toHaveLength(1);
    expect(trading.waiting()[0]).toMatchObject({ triggerRate: 100, alarm: 120 });
    expect(trading.waiting()[0].auto).toBeUndefined();
    expect(store.corporateEvents()[0].text).toContain('Insufficient funds');
  });

  it('work with the simulator and through the service', async () => {
    const sim = new SimBroker();
    const before = (await sim.account()).cash;
    await sim.placeOrder(order({ market: true, triggerRate: 1 }), aapl);
    const account = await sim.account();
    expect(account.positions).toHaveLength(1);
    expect(account.cash).toBe(before - 50);
    const app = buildApp(sim, new Store(':memory:'), { mode: 'sim', maxOrderUsd: 1000 });
    const saved = await app.inject({ method: 'POST', url: '/api/waiting', headers, payload: { ...order({ alarm: 3 }), auto: true } });
    expect(saved.statusCode).toBe(200);
    expect((await app.inject({ url: '/api/account', headers })).json().waiting[0]).toMatchObject({ auto: true, alarm: 3 });
    // The page can't ask for market orders
    const placed = await app.inject({ method: 'POST', url: '/api/orders', headers, payload: order({ market: true, triggerRate: 1 }) });
    expect(placed.statusCode).toBe(200);
    expect((await app.inject({ url: '/api/account', headers })).json().orders).toHaveLength(1);
    expect((await app.inject({ url: '/api/leverages?symbol=AAPL&side=buy', headers })).json().options.map((o: any) => o.leverage)).toEqual([1, 2, 5, 10, 20]);
    expect((await app.inject({ method: 'POST', url: '/api/older', headers, payload: { symbol: 'AAPL' } })).statusCode).toBe(400);
  });
});

describe('eToro', () => {
  const fake = (answer: (url: string) => unknown) => {
    const calls: { url: string; body: any }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => { calls.push({ url, body: init.body ? JSON.parse(init.body as string) : null }); return new Response(JSON.stringify(answer(url))); }) as any;
    return { calls, broker: new EtoroBroker('a', 'b', fetcher), real: new EtoroBroker('a', 'b', fetcher, 1, 'real') };
  };
  it('gets market orders without a trigger price, and nothing that only the app knows', async () => {
    const { calls, broker, real } = fake(() => ({ orderId: 5 }));
    await broker.placeOrder(order({ market: true, alarm: 120, stopLoss: 90 }), aapl);
    expect(calls[0].body).toEqual({ action: 'open', transaction: 'buy', instrumentId: 1, orderType: 'mkt', leverage: 1, amount: 50, orderCurrency: 'usd', stopLossRate: 90, stopLossType: 'fixed' });
    // The same for the real account, at its own address
    await real.placeOrder(order({ market: true, alarm: 120, stopLoss: 90 }), aapl);
    expect(calls[1].body).toEqual(calls[0].body);
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(['/api/v2/trading/execution/demo/orders', '/api/v2/trading/execution/orders']);
  });
  it('gives the time of prices in UTC, also where eToro leaves out the zone', async () => {
    const { broker } = fake(() => ({ results: [{ instrumentId: 1, bid: 1, ask: 2, date: '2026-12-14T20:42:02.53' }] }));
    expect(Date.parse((await broker.quotes([aapl]))[0].time)).toBe(Date.UTC(2026, 11, 14, 20, 42, 2, 530));
  });
  it('says which leverages it allows', async () => {
    const { broker } = fake(() => ({ eligibilities: [{ instrumentId: 1, leverageConfigs: [
      { direction: 'long', leverageValues: [5, 2], minPositionAmount: 10, maxStopLossPercentage: 50 }, { direction: 'long', leverageValues: [1], minPositionAmount: 10, maxStopLossPercentage: 100 },
      { direction: 'short', leverageValues: [1], minPositionAmount: 20, maxStopLossPercentage: 50 }] }] }));
    expect(await broker.leverages(aapl)).toEqual({
      buy: [{ leverage: 1, minAmount: 10, maxLoss: 1 }, { leverage: 2, minAmount: 10, maxLoss: 0.5 }, { leverage: 5, minAmount: 10, maxLoss: 0.5 }], sellShort: [{ leverage: 1, minAmount: 20, maxLoss: 0.5 }],
    });
  });
  it('finds a market order whose confirmation was lost', async () => {
    const now = new Date().toISOString();
    const { broker } = fake((url) => (url.includes('portfolio')
      ? { clientPortfolio: { positions: [{ instrumentID: 1, isBuy: true, amount: 50, orderID: 8, openDateTime: '2020-01-01T00:00:00Z' }, { instrumentID: 1, isBuy: true, amount: 49.97, orderID: 9, openDateTime: now }] } }
      : { results: [{ instrumentId: 1, symbol: 'AAPL' }] }));
    expect(await broker.findOrder(order({ market: true }), Date.now(), () => false)).toBe('9');
    expect(await broker.findOrder(order({ market: true }), Date.now(), (id) => id === '9')).toBeNull();
  });
});

describe('older prices', () => {
  const DAY = 86_400;
  const start = Date.parse('2024-01-01T00:00Z') / 1000;
  const days = (from: number, to: number, times = 1) => Array.from({ length: to - from }, (_, i) => bar(start + (from + i) * DAY, (100 + from + i) * times));
  const yahoo = (bars: Candle[], shift = 14.5 * 3600, extra = {}) => ({ chart: { result: [{
    meta: { gmtoffset: -18000 }, timestamp: bars.map((b) => b.time + shift), ...extra,
    indicators: { quote: [{ open: bars.map((b) => b.open), high: bars.map((b) => b.high), low: bars.map((b) => b.low), close: bars.map((b) => b.close), volume: bars.map(() => 5) }] } }] } });

  it('have their own names at Yahoo', () => {
    const i = (symbol: string, market: 'us' | 'stock' | 'always') => yahooNames({ id: 1, symbol, name: '', market });
    expect([i('BRK.B', 'us'), i('SPX500', 'always'), i('EURUSD', 'always'), i('BTC', 'always'), i('VIX.DEC26', 'always')]).toEqual([['BRK-B'], ['^GSPC'], ['EURUSD=X', 'EURUSD-USD'], ['BTC-USD'], []]);
  });
  it('come before those of the broker, fitted to a split that only one of them counts', () => {
    expect(inFront(days(5, 10), days(0, 10), 'OneDay')).toEqual(days(0, 10));
    expect(inFront(days(5, 10, 0.1), days(0, 10), 'OneDay')[0].close).toBeCloseTo(10);
    // Something else, or a gap in between
    const other = days(0, 10).map((c, n) => ({ ...c, close: n % 2 ? 1 : 900 }));
    expect(inFront(days(5, 10), other, 'OneDay')).toHaveLength(5);
    expect(inFront(days(50, 60), days(0, 10), 'OneDay')).toHaveLength(10);
  });
  it('are added when asked for, and shown only with the whole chart', async () => {
    const store = new Store(':memory:');
    store.addInstrument(aapl);
    const asked: string[] = [];
    const fetcher = (async (url: string) => { asked.push(url); return new Response(JSON.stringify(yahoo(/1d/.test(url) ? days(0, 400) : [], undefined))); }) as any;
    const broker = { candles: async (_: unknown, interval: string, count: number) => (interval === 'OneDay' ? days(300, 400).slice(-count) : []) };
    const older = new OlderPrices(store, broker, fetcher);
    expect(await older.candles(aapl, 'OneDay', 1000)).toHaveLength(100);
    expect(await older.add(aapl)).toEqual({ bars: 300, from: '2024-01-01' });
    expect(older.ids()).toEqual(new Set([1]));
    const all = await older.candles(aapl, 'OneDay', 1000);
    expect(all).toHaveLength(400);
    expect(all[0]).toMatchObject({ time: start, close: 100 });
    expect(await older.candles(aapl, 'OneDay', 10)).toHaveLength(10);
    // Known after a restart too, but not part of the backups
    expect(await new OlderPrices(store, broker, fetcher).candles(aapl, 'OneDay', 1000)).toHaveLength(400);
    expect(Object.keys(store.dump().tables)).not.toContain('older_candles');
    expect(JSON.stringify(store.dump())).not.toContain('older-prices');
    store.restore(store.dump());
    expect(store.olderCandles(1, 'OneDay')).toHaveLength(400);
  });
  it('are refused if they belong to something else', async () => {
    const store = new Store(':memory:');
    const older = new OlderPrices(store, { candles: async () => days(300, 400) }, (async () => new Response(JSON.stringify(yahoo(days(0, 400, 1.2))))) as any);
    await expect(older.add(aapl)).rejects.toThrow('no prices that match');
    await expect(older.add({ ...aapl, id: -1 })).rejects.toThrow('only for what is on eToro');
    expect(older.ids().size).toBe(0);
  });
  it('dividends lower the prices before them', async () => {
    const bars = days(0, 3);
    const body = yahoo(bars, undefined, { events: { dividends: { a: { amount: 10.1, date: bars[2].time + 14.5 * 3600 } } } });
    expect(dividendsOf(body.chart.result[0])).toEqual([{ time: bars[2].time, factor: 0.9 }]);
    expect(barsOf(body.chart.result[0], 'OneDay').map((b) => b.time)).toEqual(bars.map((b) => b.time));
    let asked = 0;
    const dividends = new Dividends((async () => { asked++; return new Response(JSON.stringify(body)); }) as any);
    await dividends.get(aapl);
    await dividends.get(aapl);
    expect(asked).toBe(1);
  });
});

it('a bars pattern remembers where it was copied', async () => {
  const app = buildApp(new SimBroker(), new Store(':memory:'), { mode: 'sim', maxOrderUsd: 1000 });
  const d = { id: randomUUID(), symbol: 'AAPL', groupId: 'default', type: 'bars', points: [{ time: 1, price: 2 }, { time: 3, price: 2 }], bars: [[1, 2, 1, 2]], style: defaultStyle('bars'), upTo: 'OneDay', source: { symbol: 'BTC', interval: 'OneHour', from: 1, to: 2 } };
  const groups = (await app.inject({ url: '/api/state', headers })).json().groups;
  d.groupId = groups.find((g: any) => g.name === 'General').id;
  expect((await app.inject({ method: 'PUT', url: '/api/drawings', headers, payload: d })).statusCode).toBe(200);
  expect((await app.inject({ url: '/api/drawings?symbol=AAPL', headers })).json()[0].source).toEqual(d.source);
});
