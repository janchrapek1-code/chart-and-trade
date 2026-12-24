import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';
import { Alarms } from '../server/alarms';
import { buildApp, withoutTitle } from '../server/app';
import { BrokerError } from '../server/broker';
import { EtoroBroker } from '../server/etoro';
import { EtoroAlerts } from '../server/etoroAlerts';
import { loadCandles } from '../server/candles';
import { Market } from '../server/market';
import { SimBroker, simPrice, type SimState } from '../server/sim';
import { Store } from '../server/store';
import { Trading } from '../server/trading';
import { zacksRank } from '../server/zacks';
import { History } from '../server/history';
import { Logos } from '../server/logos';
import { DayOpens, sessionOpens } from '../server/opens';
import { yahooOpens } from '../server/yahoo';
import { closedSummary, marginForStop, stopForMargin, summary } from '../shared/positions';
import { defaultStyle } from '../shared/drawings';
import type { Candle, OrderRequest } from '../shared/types';

const headers = { host: '127.0.0.1:4100', origin: 'http://127.0.0.1:3000' };
const aapl = { id: 1, symbol: 'AAPL', name: 'Apple' };
const order = (extra: Partial<OrderRequest> = {}): OrderRequest =>
  ({ requestId: randomUUID(), symbol: 'AAPL', side: 'buy', triggerRate: 100, amount: 50, ...extra });

describe('local service', () => {
  const setup = () => {
    const store = new Store(':memory:');
    return { store, app: buildApp(new SimBroker(), store, { mode: 'sim', maxOrderUsd: 1000 }) };
  };

  it('refuses other websites, missing origins on changes, and foreign host names', async () => {
    const { app } = setup();
    const url = '/api/orders';
    for (const h of [{ ...headers, origin: 'https://evil.example' }, { host: headers.host }, { ...headers, host: 'evil.example:4100' }]) {
      expect((await app.inject({ method: 'POST', url, headers: h, payload: order() })).statusCode).toBe(403);
    }
    expect((await app.inject({ method: 'OPTIONS', url, headers })).statusCode).toBe(204);
  });

  it('places, lists and cancels an order, once per request id', async () => {
    const { app } = setup();
    const payload = order({ triggerRate: 1 });
    const first = await app.inject({ method: 'POST', url: '/api/orders', headers, payload });
    const again = await app.inject({ method: 'POST', url: '/api/orders', headers, payload });
    expect(first.statusCode).toBe(200);
    expect(again.json()).toEqual(first.json());
    const list = async () => (await app.inject({ url: '/api/account', headers })).json().orders;
    expect(await list()).toHaveLength(1);
    expect((await app.inject({ method: 'DELETE', url: `/api/orders/${first.json().orderId}`, headers })).statusCode).toBe(200);
    expect(await list()).toHaveLength(0);
  });

  it('tells eToro\u2019s type of tickers for the filters, and keeps it', async () => {
    const { app, store } = setup();
    const get = async () => (await app.inject({ url: '/api/types?symbols=AAPL,AAPL,NOPE', headers })).json();
    const first = await get();
    expect(first.AAPL).toBeTruthy();
    expect(first.NOPE).toBe('');
    expect(JSON.parse(store.setting('asset-types')!)).toEqual(first);
    expect(await get()).toEqual(first);
  });

  it('keeps deposits and withdrawals entered by hand, and refuses nonsense', async () => {
    const { app, store } = setup();
    const put = (payload: object, h: Record<string, string> = headers) => app.inject({ method: 'PUT', url: '/api/transfers', headers: h, payload });
    const first = await put({ time: '2024-03-05', kind: 'deposit', amount: 1000, currency: 'USD', note: ' card ' });
    expect(first.statusCode).toBe(200);
    const [t] = first.json().list;
    expect(t).toMatchObject({ kind: 'deposit', amount: 1000, usd: 1000, usedRate: 1, note: 'card', source: 'manual' });
    const second = await put({ time: '2025-01-02', kind: 'withdrawal', amount: 50, currency: 'EUR', rate: 1.1 });
    expect(second.json().list.map((x: { usd: number }) => x.usd)).toEqual([55, 1000]);
    expect((await put({ id: t.id, time: '2024-03-05', kind: 'deposit', amount: 1200, currency: 'USD' })).json().list[1].amount).toBe(1200);
    for (const bad of [{ time: '5.3.2024', kind: 'deposit', amount: 1, currency: 'USD' }, { time: '2024-03-05', kind: 'deposit', amount: -1, currency: 'USD' },
      { time: '2024-03-05', kind: 'gift', amount: 1, currency: 'USD' }, { time: '2024-03-05', kind: 'deposit', amount: 1, currency: 'usd' }]) {
      expect((await put(bad)).statusCode).toBe(400);
    }
    expect((await put({ id: 'gone', time: '2024-03-05', kind: 'deposit', amount: 1, currency: 'USD' })).statusCode).toBe(404);
    expect((await put({ time: '2024-03-05', kind: 'deposit', amount: 1, currency: 'USD' }, { ...headers, 'x-account': 'real' })).statusCode).toBe(409);
    expect((await app.inject({ method: 'DELETE', url: `/api/transfers/${t.id}`, headers })).json().list).toHaveLength(1);
    expect(store.transfers()).toHaveLength(1);
  });

  it('enforces the order limit on the server too', async () => {
    const { app } = setup();
    const res = await app.inject({ method: 'POST', url: '/api/orders', headers, payload: order({ amount: 5000 }) });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(/limit/);
  });

  it('keeps drawings per symbol, hides groups, and deletes only a group that no ticker draws in', async () => {
    const { app } = setup();
    const groups = (await app.inject({ method: 'POST', url: '/api/groups', headers, payload: { name: 'Support', symbol: 'AAPL' } })).json().groups;
    const groupId = groups.find((g: { name: string }) => g.name === 'Support').id;
    const drawing = { id: randomUUID(), symbol: 'AAPL', groupId, type: 'hline', points: [{ time: 1, price: 2 }], style: { ...defaultStyle('hline'), opacity: 30 }, upTo: 'OneHour', text: 'Support' };
    expect((await app.inject({ method: 'PUT', url: '/api/drawings', headers, payload: drawing })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: '/api/drawings', headers, payload: { ...drawing, groupId: 'orders' } })).statusCode).toBe(400);
    for (const wrong of [{ groupId: 'waiting' }, { points: [] }, { type: 'fib', points: [{ time: 1, price: 2 }, { time: 2, price: 3 }] }, { upTo: 'OneYear' }, { bars: [[1, 1, 1, 1]] }]) {
      expect((await app.inject({ method: 'PUT', url: '/api/drawings', headers, payload: { ...drawing, ...wrong } })).statusCode).toBe(400);
    }
    const list = async (s: string) => (await app.inject({ url: `/api/drawings?symbol=${s}`, headers })).json();
    expect(await list('AAPL')).toEqual([drawing]);
    expect(await list('BTC')).toEqual([]);
    // A group is of one ticker
    expect((await app.inject({ method: 'PUT', url: '/api/drawings', headers, payload: { ...drawing, id: randomUUID(), symbol: 'MSFT' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/groups', headers, payload: { name: 'Support' } })).statusCode).toBe(400);
    // A Fib retracement keeps its settings
    const fib = { ...drawing, id: randomUUID(), symbol: 'MSFT', groupId: 'general', type: 'fib', points: [{ time: 1, price: 2 }, { time: 60, price: 3 }], text: undefined,
      style: { ...defaultStyle('fib'), extendLeft: true, reverse: true, percents: true, trendColor: '#2962ff', trendStyle: 'dotted' } };
    expect((await app.inject({ method: 'PUT', url: '/api/drawings', headers, payload: fib })).statusCode).toBe(200);
    expect((await list('MSFT'))[0].style).toEqual(fib.style);
    const hidden = (await app.inject({ method: 'PATCH', url: `/api/groups/${groupId}`, headers, payload: { visible: false } })).json();
    expect(hidden.groups.find((g: { id: string }) => g.id === groupId).visible).toBe(false);
    const ordered = (await app.inject({ method: 'PUT', url: '/api/group-order', headers, payload: [groupId, 'general'] })).json();
    expect(ordered.groups.map((g: { id: string }) => g.id).slice(0, 2)).toEqual([groupId, 'general']);
    expect((await app.inject({ method: 'PUT', url: '/api/group-order', headers, payload: ['stops'] })).statusCode).toBe(400);
    const drop = async () => (await app.inject({ method: 'DELETE', url: `/api/groups/${groupId}`, headers })).json().groups.some((g: { id: string }) => g.id === groupId);
    // A group with drawings stays
    expect(await drop()).toBe(true);
    expect(await list('AAPL')).toEqual([drawing]);
    await app.inject({ method: 'DELETE', url: `/api/drawings/${drawing.id}`, headers });
    await app.inject({ method: 'DELETE', url: `/api/drawings/${fib.id}`, headers });
    expect(await drop()).toBe(false);
    // Undoing gives it back with the same number
    const back = (await app.inject({ method: 'POST', url: '/api/groups', headers, payload: { name: 'Support', id: groupId, symbol: 'AAPL' } })).json();
    expect(back.groups.filter((g: { id: string }) => g.id === groupId)).toHaveLength(1);
    expect((await app.inject({ method: 'DELETE', url: '/api/groups/general', headers })).statusCode).toBe(400);
  });

  it('gives each ticker its own of the groups that were of all, and drops the empty ones', () => {
    const store = new Store(':memory:');
    store.addGroup('levels-old', 'Targets');
    store.addGroup('empty', 'Empty');
    const line = (symbol: string) => ({ id: randomUUID(), symbol, groupId: 'levels-old', type: 'hline' as const, points: [{ time: 1, price: 2 }], style: defaultStyle('hline'), upTo: 'OneDay' as const });
    store.saveDrawing(line('AAPL'));
    store.saveDrawing(line('BTC'));
    store.splitGroups();
    const own = store.groups().filter((g) => g.name === 'Targets');
    expect(own.map((g) => g.symbol).sort()).toEqual(['AAPL', 'BTC']);
    for (const g of own) expect(store.drawings(g.symbol!)[0].groupId).toBe(g.id);
    expect(store.groups().some((g) => g.name === 'Empty')).toBe(false);
    expect(store.unsplitGroups()).toEqual([]);
  });
});

describe('TradingView symbols', () => {
  it('saves, rejects nonsense, and resets', async () => {
    const app = buildApp(new SimBroker(), new Store(':memory:'), { mode: 'sim', maxOrderUsd: 1000 });
    const put = (tvSymbol: string) => app.inject({ method: 'PUT', url: '/api/tv-symbols', headers, payload: { symbol: 'GOLD', tvSymbol } });
    expect((await put('oanda:xauusd')).json().tvSymbols).toEqual({ GOLD: 'OANDA:XAUUSD' });
    expect((await put('https://x.example/')).statusCode).toBe(400);
    expect((await put('')).json().tvSymbols).toEqual({});
  });
});

describe('simulator', () => {
  it('fills an order only once the price touches the line, then honours the stop loss', async () => {
    let t = 1_800_000_000;
    const sim = new SimBroker(() => t);
    const start = simPrice(1, t);
    const trigger = Number((start * 0.98).toFixed(2));
    await sim.placeOrder(order({ triggerRate: trigger, stopLoss: Number((start * 0.95).toFixed(2)) }), aapl);
    expect((await sim.account()).orders).toHaveLength(1);
    const until = async (done: () => Promise<boolean>) => { for (let i = 0; i < 200_000 && !(await done()); i++) t += 600; };
    await until(async () => (await sim.account()).positions.length === 1);
    expect((await sim.account()).positions[0].openRate).toBeLessThanOrEqual(trigger);
    await until(async () => (await sim.account()).positions.length === 0);
    expect((await sim.account()).cash).toBeLessThan(100_000);
  });

  it('opens a leveraged position worth amount × leverage, which can take margin', async () => {
    let t = 1_800_000_000;
    const sim = new SimBroker(() => t);
    const start = simPrice(1, t);
    await sim.placeOrder(order({ triggerRate: Number((start * 0.9999).toFixed(2)), amount: 100, leverage: 5 }), aapl);
    for (let i = 0; i < 200_000 && !(await sim.account()).positions.length; i++) t += 600;
    const [p] = (await sim.account()).positions;
    expect(p.leverage).toBe(5);
    expect(p.units * p.openRate).toBeCloseTo(500, 6);
    await sim.editPosition(p.positionId, { stopLoss: stopForMargin(p, 10, 4) });
    expect((await sim.account()).positions[0].addedMargin).toBeCloseTo(10, 1);
  });

  it('moves cash into a short position when its stop loss goes past half of the amount, and back when it comes closer', async () => {
    let t = 1_800_000_000;
    const sim = new SimBroker(() => t);
    const start = simPrice(1, t);
    await sim.placeOrder(order({ side: 'sellShort', triggerRate: Number((start * 1.0001).toFixed(2)), amount: 100 }), aapl);
    for (let i = 0; i < 200_000 && !(await sim.account()).positions.length; i++) t += 600;
    const [p] = (await sim.account()).positions;
    const cash = (await sim.account()).cash;
    await sim.editPosition(p.positionId, { stopLoss: stopForMargin(p, 20, 4) });
    const [wider] = (await sim.account()).positions;
    expect(wider.addedMargin).toBeCloseTo(20, 1);
    expect(wider.amount).toBeCloseTo(100 + wider.addedMargin!, 6);
    expect((await sim.account()).cash).toBeCloseTo(cash - wider.addedMargin!, 6);
    await sim.editPosition(p.positionId, { stopLoss: stopForMargin(wider, 0, 4) });
    const [closer] = (await sim.account()).positions;
    expect(closer.addedMargin).toBeUndefined();
    expect(closer.amount).toBeCloseTo(100, 6);
    expect((await sim.account()).cash).toBeCloseTo(cash, 6);
  });
});

describe('margin and stop loss', () => {
  const base = { openRate: 100, units: 5, conversion: 1, amount: 100, leverage: 5 };
  it('allows a loss of half the amount with leverage, the whole amount for a buy without; margin is the loss beyond that', () => {
    expect(stopForMargin({ ...base, side: 'buy' }, 0, 2)).toBe(90);
    expect(stopForMargin({ ...base, side: 'buy' }, 20, 2)).toBe(86);
    expect(stopForMargin({ ...base, side: 'sellShort' }, 20, 2)).toBe(114);
    expect(stopForMargin({ ...base, side: 'buy', leverage: 1, units: 1 }, 0, 2)).toBeCloseTo(0, 9);
    expect(marginForStop({ ...base, side: 'buy' }, 86)).toBeCloseTo(20, 9);
    expect(marginForStop({ ...base, side: 'buy' }, 95)).toBe(0);
    // The amount includes margin added before: it doesn't count towards the free part
    expect(stopForMargin({ ...base, side: 'buy', amount: 130, addedMargin: 30 }, 10, 2)).toBe(88);
  });

  it('rounds towards the open price, so no more is taken than asked for', () => {
    expect(stopForMargin({ ...base, side: 'buy', units: 3 }, 1, 2)).toBe(83);
    expect(stopForMargin({ ...base, side: 'buy', units: 7 }, 1, 2)).toBe(92.72);
    expect(stopForMargin({ ...base, side: 'sellShort', units: 7 }, 1, 2)).toBe(107.28);
  });
});

describe('ticker search', () => {
  it('finds simulated instruments by symbol or name, symbol matches first', async () => {
    const app = buildApp(new SimBroker(), new Store(':memory:'), { mode: 'sim', maxOrderUsd: 1000 });
    const search = async (q: string) => (await app.inject({ url: `/api/search?q=${q}`, headers })).json().map((r: { symbol: string }) => r.symbol);
    expect(await search('tesla')).toEqual(['TSLA']);
    expect((await search('s'))[0]).toMatch(/^S/);
    expect(await search('zzz')).toEqual([]);
    expect((await search('')).length).toBeGreaterThan(10);
  });

  it("uses eToro's search in demo mode, and doesn't call it for an empty text", async () => {
    const urls: string[] = [];
    const broker = new EtoroBroker('a', 'u', (async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ results: [{ instrumentId: 5, symbol: 'KO', displayName: 'Coca-Cola', type: 'Stocks' }] }));
    }) as unknown as typeof fetch);
    expect(await broker.search('')).toEqual([]);
    expect(await broker.search('coca & co')).toEqual([{ id: 5, symbol: 'KO', name: 'Coca-Cola', type: 'Stocks' }]);
    expect(urls).toEqual(['https://public-api.etoro.com/api/v2/market-data/instruments/search?query=coca%20%26%20co&limit=50']);
  });
});

describe('simulator restart', () => {
  it('continues with the same cash, orders and positions', async () => {
    let t = 1_800_000_000;
    let file = '';
    const start = () => new SimBroker(() => t, file ? (JSON.parse(file) as SimState) : null, (s) => { file = JSON.stringify(s); });
    const first = start();
    await first.placeOrder(order({ triggerRate: simPrice(1, t) }), aapl);
    for (let i = 0; i < 100_000 && !(await first.account()).positions.length; i++) t += 10;
    const waiting = order({ triggerRate: 1 });
    const { orderId } = await first.placeOrder(waiting, aapl);
    const before = await first.account();
    expect([before.orders.length, before.positions.length]).toEqual([1, 1]);
    const second = start();
    expect(await second.account()).toEqual(before);
    expect(await second.placeOrder(waiting, aapl)).toEqual({ orderId });
    expect((await second.placeOrder(order({ triggerRate: 1 }), aapl)).orderId).not.toBe(orderId);
    await second.cancelOrder(orderId);
    await second.closePosition(before.positions[0].positionId);
    expect((await start().account()).positions).toEqual([]);
  });
});

describe('closing a position', () => {
  it.each(['buy', 'sellShort'] as const)('closes a %s once, at the quoted price, and returns the money', async (side) => {
    let t = 1_800_000_000;
    const sim = new SimBroker(() => t);
    const app = buildApp(sim, new Store(':memory:'), { mode: 'sim', maxOrderUsd: 1000 });
    await sim.placeOrder(order({ side, triggerRate: simPrice(1, t) }), aapl);
    for (let i = 0; i < 100_000 && !(await sim.account()).positions.length; i++) t += 10;
    const [p] = (await sim.account()).positions;
    t += 3600;
    const [q] = await sim.quotes([aapl]);
    const expected = (side === 'buy' ? q.bid - p.openRate : p.openRate - q.ask) * p.units;
    const close = () => app.inject({ method: 'DELETE', url: `/api/positions/${p.positionId}`, headers });
    const res = await close();
    expect(res.json()).toMatchObject({ symbol: 'AAPL', closeRate: side === 'buy' ? q.bid : q.ask });
    expect(res.json().profit).toBeCloseTo(expected, 8);
    expect((await close()).statusCode).toBe(409);
    const account = await sim.account();
    expect(account.positions).toEqual([]);
    expect(account.cash).toBeCloseTo(100_000 + expected, 8);
    const history = (await app.inject({ url: '/api/history', headers })).json();
    expect(history).toMatchObject([{ positionId: p.positionId, symbol: 'AAPL', side, amount: p.amount, openRate: p.openRate, fees: 0 }]);
    expect(history[0].profit).toBeCloseTo(expected, 8);
  });

  describe('on the eToro demo account', () => {
    const position = { positionID: 77, instrumentID: 1, isBuy: false, openRate: 100, amount: 50, units: 0.5, isNoStopLoss: true, isNoTakeProfit: true };
    const setup = (post: () => Response, status: () => unknown, positions: unknown[] = [position]) => {
      const calls: { method: string; url: string; body: unknown }[] = [];
      const fetcher = (async (url: string, init: RequestInit) => {
        calls.push({ method: init.method!, url, body: init.body ? JSON.parse(init.body as string) : null });
        if (init.method === 'POST') return post();
        if (/portfolio|\/pnl/.test(url)) return new Response(JSON.stringify({ clientPortfolio: { credit: 1, orders: [], positions } }));
        if (url.includes('close-orders')) return new Response(JSON.stringify(status()));
        return new Response(JSON.stringify({ results: [{ instrumentId: 1, symbol: 'AAPL', displayName: 'Apple' }] }));
      }) as unknown as typeof fetch;
      return { trading: new Trading(new EtoroBroker('a', 'u', fetcher, 0), new Store(':memory:'), 1000), posts: () => calls.filter((c) => c.method === 'POST') };
    };
    const accepted = () => new Response(JSON.stringify({ orderForClose: { positionID: 77, orderID: 5, statusID: 1 } }));

    it('sends one full close to the demo path, reports the result and hides the stale position', async () => {
      const { trading, posts } = setup(accepted, () => ({ statusID: 3, positions: [{ positionID: 77, rate: 90, units: 0.5, conversionRate: 1 }] }));
      expect(await trading.close('77')).toEqual({ state: 'closed', symbol: 'AAPL', closeRate: 90, profit: 5, estimate: true });
      expect(posts()).toEqual([{
        method: 'POST', url: 'https://public-api.etoro.com/api/v1/trading/execution/demo/market-close-orders/positions/77',
        body: { InstrumentID: 1, UnitsToDeduct: null },
      }]);
      expect((await trading.account()).positions).toEqual([]);
      await expect(trading.close('77')).rejects.toMatchObject({ status: 409 });
      expect(posts()).toHaveLength(1);
    });

    it('marks a waiting close and refuses to send it again', async () => {
      const { trading, posts } = setup(accepted, () => ({ statusID: 11 }));
      expect(await trading.close('77')).toMatchObject({ state: 'pending', closeOrderId: '5' });
      expect((await trading.account()).positions).toMatchObject([{ positionId: '77', closing: true }]);
      await expect(trading.close('77')).rejects.toThrow(/already sent/);
      expect(posts()).toHaveLength(1);
    });

    it('does not resend after a timeout, and says the outcome is unknown', async () => {
      const { trading, posts } = setup(() => { throw new Error('timeout'); }, () => ({}));
      await expect(trading.close('77')).rejects.toMatchObject({ outcomeUnknown: true });
      await expect(trading.close('77')).rejects.toThrow(/already sent/);
      expect(posts()).toHaveLength(1);
    });

    it('keeps the position and allows another try after a rejection', async () => {
      const { trading } = setup(accepted, () => ({ statusID: 4, errorMessage: 'Not allowed' }));
      await expect(trading.close('77')).rejects.toThrow(/Not allowed/);
      expect((await trading.account()).positions).toMatchObject([{ positionId: '77', closing: false }]);
      await expect(trading.close('77')).rejects.toThrow(/Not allowed/);
    });

    it('sends nothing when the position is gone', async () => {
      const { trading, posts } = setup(accepted, () => ({}), []);
      await expect(trading.close('77')).rejects.toMatchObject({ status: 409 });
      expect(posts()).toHaveLength(0);
    });
  });
});

describe('eToro demo client', () => {
  type Call = { method: string; url: string; headers: Record<string, string>; body: any };
  const fake = (answer: (c: Call) => [number, unknown] | 'timeout') => {
    const calls: Call[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      const call = { method: init.method!, url, headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(init.body as string) : null };
      calls.push(call);
      const a = answer(call);
      if (a === 'timeout') throw new Error('timeout');
      return new Response(JSON.stringify(a[1]), { status: a[0] });
    }) as unknown as typeof fetch;
    return { calls, broker: new EtoroBroker('app-key', 'user-key', fetcher) };
  };

  it('sends a documented trigger order to the demo path', async () => {
    const { calls, broker } = fake(() => [200, { orderId: 139, token: 't' }]);
    const o = order({ stopLoss: 90 });
    expect(await broker.placeOrder(o, aapl)).toEqual({ orderId: '139' });
    expect(calls[0].url).toBe('https://public-api.etoro.com/api/v2/trading/execution/demo/orders');
    expect(calls[0].headers).toMatchObject({ 'x-api-key': 'app-key', 'x-user-key': 'user-key', 'x-request-id': o.requestId });
    expect(calls[0].body).toEqual({
      action: 'open', transaction: 'buy', instrumentId: 1, orderType: 'mit', triggerRate: 100, leverage: 1,
      amount: 50, orderCurrency: 'usd', stopLossRate: 90, stopLossType: 'fixed',
    });
  });

  it('sends the leverage of an order', async () => {
    const { calls, broker } = fake(() => [200, { orderId: 140 }]);
    await broker.placeOrder(order({ leverage: 5, stopLoss: 90, takeProfit: 120 }), aapl);
    expect(calls[0].body).toMatchObject({ leverage: 5, amount: 50, stopLossRate: 90, takeProfitRate: 120 });
  });

  const portfolio = (orders: unknown[], positions: unknown[] = []): [number, unknown] => [200, { clientPortfolio: { credit: 10, orders, positions } }];
  const instruments: [number, unknown] = [200, { results: [{ instrumentId: 1, symbol: 'AAPL', displayName: 'Apple' }] }];
  const waiting = (orderID: number, extra = {}) =>
    ({ orderID, instrumentID: 1, isBuy: true, rate: 100, amount: 50, openDateTime: new Date().toISOString(), isNoStopLoss: true, isNoTakeProfit: true, ...extra });

  it('after a timeout it finds the order in the portfolio and never sends it twice', async () => {
    const others = [waiting(1, { rate: 101 }), waiting(2, { isBuy: false }), waiting(3, { openDateTime: '2020-01-01T00:00:00Z' })];
    const { calls, broker } = fake((c) => (c.method === 'POST' ? 'timeout' : /portfolio|\/pnl/.test(c.url) ? portfolio([...others, waiting(7)]) : instruments));
    const trading = new Trading(broker, new Store(':memory:'), 1000, 0);
    const o = order();
    expect(await trading.place(o, aapl)).toEqual({ orderId: '7' });
    expect(await trading.place(o, aapl)).toEqual({ orderId: '7' });
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
    // An identical second order must not be mistaken for the first one
    await expect(trading.place(order(), aapl)).rejects.toMatchObject({ outcomeUnknown: true });
  });

  it('says so when the outcome stays unknown, and still refuses to resend', async () => {
    const { calls, broker } = fake((c) => (c.method === 'POST' ? 'timeout' : /portfolio|\/pnl/.test(c.url) ? portfolio([]) : instruments));
    const trading = new Trading(broker, new Store(':memory:'), 1000, 0);
    const o = order();
    await expect(trading.place(o, aapl)).rejects.toMatchObject({ outcomeUnknown: true });
    await expect(trading.place(o, aapl)).rejects.toThrow(/already sent/);
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(1);
  });

  it('allows cancelling only once the order is listed, and only once', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      let orders: unknown[] = [];
      const { calls, broker } = fake((c) => {
        if (c.method === 'POST') return [200, { orderId: 8 }];
        if (c.method === 'DELETE') return [200, { orderId: 8 }];
        if (/portfolio|\/pnl/.test(c.url)) return portfolio(orders);
        return c.url.includes('lookup') ? [200, { orderId: 8, status: { id: 12 } }] : instruments;
      });
      const deletes = () => calls.filter((c) => c.method === 'DELETE').length;
      const trading = new Trading(broker, new Store(':memory:'), 1000, 0);
      await trading.place(order(), aapl);
      expect((await trading.account()).orders).toMatchObject([{ orderId: '8', busy: 'confirming' }]);
      await expect(trading.cancel('8')).rejects.toThrow(/not confirmed yet/);
      expect(deletes()).toBe(0);

      orders = [waiting(8)];
      expect((await trading.account()).orders[0].busy).toBeUndefined();
      await trading.cancel('8');
      expect((await trading.account()).orders).toMatchObject([{ orderId: '8', busy: 'cancelling' }]);
      await expect(trading.cancel('8')).rejects.toThrow(/already sent/);
      expect(deletes()).toBe(1);

      // Still there long after the request: it can be tried again
      vi.setSystemTime(Date.now() + 31_000);
      expect((await trading.account()).orders[0].busy).toBeUndefined();

      // Triggered: it leaves the list a moment before the position appears
      orders = [];
      expect(await trading.account()).toMatchObject({ orders: [{ orderId: '8', busy: 'filling' }], notices: [] });
    } finally { vi.useRealTimers(); }
  });

  it('recognises an order that was filled before it was ever listed, but not from an older position', async () => {
    const position = (openDateTime: string) => ({ positionID: 5, instrumentID: 1, isBuy: true, openRate: 100, amount: 50, units: 0.5, openDateTime, isNoStopLoss: true, isNoTakeProfit: true });
    let positions = [position('2020-01-01T00:00:00Z')];
    const { broker } = fake((c) => {
      if (c.method === 'POST') return [200, { orderId: 8 }];
      if (/portfolio|\/pnl/.test(c.url)) return portfolio([], positions);
      return c.url.includes('lookup') ? [200, { orderId: 8, status: { id: 12 } }] : instruments;
    });
    const trading = new Trading(broker, new Store(':memory:'), 1000, 0);
    await trading.place(order(), aapl);
    expect((await trading.account()).orders).toMatchObject([{ busy: 'confirming' }]);
    positions = [position(new Date().toISOString())];
    expect(await trading.account()).toMatchObject({ orders: [], notices: [], positions: [{ positionId: '5' }] });
  });

  it('stops listing an order as waiting once it was triggered, although the lookup still says pending', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      let positions: unknown[] = [];
      const { broker } = fake((c) => {
        if (c.method === 'POST') return [200, { orderId: 8 }];
        if (/portfolio|\/pnl/.test(c.url)) return portfolio([], positions);
        return c.url.includes('lookup') ? [200, { orderId: 8, status: { id: 12 } }] : instruments;
      });
      const trading = new Trading(broker, new Store(':memory:'), 1000, 0);
      await trading.place(order(), aapl);
      expect((await trading.account()).orders).toHaveLength(1);
      vi.setSystemTime(Date.now() + 25_000);
      positions = [{ positionID: 5, instrumentID: 1, isBuy: true, openRate: 100, amount: 50, units: 0.5, isNoStopLoss: true, isNoTakeProfit: true }];
      expect(await trading.account()).toMatchObject({ orders: [], notices: [], positions: [{ positionId: '5' }] });

      positions = [];
      await trading.place(order(), aapl);
      vi.setSystemTime(Date.now() + 25_000);
      const later = await trading.account();
      expect(later.orders).toEqual([]);
      expect(later.notices[0]).toMatch(/was triggered, but no position/);
      expect((await trading.account()).notices).toEqual([]);
    } finally { vi.useRealTimers(); }
  });

  it('shows a waiting order the portfolio leaves out, and reports a later rejection', async () => {
    let status = 12;
    const { broker } = fake((c) => {
      if (c.method === 'POST') return [200, { orderId: 8 }];
      if (/portfolio|\/pnl/.test(c.url)) return [200, { clientPortfolio: { credit: 10, orders: [], positions: [] } }];
      return [200, { orderId: 8, status: { id: status, errorMessage: status === 4 ? 'Market closed' : '' } }];
    });
    const store = new Store(':memory:');
    const trading = new Trading(broker, store, 1000);
    await trading.place(order(), aapl);
    expect((await trading.account()).orders).toMatchObject([{ orderId: '8', triggerRate: 100 }]);
    status = 4;
    const later = await new Trading(broker, store, 1000).account();
    expect(later.orders).toEqual([]);
    expect(later.notices[0]).toMatch(/Market closed/);
  });

  it('adds up the account as eToro does, with waiting orders and copied traders', async () => {
    const pnl = (pnL: number) => ({ unrealizedPnL: { pnL } });
    const { broker } = fake((c) => (c.url.includes('/pnl') ? [200, { clientPortfolio: {
      credit: 1000, orders: [{ orderID: 1, instrumentID: 1, isBuy: true, rate: 9, amount: 100 }],
      ordersForOpen: [{ amount: 50, mirrorID: 0, totalExternalCosts: 1 }, { amount: 70, mirrorID: 5 }],
      positions: [{ positionID: 2, instrumentID: 1, isBuy: true, openRate: 10, amount: 200, units: 20, ...pnl(30) }],
      mirrors: [{ availableAmount: 40, closedPositionsNetProfit: 10, positions: [{ amount: 60, ...pnl(5) }] }],
    } }] : instruments));
    const account = await broker.account();
    expect(summary(account, {})).toEqual({ cash: 850, invested: 441, profit: 45, total: 1336 });
    const quote = { symbol: 'AAPL', bid: 12, ask: 12.1, time: '', delayed: false, last: 12, change: null, ext: null, dayStart: null };
    expect(summary(account, { [account.positions[0].symbol]: quote }).profit).toBe(55);
  });

  it('reads every page of the history, and asks for one year if eToro refuses more', async () => {
    const trade = (positionId: number, closeTimestamp: string) => ({
      netProfit: -2, closeRate: 9, closeTimestamp, positionId, instrumentId: 1, isBuy: false, leverage: 2, openRate: 10, openTimestamp: '2026-01-01T10:00:00Z', investment: 50, fees: 0.5, units: 10,
    });
    const { calls, broker } = fake((c) => (!c.url.includes('history') ? instruments
      : c.url.includes('2007') ? [400, { errorMessage: 'too long' }]
      // A page has fewer than asked for, and asking past the end repeats the last page
      : c.url.includes('page=1&') ? [200, [trade(2, '2026-03-01T10:00:00Z'), trade(1, '2026-02-01T10:00:00')]] : [200, [trade(3, '2026-01-15T10:00:00Z')]]));
    expect(await broker.history()).toMatchObject([{ positionId: '2' }, { positionId: '1', side: 'sellShort', leverage: 2, amount: 50, profit: -2, fees: 0.5, closed: '2026-02-01T10:00:00Z' }, { positionId: '3' }]);
    expect(calls.filter((c) => c.url.includes('/demo/trade/history'))).toHaveLength(4);
  });

  it('keeps closed positions in the database and then asks only for those closed since a few days before the newest', async () => {
    const closed = (positionId: string, day: string) =>
      ({ positionId, symbol: 'X', side: 'buy', leverage: 1, units: 1, amount: 10, openRate: 1, closeRate: 1, opened: '2025-01-01T10:00:00Z', closed: `${day}T10:00:00Z`, profit: 1, fees: 0.1 }) as const;
    const asked: (string | undefined)[] = [];
    let listed = [closed('2', '2026-03-10'), closed('1', '2026-01-05')];
    const broker = { history: async (since?: string) => { asked.push(since); return since ? listed.filter((p) => p.closed.slice(0, 10) >= since) : listed; } } as unknown as SimBroker;
    const store = new Store(':memory:');
    expect((await new History(broker, store, 0).list()).map((p) => p.positionId)).toEqual(['2', '1']);
    // eToro no longer lists the oldest one, and a new one closed
    listed = [closed('3', '2026-03-12'), closed('2', '2026-03-10')];
    expect((await new History(broker, store, 0).list()).map((p) => p.positionId)).toEqual(['3', '2', '1']);
    expect(asked).toEqual([undefined, '2026-03-07']);
    expect(store.closedPositions()).toHaveLength(3);
  });

  it('estimates the fees eToro leaves out from those for opening, and remembers them', async () => {
    const trade = (positionId: number, orderId: number, units: number, closeTimestamp: string) => ({
      netProfit: -0.09, closeRate: 348, closeTimestamp, positionId, orderId, instrumentId: 1, isBuy: false, leverage: 1, openRate: 347.67, openTimestamp: '2026-01-01T10:00:00Z', investment: 99.99, fees: 0, units,
    });
    const now = new Date().toISOString();
    const { calls, broker } = fake((c) => {
      if (c.url.includes('history')) return [200, [trade(1, 11, 0.2, now), trade(2, 12, 5, '2025-01-02T10:00:00Z')]];
      if (c.url.includes('orderId=11')) return [200, { positionExecutions: [{ positionId: 9 }, { positionId: 1, openingData: { units: 0.2, fees: 0.1, taxes: 0.05 } }] }];
      return c.url.includes('lookup') ? [404, { message: 'Order category not found' }] : instruments;
    });
    const store = new Store(':memory:');
    const history = new History(broker, store, 0);
    expect((await history.list()).map((p) => p.fees)).toEqual([null, null]);
    await vi.waitFor(() => expect(store.openingFees()).toHaveLength(2));
    const list = await new History(broker, store, 0).list();
    expect(list).toMatchObject([{ fees: expect.closeTo(0.3), feesEstimated: true }, { fees: null }]);
    expect(calls.filter((c) => c.url.includes('lookup'))).toHaveLength(2);
    expect(closedSummary(list)).toMatchObject({ invested: 199.98, profit: -0.18, net: expect.closeTo(-0.48), percent: expect.closeTo(-0.24), end: expect.closeTo(199.5), fees: expect.closeTo(0.3), estimated: true, unknown: 1 });
  });

  it("ignores eToro's placeholder rates when there is no stop loss or take profit", async () => {
    const item = { orderID: 1, instrumentID: 1, isBuy: true, rate: 300, amount: 50, stopLossRate: 0.0001, takeProfitRate: 0, isNoStopLoss: true, isNoTakeProfit: true };
    const { broker } = fake((c) => (/portfolio|\/pnl/.test(c.url)
      ? [200, { clientPortfolio: { credit: 10, orders: [item, { ...item, orderID: 2, stopLossRate: 280, isNoStopLoss: false }], positions: [] } }]
      : [200, { results: [{ instrumentId: 1, symbol: "AAPL", displayName: "Apple" }] }]));
    expect((await broker.account()).orders.map((o) => [o.symbol, o.stopLoss, o.takeProfit])).toEqual([["AAPL", undefined, undefined], ["AAPL", 280, undefined]]);
  });

  it('sorts candles oldest first', async () => {
    const c = (fromDate: string, close: number) => ({ instrumentID: 1, fromDate, open: 1, high: 3, low: 1, close });
    const { broker } = fake(() => [200, { candles: [{ instrumentId: 1, candles: [c('2026-01-02T00:00:00Z', 2), c('2026-01-01T00:00:00Z', 1)] }] }]);
    expect((await broker.candles(aapl, 'OneDay', 2)).map((x) => x.close)).toEqual([1, 2]);
  });
});

describe('saved styles', () => {
  it('saves a template per kind of shape, replaces it by name, and deletes it', async () => {
    const app = buildApp(new SimBroker(), new Store(':memory:'), { mode: 'sim', maxOrderUsd: 1000 });
    const put = async (type: 'trend' | 'rect', width: number) => (await app.inject({
      method: 'PUT', url: '/api/templates', headers, payload: { id: randomUUID(), name: 'Mine', type, style: { ...defaultStyle(type), width } },
    })).json().templates;
    await put('trend', 1);
    await put('rect', 2);
    const templates = await put('trend', 3);
    expect(templates.map((t: any) => [t.type, t.style.width]).sort()).toEqual([['rect', 2], ['trend', 3]]);
    const left = (await app.inject({ method: 'DELETE', url: `/api/templates/${templates[0].id}`, headers })).json().templates;
    expect(left).toHaveLength(1);
  });

  it('shows drawings that stored a lowest interval on the interval they were drawn on and lower ones', () => {
    const store = new Store(':memory:');
    store.addGroup('tradingview', 'TradingView');
    const base = { symbol: 'BTC', type: 'hline' as const, points: [{ time: 1, price: 2 }], style: defaultStyle('hline'), upTo: 'OneDay' as const };
    store.saveDrawing({ ...base, id: 'own', groupId: 'general' });
    store.saveDrawing({ ...base, id: 'imported', groupId: 'tradingview' });
    (store as any).db.exec("UPDATE drawings SET props = replace(props, 'upTo', 'from')");
    expect(store.drawings('BTC').map((d) => d.upTo)).toEqual(['OneDay', 'TwelveMonths']);
    store.drawings('BTC').forEach((d) => store.saveDrawing({ ...d, upTo: 'OneHour' }));
    expect(store.drawings('BTC').map((d) => d.upTo)).toEqual(['OneHour', 'OneHour']);
    expect(store.drawings('BTC')[0]).not.toHaveProperty('from');
    store.close();
  });

  it('opens a database from before styles existed: old drawings keep their colour and show on every interval', () => {
    const dir = mkdtempSync(join(tmpdir(), 'etoro-'));
    const file = join(dir, 'old.db');
    const old = new DatabaseSync(file);
    old.exec(`
      CREATE TABLE groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, visible INTEGER NOT NULL DEFAULT 1);
      INSERT INTO groups VALUES ('orders', 'Orders & positions', 0), ('general', 'General', 1), ('x', 'Mine', 1);
      CREATE TABLE drawings (id TEXT PRIMARY KEY, symbol TEXT NOT NULL, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        type TEXT NOT NULL, points TEXT NOT NULL, color TEXT NOT NULL);
      INSERT INTO drawings VALUES ('a', 'BTC', 'x', 'trend', '[{"time":1,"price":2},{"time":3,"price":4}]', '#aabbcc');
    `);
    old.close();
    for (let i = 0; i < 2; i++) {
      const store = new Store(file);
      expect(store.drawings('BTC')).toMatchObject([{ id: 'a', upTo: 'TwelveMonths', style: { color: '#aabbcc', opacity: 100 }, points: [{ time: 1, price: 2 }, { time: 3, price: 4 }] }]);
      expect(store.groups().map((g) => [g.id, g.name, g.visible])).toEqual([
        ['general', 'General', true], ['x', 'Mine', true], ['closed', 'Closed positions', true], ['alarms', 'Alarms', true], ['orders', 'Orders', false], ['profits', 'Take profit', true], ['stops', 'Stop loss', true], ['positions', 'Positions', true], ['waiting', 'Waiting list', true], ['levels', 'Support and resistance', true],
      ]);
      (store as any).db.close();
    }
    rmSync(dir, { recursive: true });
  });
});

describe('waiting list and changes', () => {
  const setup = () => {
    const sim = new SimBroker();
    const store = new Store(':memory:');
    const app = buildApp(sim, store, { mode: 'sim', maxOrderUsd: 1000 });
    const call = async (method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => {
      const r = await app.inject({ method, url: `/api${url}`, headers, payload });
      return { status: r.statusCode, body: r.json() };
    };
    const account = async () => (await app.inject({ url: '/api/account', headers })).json();
    return { sim, store, call, account };
  };

  it('keeps an order in the app only, changes it, and places it once', async () => {
    const { sim, call, account } = setup();
    const o = order({ triggerRate: 1 });
    expect((await call('POST', '/waiting', o)).status).toBe(200);
    expect((await sim.account()).orders).toEqual([]);
    expect((await call('PUT', `/waiting/${o.requestId}`, { ...o, amount: 5000 })).status).toBe(400);
    expect((await call('PUT', `/waiting/${o.requestId}`, { ...o, requestId: randomUUID(), amount: 70 })).status).toBe(200);
    expect((await account()).waiting).toEqual([{ id: o.requestId, symbol: 'AAPL', side: 'buy', triggerRate: 1, amount: 70, created: expect.any(String) }]);
    const both = await Promise.all([call('POST', `/waiting/${o.requestId}/place`), call('POST', `/waiting/${o.requestId}/place`)]);
    expect(both.some((r) => r.status === 200)).toBe(true);
    expect(await account()).toMatchObject({ waiting: [], orders: [{ amount: 70 }] });
    expect((await sim.account()).orders).toHaveLength(1);
    expect((await call('DELETE', `/waiting/${o.requestId}`)).status).toBe(404);
  });

  it('moves an order to the list, and changes an order', async () => {
    const { call, account } = setup();
    const first = (await call('POST', '/orders', order({ triggerRate: 1, stopLoss: 0.5 }))).body.orderId;
    const changed = order({ triggerRate: 2, amount: 80 });
    const second = (await call('PUT', `/orders/${first}`, changed)).body.orderId;
    expect(second).not.toBe(first);
    expect(await account()).toMatchObject({ waiting: [], orders: [{ orderId: second, triggerRate: 2, amount: 80 }] });
    expect((await call('POST', `/orders/${second}/wait`)).status).toBe(200);
    expect(await account()).toMatchObject({ orders: [], waiting: [{ triggerRate: 2, amount: 80 }] });
    expect((await call('POST', `/orders/${second}/wait`)).status).toBe(409);
  });

  const fakeBroker = (extra: object) => {
    const listed = { orderId: '1', symbol: 'AAPL', side: 'buy', triggerRate: 100, amount: 50 };
    return {
      placed: 0, account: async () => ({ cash: 10, orders: [listed], positions: [] }), cancelOrder: async () => {},
      orderStatus: async () => ({ state: 'cancelled' }), findOrder: async () => null, ...extra,
    } as any;
  };

  it('places nothing when the cancellation is not confirmed', async () => {
    const placeOrder = vi.fn();
    for (const state of ['pending', 'filled']) {
      const store = new Store(':memory:');
      const trading = new Trading(fakeBroker({ placeOrder, orderStatus: async () => ({ state }) }), store, 1000, 0);
      await expect(trading.modify('1', order(), aapl)).rejects.toThrow(/not confirmed/);
      expect(store.waiting()).toEqual([]);
    }
    expect(placeOrder).not.toHaveBeenCalled();
  });

  it('keeps the changed order in the list when the broker refuses it, and lets it be sent again', async () => {
    let refuse = true;
    const placeOrder = vi.fn(async () => { if (refuse) throw new BrokerError('Not enough money.', 400); return { orderId: '2' }; });
    const store = new Store(':memory:');
    const trading = new Trading(fakeBroker({ placeOrder }), store, 1000, 0);
    expect((await trading.modify('1', order({ amount: 60 }), aapl)).problem).toMatch(/Not enough money.*waiting list/);
    const [w] = (await trading.account()).waiting;
    expect(w).toMatchObject({ amount: 60 });
    expect(w.sent).toBeUndefined();
    refuse = false;
    expect(await trading.placeWaiting(w.id, aapl)).toEqual({ orderId: '2' });
  });

  it('marks an order without an answer as sent and does not send it again', async () => {
    const placeOrder = vi.fn(async () => { throw new Error('timeout'); });
    const trading = new Trading(fakeBroker({ placeOrder }), new Store(':memory:'), 1000, 0);
    expect((await trading.modify('1', order(), aapl)).problem).toMatch(/no confirmation arrived/);
    const [w] = (await trading.account()).waiting;
    expect(w.sent).toBe(true);
    await expect(trading.placeWaiting(w.id, aapl)).rejects.toThrow(/already sent/);
    expect(() => trading.deleteWaiting(w.id)).toThrow(/already sent/);
    expect(placeOrder).toHaveBeenCalledTimes(1);
  });

  it('changes only the given levels of an open eToro position, and follows up', async () => {
    let levels: object = { stopLossRate: 90, takeProfitRate: 130, isNoStopLoss: false, isNoTakeProfit: false };
    const patches: unknown[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      if (init.method === 'PATCH') { patches.push([url, JSON.parse(init.body as string)]); return new Response('{}', { status: 202 }); }
      if (/portfolio|\/pnl/.test(url)) {
        return new Response(JSON.stringify({ clientPortfolio: { credit: 1, orders: [], positions: [{ positionID: 77, instrumentID: 1, isBuy: true, openRate: 100, amount: 50, units: 0.5, ...levels }] } }));
      }
      return new Response(JSON.stringify({ results: [{ instrumentId: 1, symbol: 'AAPL', displayName: 'Apple' }] }));
    }) as unknown as typeof fetch;
    const broker = new EtoroBroker('a', 'u', fetcher, 0);
    broker.quotes = async () => [{ symbol: 'AAPL', bid: 110, ask: 111, time: '', delayed: false }];
    const trading = new Trading(broker, new Store(':memory:'), 1000, 0);
    await expect(trading.editPosition('77', { stopLoss: 110.5, takeProfit: 130 })).rejects.toThrow(/below the current price/);
    await expect(trading.editPosition('77', { stopLoss: 90, takeProfit: 130 })).rejects.toThrow(/Nothing/);
    // A stop loss above the opening price is fine once the price has moved on
    await trading.editPosition('77', { stopLoss: 105 });
    expect(patches).toEqual([['https://public-api.etoro.com/api/v2/trading/demo/positions/77', { stopLossRate: 105, stopLossType: 'fixed', clearTakeProfit: true }]]);
    expect((await trading.account()).positions[0].changing).toBe(true);
    levels = { stopLossRate: 105, takeProfitRate: 0, isNoStopLoss: false, isNoTakeProfit: true };
    expect((await trading.account()).positions[0]).toMatchObject({ stopLoss: 105 });
    expect((await trading.account()).positions[0].changing).toBeUndefined();
  });
});

describe('notes and import', () => {
  const setup = async () => {
    const store = new Store(':memory:');
    const app = buildApp(new SimBroker(), store, { mode: 'sim', maxOrderUsd: 1000 });
    const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => {
      const r = await app.inject({ method, url: `/api${url}`, headers, payload });
      return { status: r.statusCode, body: r.json() };
    };
    await call('POST', '/instruments', { symbol: 'AAPL' });
    return { store, call };
  };
  const tv = (notes: object[]) => ({ format: 'etoro-trading-notes-1', notes });
  const note = (id: number, symbol: string | null, text: string, modified = 1000) => ({ id, symbol, title: '', text, created: 900.5, modified });

  it('saves, finds and deletes notes of a ticker', async () => {
    const { call } = await setup();
    const n = { id: randomUUID(), symbol: 'AAPL', title: '', text: 'Buy below <QQQ' };
    expect((await call('PUT', '/notes', n)).status).toBe(200);
    await call('PUT', '/notes', { ...n, text: 'Wait & see' });
    expect((await call('GET', '/notes?symbol=AAPL')).body).toMatchObject([{ id: n.id, text: 'Wait & see' }]);
    expect((await call('GET', '/notes?symbol=TSLA')).body).toEqual([]);
    expect((await call('GET', '/notes/search?q=see%20aapl')).body.total).toBe(1);
    await call('DELETE', `/notes/${n.id}`);
    expect((await call('GET', '/notes/search?q=')).body.total).toBe(0);
  });

  it('imports notes of every ticker once, and keeps newer changes made here', async () => {
    const { call } = await setup();
    const data = tv([note(1, 'NASDAQ:AAPL', 'one\r\ntwo'), note(2, 'NYSE:U', '1 <QQQ 2'), note(3, null, ''), note(4, null, 'general')]);
    expect((await call('POST', '/import', { data, preview: true })).body).toMatchObject({ added: 3, updated: 0, skipped: [{ reason: 'empty' }] });
    expect((await call('GET', '/notes/search?q=')).body.total).toBe(0);
    await call('POST', '/import', { data });
    expect((await call('GET', '/notes?symbol=AAPL')).body).toMatchObject([{ id: 'tv-1', text: 'one\ntwo', created: 900_500 }]);
    expect((await call('GET', '/notes/search?q=%3Cqqq')).body.notes).toMatchObject([{ tvSymbol: 'NYSE:U', text: '1 <QQQ 2' }]);

    await call('PUT', '/notes', { id: 'tv-1', title: '', text: 'changed here' });
    const again = tv([note(1, 'NASDAQ:AAPL', 'older', 2000), note(2, 'NYSE:U', 'newer', 2000), note(4, null, 'general')]);
    expect((await call('POST', '/import', { data: again })).body).toMatchObject({ added: 0, updated: 1, unchanged: 2 });
    expect((await call('GET', '/notes?symbol=AAPL')).body).toMatchObject([{ text: 'changed here', tvSymbol: 'NASDAQ:AAPL' }]);
  });

  it("moves TradingView's old titles into the text, on import and once for saved notes", async () => {
    const { call } = await setup();
    const data = tv([{ ...note(1, 'NASDAQ:AAPL', 'body'), title: 'SA 2022-03-09' }, { ...note(2, 'NASDAQ:AAPL', ''), title: 'ASC' }]);
    await call('POST', '/import', { data });
    expect((await call('GET', '/notes?symbol=AAPL')).body).toMatchObject([{ title: '', text: 'SA 2022-03-09\nbody' }, { title: '', text: 'ASC' }]);
    expect(withoutTitle('', 'only')).toBe('only');

    const store = new Store(':memory:');
    store.saveNote({ id: 'old', symbol: 'AAPL', title: 'Cramer', text: 'later', created: 1, modified: 5 });
    store.saveNote({ id: 'plain', symbol: 'AAPL', title: '', text: 'x', created: 1, modified: 6 });
    buildApp(new SimBroker(), store, { mode: 'sim', maxOrderUsd: 1000 });
    expect(store.notes().find((n) => n.id === 'old')).toMatchObject({ title: '', text: 'Cramer\nlater', modified: 5 });
    expect(store.notes().find((n) => n.id === 'plain')).toMatchObject({ title: '', text: 'x', modified: 6 });
    // Only once
    store.saveNote({ id: 'new', symbol: 'AAPL', title: 'kept', text: 'y', created: 1, modified: 7 });
    buildApp(new SimBroker(), store, { mode: 'sim', maxOrderUsd: 1000 });
    expect(store.notes().find((n) => n.id === 'new')?.title).toBe('kept');
  });

  it('imports thousands of notes in one go', async () => {
    const { call } = await setup();
    const data = tv(Array.from({ length: 5000 }, (_, i) => note(i, 'NASDAQ:AAPL', 'x'.repeat(400))));
    expect((await call('POST', '/import', { data })).body.added).toBe(5000);
    expect((await call('GET', '/notes/search?q=xx')).body.notes).toHaveLength(50);
  });

  it('imports drawings into their own group, updates them, and keeps the group they were moved to', async () => {
    const { call, store } = await setup();
    const line = (key: string, price: number) => ({ key, name: 'horizontal_ray', props: { linecolor: '#ff0000' }, points: [{ time: 1_000_000, offset: 0, interval: '60', price }] });
    const data = (...drawings: object[]) => ({ format: 'etoro-trading-drawings-1', symbol: 'NASDAQ:AAPL', skipped: [], drawings });
    const first = data(line('a', 1), line('b', 2), { ...line('c', 3), name: 'triangle' });
    expect((await call('POST', '/import', { symbol: 'TSLA', data: first })).status).toBe(400);
    expect((await call('POST', '/import', { symbol: 'AAPL', data: first, preview: true })).body).toMatchObject({ added: 2, skipped: [{ name: 'triangle' }] });
    expect(store.drawings('AAPL')).toEqual([]);
    await call('POST', '/import', { symbol: 'AAPL', data: first });
    const [a] = store.drawings('AAPL');
    expect(a).toMatchObject({ type: 'hray', groupId: 'tradingview', points: [{ price: 1 }], style: { color: '#ff0000' } });
    // What was imported can also be changed and saved like any other drawing
    expect((await call('PUT', '/drawings', { ...a, groupId: 'general' })).status).toBe(200);
    expect((await call('POST', '/import', { symbol: 'AAPL', data: data(line('a', 9)) })).body).toMatchObject({ added: 0, updated: 1 });
    expect(store.drawings('AAPL')).toMatchObject([{ groupId: 'general', points: [{ price: 9 }] }, { groupId: 'tradingview' }]);
  });
});

describe('candles of 2 days, 2 weeks and months', () => {
  const day = 86400;
  const at = (s: string) => Date.parse(s + 'Z') / 1000;
  const iso = (c: Candle[]) => c.map((x) => new Date(x.time * 1000).toISOString().slice(0, 10));
  /** A broker with one candle per given time. The price is the number of the candle. */
  const fake = (days: number[], weeks: number[] = []) => {
    const list = (times: number[]) => times.map((time, i): Candle => ({ time, open: i, high: i + 10, low: i - 10, close: i + 1, volume: 5 }));
    return { candles: async (_: unknown, interval: string, count: number) => list(interval === 'OneDay' ? days : weeks).slice(-count) } as any;
  };
  const dates = (from: string, n: number, weekends: boolean) => Array.from({ length: n * 2 }, (_, i) => at(from) + i * day)
    .filter((t) => weekends || ![0, 6].includes(new Date(t * 1000).getUTCDay())).slice(0, n);

  it('joins two trading days, over a weekend too, and adds up their values', async () => {
    const broker = fake(dates('2026-06-01', 100, false));
    const all = await loadCandles(broker, aapl, 'TwoDays', 1000);
    const days = await broker.candles(aapl, 'OneDay', 100);
    expect(all).toHaveLength(50);
    expect(all[3]).toEqual({ time: days[6].time, open: 6, high: 17, low: -4, close: 8, volume: 10 });
    // Every candle has two trading days: never more than a weekend between them
    expect(all.every((c, i) => c.time === days[i * 2].time)).toBe(true);
  });

  it.each(['TwoDays', 'TwoWeeks', 'OneMonth', 'ThreeMonths', 'TwelveMonths'] as const)('gives the same newest candles of %s, however many are asked for', async (interval) => {
    for (const weekends of [false, true]) {
      // Fewer than 900 days would be the whole history, which is too short for 10 years
      const days = dates('2023-01-02', interval === 'TwelveMonths' ? 1000 : 900, weekends);
      const weeks = Array.from({ length: 600 }, (_, i) => at('2014-06-01T22:00') + i * 7 * day);
      for (const cut of [0, 1, 2, 3, 4, 5, 6, 13]) {
        const broker = fake(days.slice(0, days.length - cut), weeks.slice(0, weeks.length - cut));
        const [few, many] = [await loadCandles(broker, aapl, interval, 10), await loadCandles(broker, aapl, interval, 1000)];
        expect(few).toHaveLength(10);
        expect(many.slice(-10)).toEqual(few);
        expect(many.every((c, i) => !i || c.time > many[i - 1].time)).toBe(true);
      }
    }
  });

  it('leaves out a first candle that may be incomplete, although the broker skips a day', async () => {
    const days = dates('2020-01-01', 1500, true).filter((_, i) => i !== 1200);
    const many = await loadCandles(fake(days.slice(-999)), aapl, 'TwoDays', 1000);
    expect(many[0].time).toBeGreaterThan(days.slice(-999)[0]);
  });

  it('makes months from days, and older ones from weeks', async () => {
    const days = dates('2022-03-10', 1000, false);
    const weeks = Array.from({ length: 500 }, (_, i) => at('2015-01-04T22:00') + i * 7 * day).filter((t) => t <= days[999]);
    const months = iso(await loadCandles(fake(days, weeks), aapl, 'OneMonth', 1000));
    expect(months[0]).toBe('2015-01-01');
    expect(months.slice(84, 88)).toEqual(['2022-01-01', '2022-02-01', '2022-03-01', '2022-04-01']);
    expect(new Set(months).size).toBe(months.length);
  });

  it('makes calendar quarters and years, with the first open, the last close and the extremes', async () => {
    const days = dates('2023-01-01', 1000, true);
    const broker = fake(days);
    const all: Candle[] = await broker.candles(aapl, 'OneDay', 1000);
    for (const [interval, months] of [['ThreeMonths', 3], ['TwelveMonths', 12]] as const) {
      // 800 days are fewer than were asked for, so they are the whole history
      const bars = await loadCandles({ candles: async () => all.slice(0, 800) }, aapl, interval, 1000);
      for (const bar of bars) {
        const start = new Date(bar.time * 1000);
        expect([start.getUTCDate(), start.getUTCMonth() % months]).toEqual([1, 0]);
        const end = Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months) / 1000;
        const part = all.slice(0, 800).filter((c) => c.time >= bar.time && c.time < end);
        expect([bar.open, bar.high, bar.low, bar.close]).toEqual([part[0].open, Math.max(...part.map((c) => c.high)), Math.min(...part.map((c) => c.low)), part.at(-1)!.close]);
      }
      expect(bars).toHaveLength(months === 3 ? 9 : 3);
    }
  });

  it('makes older quarters and years from weeks', async () => {
    const days = dates('2022-03-10', 1000, false);
    const weeks = Array.from({ length: 500 }, (_, i) => at('2015-01-04T22:00') + i * 7 * day).filter((t) => t <= days[999]);
    const quarters = iso(await loadCandles(fake(days, weeks), aapl, 'ThreeMonths', 1000));
    expect(quarters.slice(0, 2)).toEqual(['2015-01-01', '2015-04-01']);
    expect(quarters.slice(27, 31)).toEqual(['2021-10-01', '2022-01-01', '2022-04-01', '2022-07-01']);
    const years = iso(await loadCandles(fake(days, weeks), aapl, 'TwelveMonths', 1000));
    expect(years.slice(0, 9)).toEqual(Array.from({ length: 9 }, (_, i) => `${2015 + i}-01-01`));
    expect(new Set(years).size).toBe(years.length);
  });

  it('serves them, and up to 1000', async () => {
    const app = buildApp(new SimBroker(), new Store(':memory:'), { mode: 'sim', maxOrderUsd: 1000 });
    for (const [interval, least] of [['TwoDays', 200], ['TwoWeeks', 200], ['OneMonth', 200], ['ThreeMonths', 60], ['TwelveMonths', 15]] as const) {
      const res = await app.inject({ url: `/api/candles?symbol=AAPL&interval=${interval}&count=1000`, headers });
      expect(res.statusCode).toBe(200);
      expect(res.json().length).toBeGreaterThan(least);
    }
  });
});

describe('alarms', () => {
  const setup = () => {
    let bid = 100;
    const store = new Store(':memory:');
    const broker = { findInstrument: async (s: string) => ({ id: 1, symbol: s, name: s }), quotes: async () => [{ symbol: 'AAPL', bid, ask: bid + 1, time: '', delayed: false }] } as any;
    const alarms = new Alarms(store, broker.findInstrument, broker.quotes);
    const price = async (p: number) => { bid = p; await alarms.check(); return store.alarms().map((a) => !!a.triggered); };
    return { store, alarms, price };
  };

  it('rings once the price rises or falls to it, and not again', async () => {
    const { store, alarms, price } = setup();
    await alarms.save('up', 'AAPL', 110);
    await alarms.save('down', 'AAPL', 90);
    expect(await price(109.9)).toEqual([false, false]);
    expect(await price(110)).toEqual([true, false]);
    const first = store.alarms()[0].triggered;
    expect(await price(85)).toEqual([true, true]);
    expect(store.alarms()[0].triggered).toBe(first);
  });

  it('is ready again after it was moved, and keeps when it was set', async () => {
    const { store, alarms, price } = setup();
    const { created } = await alarms.save('a', 'AAPL', 101);
    await price(102);
    await alarms.save('a', 'AAPL', 95);
    expect(store.alarms()).toEqual([{ id: 'a', symbol: 'AAPL', price: 95, above: false, created }]);
    expect(await price(94)).toEqual([true]);
  });

  it('survives a lost connection', async () => {
    const { store, alarms } = setup();
    await alarms.save('a', 'AAPL', 101);
    const broken = new Alarms(store, async () => aapl, async () => { throw new BrokerError('no'); });
    await broken.check();
    expect(store.alarms()[0].triggered).toBeUndefined();
  });

  it('can be set, seen and deleted over the service', async () => {
    const app = buildApp(new SimBroker(), new Store(':memory:'), { mode: 'sim', maxOrderUsd: 1000 });
    const id = randomUUID();
    expect((await app.inject({ method: 'PUT', url: '/api/alarms', headers, payload: { id, symbol: 'AAPL', price: 1 } })).json()).toMatchObject({ id, above: false });
    expect((await app.inject({ method: 'PUT', url: '/api/alarms', headers, payload: { id, symbol: 'AAPL', price: -1 } })).statusCode).toBe(400);
    await app.inject({ method: 'POST', url: `/api/alarms/${id}/seen`, headers });
    expect((await app.inject({ url: '/api/alarms', headers })).json()).toHaveLength(1);
    await app.inject({ method: 'DELETE', url: `/api/alarms/${id}`, headers });
    expect((await app.inject({ url: '/api/alarms', headers })).json()).toEqual([]);
  });
});

describe('alerts set on eToro', () => {
  const now = Date.parse('2026-12-11T15:00:00Z');
  const note = (messageId: string, publishDate: string, extra = {}) => ({
    messageId, publishDate, notificationType: 'PriceAlert', message: '$DRIP just hit 46.0000', readStatus: 'Seen', imageTitle: 'DRIP', actionLink: '/markets/DRIP?isDigest=false&InstrumentSymbol=DRIP', ...extra,
  });
  const etoro = (messages: unknown[]) => new EtoroBroker('k', 'u', (async () => new Response(JSON.stringify({ messages }))) as typeof fetch);

  it('reads ticker, price and time, and skips other notifications', async () => {
    const time = '2026-12-11T14:49:08.0769591Z';
    const found = await etoro([
      note('a', time), note('b', time, { notificationType: 'BuyStopLossReached' }),
      note('c', time, { message: '$3888.HK just hit 1,234.5000', actionLink: '/markets/3888.HK?InstrumentSymbol=3888.HK', readStatus: 'New' }),
      note('d', time, { message: 'Alert', actionLink: null }),
    ]).reachedAlerts();
    const reached = Date.parse('2026-12-11T14:49:08.076Z');
    expect(found).toEqual([
      { id: 'a', symbol: 'DRIP', price: 46, reached, unread: false },
      { id: 'c', symbol: '3888.HK', price: 1234.5, reached, unread: true },
      { id: 'd', symbol: 'DRIP', reached, unread: false },
    ]);
  });

  it('tells once about new ones and about missed ones that were not seen on eToro', async () => {
    const store = new Store(':memory:');
    const alerts = new EtoroAlerts(etoro([
      note('new', '2026-12-11T14:59:30Z'), note('seen', '2026-12-11T10:00:00Z'),
      note('missed', '2026-12-11T10:00:00Z', { readStatus: 'New' }), note('old', '2026-12-01T10:00:00Z', { readStatus: 'New' }),
    ]), store);
    await alerts.check(now);
    expect(alerts.unseen().map((a) => a.id)).toEqual(['missed', 'new']);
    store.seenEtoroAlert('new');
    await alerts.check(now);
    expect(alerts.unseen().map((a) => a.id)).toEqual(['missed']);
  });

  it('says why they cannot be read, until it works again', async () => {
    let ok = false;
    const alerts = new EtoroAlerts({ reachedAlerts: async () => { if (!ok) throw new BrokerError('eToro: no permission'); return []; } } as any, new Store(':memory:'));
    await alerts.check();
    expect(alerts.problem).toBe('eToro: no permission');
    ok = true;
    await alerts.check();
    expect(alerts.problem).toBeNull();
  });

  it('can be dismissed over the service', async () => {
    const store = new Store(':memory:');
    const app = buildApp(new SimBroker(), store, { mode: 'sim', maxOrderUsd: 1000 });
    store.addEtoroAlert({ id: 'x', symbol: 'AAPL', price: 5, reached: 1 }, false);
    const get = async () => (await app.inject({ url: '/api/etoro-alerts', headers })).json();
    expect(await get()).toEqual({ alerts: [{ id: 'x', symbol: 'AAPL', price: 5, reached: 1 }], problem: null });
    await app.inject({ method: 'POST', url: '/api/etoro-alerts/x/seen', headers });
    expect((await get()).alerts).toEqual([]);
  });
});

describe('templates and colours', () => {
  it('keeps the text in a template, and accepts the automatic colour', async () => {
    const app = buildApp(new SimBroker(), new Store(':memory:'), { mode: 'sim', maxOrderUsd: 1000 });
    const template = { id: randomUUID(), name: 'Target', type: 'trend', style: { ...defaultStyle('trend'), color: 'auto' }, text: 'Sell here' };
    const saved = (await app.inject({ method: 'PUT', url: '/api/templates', headers, payload: template })).json().templates;
    expect(saved).toEqual([template]);
    expect((await app.inject({ method: 'PUT', url: '/api/templates', headers, payload: { ...template, type: 'fib' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/api/templates', headers, payload: { ...template, style: { ...template.style, color: 'red' } } })).statusCode).toBe(400);
  });

  it('once: imported drawings that were visible up to the then longest interval stay visible everywhere', () => {
    const dir = mkdtempSync(join(tmpdir(), 'etoro-'));
    const file = join(dir, 'a.db');
    const drawing = { symbol: 'BTC', type: 'hline' as const, points: [{ time: 1, price: 2 }], style: defaultStyle('hline'), upTo: 'OneWeek' as const };
    let store = new Store(file);
    store.addGroup('tradingview', 'TradingView');
    store.saveDrawing({ ...drawing, id: 'own', groupId: 'general' });
    store.saveDrawing({ ...drawing, id: 'imported', groupId: 'tradingview' });
    (store as any).db.exec('PRAGMA user_version = 0');
    store.close();
    store = new Store(file);
    expect(store.drawings('BTC').map((d) => d.upTo)).toEqual(['OneWeek', 'TwelveMonths']);
    store.saveDrawing({ ...drawing, id: 'imported', groupId: 'tradingview' });
    store.close();
    store = new Store(file);
    expect(store.drawings('BTC')[1].upTo).toBe('OneWeek');
    store.close();
    rmSync(dir, { recursive: true });
  });
});

describe('logos', () => {
  const CDN = 'https://etoro-cdn.etorostatic.com/';
  const setup = () => {
    const dir = mkdtempSync(join(tmpdir(), 'logos-'));
    const [asked, loaded]: [string[][], string[]] = [[], []];
    const broker = { logos: async (s: string[]) => {
      asked.push(s);
      return new Map([['A', { url: `${CDN}a.svg`, background: '#112233' }], ['CON', { url: `${CDN}b.png` }], ['EVIL', { url: 'https://example.com/x.png' }], ['DOWN', { url: `${CDN}down.png` }]]);
    } } as any;
    const fetcher = (async (url: URL) => {
      loaded.push(String(url));
      if (String(url).includes('down')) throw new Error();
      return String(url).endsWith('svg') ? new Response('<svg viewBox="0 0 9 9"><path/></svg>', { headers: { 'content-type': 'image/svg+xml' } }) : new Response('png', { headers: { 'content-type': 'image/png' } });
    }) as any;
    return { dir, asked, loaded, broker, logos: new Logos(broker, dir, fetcher, 1) };
  };

  it('are looked up together, downloaded once, and kept', async () => {
    const { dir, asked, loaded, broker, logos } = setup();
    const [a, again, con, evil, none, down] = await Promise.all(['A', 'A', 'CON', 'EVIL', 'NONE', 'DOWN'].map((s) => logos.get(s)));
    expect(a!.data.toString()).toBe('<svg viewBox="0 0 9 9"><rect width="100%" height="100%" fill="#112233"/><path/></svg>');
    expect(again).toEqual(a);
    expect(con).toMatchObject({ type: 'image/png' });
    expect([evil, none, down]).toEqual([null, null, null]);
    await logos.get('NONE');
    expect((await new Logos(broker, dir, (() => { throw new Error(); }) as any).get('A'))!.data).toEqual(a!.data);
    expect(asked).toEqual([['A', 'CON', 'EVIL', 'NONE', 'DOWN']]);
    expect(loaded).toHaveLength(3);
    rmSync(dir, { recursive: true });
  });

  it('are only given for plain symbols', async () => {
    const { dir, broker } = setup();
    writeFileSync(join(dir, 'secret.png'), 'x');
    const app = buildApp(broker, new Store(':memory:'), { mode: 'demo', maxOrderUsd: 100, dataDir: dir });
    const status = async (s: string) => (await app.inject({ url: `/api/logo?symbol=${encodeURIComponent(s)}`, headers: { host: '127.0.0.1:4100' } })).statusCode;
    for (const s of ['../secret', '..\\secret', 'A/B', '', '.']) expect(await status(s), s).toBe(400);
    expect(await status('NONE')).toBe(404);
    await app.close();
    rmSync(dir, { recursive: true });
  });
});

describe('opening prices of US shares', () => {
  const at = (iso: string) => Date.parse(iso) / 1000;
  const bar = (iso: string, open: number, high = open + 5, low = open - 5): Candle => ({ time: at(iso), open, high, low, close: open + 1 });

  it('are those of 9:30 in New York, in summer and winter', () => {
    expect(sessionOpens([
      bar('2026-10-30T13:30:00Z', 1), bar('2026-10-30T14:30:00Z', 2), bar('2026-11-02T13:30:00Z', 3), bar('2026-11-02T14:30:00Z', 4), bar('2026-11-02T14:00:00Z', 5), bar('2026-11-01T14:30:00Z', 6),
    ])).toEqual([['2026-10-30', 1], ['2026-11-02', 4]]);
  });

  it('replace those of days and weeks, are kept, and are asked for only when the latest is missing', async () => {
    let asked = 0;
    let now = at('2026-12-11T14:00:00Z') * 1000;
    let half = [bar('2026-12-07T14:30:00Z', 96), bar('2026-12-09T14:30:00Z', 50), bar('2026-12-10T14:30:00Z', 94.5)];
    const broker = {
      halfHours: async () => { asked++; return half; },
      candles: async (_: any, i: string) => (i === 'OneWeek' ? [bar('2026-12-06T22:00:00Z', 100)]
        : i === 'OneHour' ? [bar('2026-12-10T00:00:00Z', 100)] : ['07', '08', '09', '10', '11'].map((d) => bar(`2026-12-${d}T00:00:00Z`, 100))),
    } as any;
    const store = new Store(':memory:');
    const us = { id: 1, symbol: 'A', name: 'A', market: 'us' as const };
    const opens = new DayOpens(broker, store, () => now);
    // The 9th is outside its bar by far (a split), the 10th slightly
    const days = await opens.candles(us, 'OneDay', 5);
    expect(days.map((c) => c.open)).toEqual([96, 100, 100, 94.5, 100]);
    expect(days.map((c) => c.low)).toEqual([95, 95, 95, 94.5, 95]);
    expect((await opens.candles(us, 'OneWeek', 1))[0].open).toBe(96);
    expect((await opens.candles(us, 'OneHour', 1))[0].open).toBe(100);
    expect((await opens.candles({ ...us, market: 'always' }, 'OneDay', 5))[0].open).toBe(100);
    expect(asked).toBe(1);
    // The next session begins; what the broker no longer has is still known
    now = at('2026-12-11T14:30:30Z') * 1000;
    half = [bar('2026-12-11T14:30:00Z', 103)];
    expect((await opens.candles(us, 'OneDay', 5)).map((c) => c.open)).toEqual([96, 100, 100, 94.5, 103]);
    await opens.candles(us, 'OneDay', 5);
    expect(asked).toBe(2);
    // Without an answer the bars stay as they are
    broker.halfHours = async () => { throw new Error(); };
    expect((await opens.candles({ ...us, id: 2 }, 'OneDay', 5))[0].open).toBe(100);
  });

  it('are read from Yahoo Finance, without the running day', async () => {
    const urls: string[] = [];
    const feed = (body: unknown) => (async (url: string) => { urls.push(url); return new Response(typeof body === 'string' ? body : JSON.stringify(body)); }) as any;
    const now = at('2026-12-11T16:00:00Z') * 1000;
    const result = { timestamp: ['2026-07-01T13:30:00Z', '2026-12-09T14:30:00Z', '2026-12-10T14:30:00Z', '2026-12-11T14:30:00Z'].map(at), indicators: { quote: [{ open: [420.0199890136719, null, 7, 8] }] } };
    expect(await yahooOpens('BRK.B', feed({ chart: { result: [result] } }), now)).toEqual([['2026-07-01', 420.02], ['2026-12-10', 7]]);
    expect(urls[0]).toContain('/chart/BRK-B?');
    await expect(yahooOpens('X', feed({ chart: { result: null, error: { code: 'Not Found' } } }), now)).rejects.toThrow('no prices for X');
    for (const bad of ['blocked', {}, { chart: { result: [{}] } }]) await expect(yahooOpens('X', feed(bad), now)).rejects.toThrow('could not be read');
  });

  it('can be completed for one ticker, if the prices match', async () => {
    const days = ['07', '08', '09', '10'].map((d) => bar(`2026-12-${d}T00:00:00Z`, 100));
    const broker = { halfHours: async () => [bar('2026-12-10T14:30:00Z', 99)], candles: async () => days } as any;
    const store = new Store(':memory:');
    let found: [string, number][] = [['2026-12-07', 97], ['2026-12-08', 98], ['2026-12-09', 101], ['2026-12-10', 102]];
    const opens = new DayOpens(broker, store, () => at('2026-12-10T20:00:00Z') * 1000, async () => found);
    const us = { id: 1, symbol: 'A', name: 'A', market: 'us' as const };
    await opens.candles(us, 'OneDay', 4);
    expect(await opens.addOlder(us)).toEqual({ added: 3 });
    expect((await opens.candles(us, 'OneDay', 4)).map((c) => c.open)).toEqual([97, 98, 101, 99]);
    expect(await opens.addOlder(us)).toEqual({ added: 0 });
    found = [['2026-12-07', 20], ['2026-12-08', 100]];
    await expect(opens.addOlder({ ...us, id: 2 })).rejects.toThrow("don't match");
    expect(store.dayOpens(2).size).toBe(0);
    await expect(opens.addOlder({ ...us, market: 'always' })).rejects.toThrow('only for US');
  });

  it('are collected for all known US shares, one at a time', async () => {
    const asked: number[] = [];
    const broker = { halfHours: async (i: any) => { asked.push(i.id); return [{ ...bar(new Date().toISOString(), 10) }]; } } as any;
    const opens = new DayOpens(broker, new Store(':memory:'));
    opens.collect(() => [{ id: 1, symbol: 'A', name: '', market: 'us' }, { id: 2, symbol: 'B', name: '', market: 'always' }, { id: 3, symbol: 'C', name: '', market: 'us' }], 2);
    await vi.waitFor(() => expect(asked).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 20));
    opens.stop();
    expect(asked).toEqual([1, 3]);
  });
});

describe('formulas', () => {
  const DAY = 86400;
  const bar = (time: number, p: number): Candle => ({ time, open: p, high: p + 2, low: p - 2, close: p + 1, volume: 5 });
  const market = (data: Record<string, Candle[]>, watchlist = () => [] as any[]) => {
    const ids = Object.keys(data);
    return new Market({
      findInstrument: async (s: string) => (ids.includes(s) ? { id: ids.indexOf(s) + 1, symbol: s, name: `${s} Inc` } : null),
      candles: async (i: any, _: string, n: number) => data[i.symbol].slice(-n),
      quotes: async (all: any[]) => all.map((i) => ({ symbol: i.symbol, bid: data[i.symbol].at(-1)!.close, ask: 999, time: '2026-12-11T10:00:00', delayed: i.symbol === 'B' })),
    } as any, watchlist);
  };

  it('are worked out from the bars of the same time', async () => {
    const m = market({ A: [bar(1 * DAY, 10), bar(2 * DAY, 20), bar(4 * DAY, 40)], B: [bar(2 * DAY, 4), bar(3 * DAY, 5), bar(4 * DAY, 9)] });
    const i = await m.find('A / B');
    expect(i).toEqual({ id: 0, symbol: 'A/B', name: 'A Inc / B Inc' });
    const bars = await m.candles(i, 'OneDay', 10);
    expect(bars.map((c) => c.time)).toEqual([2 * DAY, 4 * DAY]);
    expect(bars[0]).toEqual({ time: 2 * DAY, open: 5, high: 9, low: 3.66667, close: 4.2 });
    expect(await m.candles(i, 'OneDay', 1)).toEqual(bars.slice(1));
  });

  it('match weeks that start at different hours, and keep high above low for 1/x', async () => {
    const monday = 4 * DAY;
    const m = market({ A: [bar(monday - 7200, 10), bar(monday + 7 * DAY - 7200, 10)], B: [bar(monday, 5), bar(monday + 8 * DAY, 5)] });
    expect(await m.candles(await m.find('A/B'), 'OneWeek', 5)).toHaveLength(2);
    const [c] = await m.candles(await m.find('1/A'), 'OneWeek', 5);
    expect(c.high).toBe(0.125);
    expect(c.low).toBe(0.0833333);
  });

  it('do not take over a single bar that was never adjusted for a split', async () => {
    const days = (prices: number[]) => prices.map((p, i) => bar((i + 1) * DAY, p));
    const m = market({ A: days([100, 1000, 100]), B: days([50, 50, 50]) });
    const bars = await m.candles(await m.find('A+B'), 'OneDay', 10);
    expect(Math.max(...bars.map((c) => c.high))).toBeLessThan(160);
  });

  it('keep their history, and only the running bar follows the price', async () => {
    let reads = 0;
    let price = 11;
    const start = Math.floor(Date.now() / 1000) - 60;
    const m = new Market({
      findInstrument: async (s: string) => ({ id: s === 'A' ? 1 : 2, symbol: s, name: s }),
      candles: async () => { reads++; return [bar(start - 3600, 10), bar(start, 10)]; },
      quotes: async (all: any[]) => all.map((i) => ({ symbol: i.symbol, bid: price, ask: price, time: '2026-12-11T10:00:00', delayed: false })),
    } as any, () => []);
    const i = await m.find('A+B');
    expect((await m.candles(i, 'OneHour', 1000)).at(-1)!.close).toBe(22);
    price = 30;
    await m.quotes([i]);
    const [newest] = await m.candles(i, 'OneHour', 1);
    expect([newest.close, newest.high]).toEqual([60, 60]);
    expect(reads).toBe(2);
  });

  it('have a price, and a missing ticker does not stop the others', async () => {
    const m = market({ A: [bar(DAY, 19)], B: [bar(DAY, 4)] });
    const quotes = await m.quotes([{ id: 1, symbol: 'A', name: '' }, { id: 0, symbol: 'A/B', name: '' }, { id: 0, symbol: 'A/GONE', name: '' }]);
    expect(quotes.map((q) => [q.symbol, q.bid, q.delayed])).toEqual([['A', 20, false], ['A/B', 4, true]]);
    await expect(m.find('A/GONE')).rejects.toThrow('GONE');
    await expect(m.find(Array.from({ length: 61 }, (_, i) => `A${i}`).join('+'))).rejects.toThrow('up to 60');
  });

  it('can be watched, drawn on and given an alarm, but not traded', async () => {
    const app = buildApp(new SimBroker(), new Store(':memory:'), { mode: 'sim', maxOrderUsd: 1000 });
    const send = (method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => app.inject({ method, url, headers, payload });
    const added = await send('POST', '/api/instruments', { symbol: 'aapl/spy' });
    expect(added.json().instruments).toEqual([{ id: 0, symbol: 'AAPL/SPY', name: expect.stringContaining('Apple / ') }]);
    const [quote] = (await app.inject({ url: '/api/quotes?symbols=AAPL%2FSPY', headers })).json();
    expect(quote.symbol).toBe('AAPL/SPY');
    for (const [interval, count] of [['OneMinute', 50], ['OneDay', 50], ['TwoDays', 50], ['TwoWeeks', 50], ['OneMonth', 50], ['ThreeMonths', 50], ['TwelveMonths', 10]] as const) {
      const bars = (await app.inject({ url: `/api/candles?symbol=AAPL%2FSPY&interval=${interval}&count=${count}`, headers })).json();
      expect(bars.length, interval).toBe(count);
    }
    const barsOf = async (interval: string) => (await app.inject({ url: `/api/candles?symbol=AAPL%2FSPY&interval=${interval}&count=1000`, headers })).json() as Candle[];
    const months = await barsOf('OneMonth');
    const year = (await barsOf('TwelveMonths')).at(-2)!;
    const inYear = months.filter((b) => new Date(b.time * 1000).getUTCFullYear() === new Date(year.time * 1000).getUTCFullYear());
    expect([year.open, year.high, year.low, year.close]).toEqual([inYear[0].open, Math.max(...inYear.map((b) => b.high)), Math.min(...inYear.map((b) => b.low)), inYear.at(-1)!.close]);
    expect((await send('PUT', '/api/alarms', { id: randomUUID(), symbol: 'AAPL/SPY', price: quote.bid * 2 })).json()).toMatchObject({ above: true });
    expect((await send('PUT', '/api/tv-symbols', { symbol: 'AAPL/SPY', tvSymbol: 'nasdaq:aapl/amex:spy' })).statusCode).toBe(200);
    for (const url of ['/api/orders', '/api/waiting']) expect((await send('POST', url, order({ symbol: 'AAPL/SPY', triggerRate: 1 }))).json().error, url).toMatch(/formula/);
  });
});

it('reads the Zacks rank once a day and keeps the days on which it changed', async () => {
  let calls = 0;
  const store = new Store(':memory:');
  const feed = (data: unknown, status = 200) => (async () => { calls++; return new Response(JSON.stringify(data), { status }); }) as typeof fetch;
  const day = (n: number) => new Date(2026, 11, n, 12).getTime();
  const read = (ticker: string, data: unknown, at = day(1), status = 200) => zacksRank(ticker, store, feed(data, status), at);
  expect(await read('AAPL', { AAPL: { zacks_rank: '3', pe_f1: '35.75' } })).toMatchObject({ rank: 3, forwardPe: 35.75 });
  expect((await read('AAPL', { AAPL: { zacks_rank: '1' } })).rank).toBe(3);
  expect(calls).toBe(1);
  await read('AAPL', { AAPL: { zacks_rank: '3' } }, day(2));
  expect((await read('AAPL', { AAPL: { zacks_rank: '1' } }, day(3))).history).toEqual([{ day: '2026-12-01', rank: 3 }, { day: '2026-12-03', rank: 1 }]);
  expect(await read('DRIP', { DRIP: { zacks_rank: '', pe_f1: '' } })).toEqual({ rank: null, forwardPe: null, history: [] });
  expect(await read('NONE', { NONE: { error: 'true' } })).toEqual({ rank: null, forwardPe: null, history: [] });
  await expect(read('X', {}, day(1), 500)).rejects.toThrow('could not be read');
  await expect(read('X', { X: { new_name: '3' } })).rejects.toThrow('could not be read');
  await expect(read('X', 'blocked')).rejects.toThrow('could not be read');
  store.close();
});

describe('real account', () => {
  /** scopes = what eToro says the key may do */
  const realBroker = (scopes: string[] = ['etoro-public:trade.real:read'], portfolio: object = {}) => {
    const calls: { method: string; path: string; body: any }[] = [];
    const key = { scopes };
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push({ method: init.method!, path: new URL(url).pathname, body: init.body ? JSON.parse(init.body as string) : undefined });
      const body = /\/me$/.test(url) ? { scopes: key.scopes } : /\/(pnl|portfolio)$/.test(url) ? { clientPortfolio: { credit: 500, orders: [], positions: [], ...portfolio } }
        : /close-orders\/\d/.test(url) ? { statusID: 3, positions: [{ rate: 110 }] } : /market-close/.test(url) ? { orderForClose: { orderID: 9 } }
        : /execution\/orders$/.test(url) ? { orderId: 77 } : /history/.test(url) ? [] : { results: [{ instrumentId: 1, symbol: 'AAPL', displayName: 'Apple', bid: 100, ask: 101 }] };
      return new Response(JSON.stringify(body));
    }) as unknown as typeof fetch;
    return { calls, key, writes: () => calls.filter((c) => c.method !== 'GET'), broker: new EtoroBroker('app', 'real-user', fetcher, 0, 'real') };
  };
  const WRITE = ['etoro-public:trade.real:read', 'etoro-public:trade.real:write'];
  const start = (real: ReturnType<typeof realBroker>, waitingCheckMs?: number) => {
    const [store, realStore] = [new Store(':memory:'), new Store(':memory:')];
    store.addInstrument(aapl);
    const app = buildApp(new SimBroker(), store, { mode: 'demo', maxOrderUsd: 1000, real: { broker: real.broker, store: realStore }, waitingCheckMs });
    const send = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, account?: string) => {
      const res = await app.inject({ method, url, headers: { ...headers, ...(account ? { 'x-account': account } : {}) }, payload });
      return { status: res.statusCode, ...res.json() };
    };
    return { app, store, realStore, send };
  };

  it('uses the real paths for everything', async () => {
    const position = { positionID: 1, instrumentID: 1, isBuy: true, amount: 50, openRate: 100, units: 0.5 };
    const { calls, writes, broker } = realBroker(WRITE, { positions: [position] });
    expect((await broker.account()).cash).toBe(500);
    await broker.history();
    expect(await broker.canTrade()).toBe(true);
    expect((await broker.placeOrder(order(), aapl)).orderId).toBe('77');
    await broker.cancelOrder('77');
    await broker.editPosition('1', { stopLoss: 90 }, {});
    expect(await broker.closePosition('1')).toMatchObject({ state: 'closed', closeRate: 110, profit: 5 });
    await broker.leverages(aapl);
    await broker.orderStatus('77');
    expect(writes().map((c) => `${c.method} ${c.path}`)).toEqual([
      'POST /api/v2/trading/execution/orders', 'DELETE /api/v2/trading/execution/orders/77', 'PATCH /api/v2/trading/positions/1',
      'POST /api/v1/trading/execution/market-close-orders/positions/1', 'POST /api/v2/trading/info/eligibility',
    ]);
    expect(calls.some((c) => c.path.includes('demo'))).toBe(false);
  });

  it('explains a refusal for lack of permission, and is certain that nothing was done', async () => {
    const broker = new EtoroBroker('a', 'u', (async () => new Response('{"title":"Forbidden"}', { status: 403 })) as unknown as typeof fetch, 0, 'real');
    await expect(broker.placeOrder(order(), aapl)).rejects.toMatchObject({ status: 403, outcomeUnknown: false, message: expect.stringContaining('may not trade with the real account') });
  });

  it('is only read while the key has no permission', async () => {
    const real = realBroker();
    const { send } = start(real);
    expect(await send('GET', '/api/state')).toMatchObject({ mode: 'demo', realAvailable: true });
    expect(await send('GET', '/api/account')).toMatchObject({ mode: 'demo', canTrade: true });
    expect(await send('POST', '/api/mode', { mode: 'real' })).toMatchObject({ mode: 'real' });
    expect(await send('GET', '/api/account')).toMatchObject({ mode: 'real', cash: 500, canTrade: false });
    for (const url of ['/api/orders', '/api/waiting']) expect((await send('POST', url, order(), 'real')).status).toBe(403);
    expect((await send('DELETE', '/api/positions/1', undefined, 'real')).status).toBe(403);
    expect(real.writes()).toEqual([]);
  });

  it('trades once the key may, which is asked when the account is switched', async () => {
    const real = realBroker();
    const { send, store, realStore } = start(real);
    await send('POST', '/api/mode', { mode: 'real' });
    expect((await send('GET', '/api/account')).canTrade).toBe(false);
    real.key.scopes = WRITE;
    expect((await send('GET', '/api/account')).canTrade).toBe(false);
    const asked = () => real.calls.filter((c) => c.path.endsWith('/me')).length;
    expect(asked()).toBe(1);
    for (const mode of ['demo', 'real']) await send('POST', '/api/mode', { mode });
    expect(asked()).toBe(3);
    expect((await send('GET', '/api/account')).canTrade).toBe(true);
    expect(await send('POST', '/api/orders', order(), 'real')).toMatchObject({ status: 200, orderId: '77' });
    expect((await send('POST', '/api/waiting', order(), 'real')).status).toBe(200);
    expect([realStore.openOrders().length, realStore.waiting().length, store.openOrders().length, store.waiting().length]).toEqual([1, 1, 0, 0]);
    expect(real.writes()).toHaveLength(1);
    // And back
    real.key.scopes = [];
    for (const mode of ['demo', 'real']) await send('POST', '/api/mode', { mode });
    expect((await send('POST', '/api/orders', order(), 'real')).status).toBe(403);
  });

  it('refuses what a page meant for the other account', async () => {
    const real = realBroker(WRITE);
    const { send } = start(real);
    expect((await send('POST', '/api/orders', order(), 'real')).status).toBe(409);
    await send('POST', '/api/mode', { mode: 'real' });
    for (const account of ['demo', undefined]) {
      expect((await send('POST', '/api/orders', order(), account)).status).toBe(409);
      expect((await send('DELETE', '/api/positions/1', undefined, account)).status).toBe(409);
    }
    expect(real.writes()).toEqual([]);
  });

  it('keeps alarms and messages of its orders where the app reads them', async () => {
    const [main, own] = [new Store(':memory:'), new Store(':memory:')];
    const request = order({ alarm: 120, market: true });
    own.logOrder(request);
    own.updateOrder(request.requestId, 'pending', '7');
    let state = 'rejected';
    const broker = { account: async () => ({ cash: 0, invested: 0, copyProfit: 0, orders: [], positions: [] }), orderStatus: async () => ({ orderId: '7', state }), findOrder: async () => null } as any;
    const trading = new Trading(broker, own, 1000, 0, main, 'Real account: ');
    await trading.account();
    expect(main.corporateEvents()[0].text).toMatch(/^Real account: AAPL/);
    expect([own.corporateEvents().length, own.waiting().length, main.waiting().length]).toEqual([0, 1, 0]);
    state = 'filled';
    const second = order({ alarm: 130 });
    own.logOrder(second);
    own.updateOrder(second.requestId, 'pending', '8');
    await trading.account();
    expect([main.alarms().map((a) => a.price), own.alarms()]).toEqual([[130], []]);
  });

  it('shows the account that was shown before a restart', async () => {
    const store = new Store(':memory:');
    const real = { broker: realBroker().broker, store: new Store(':memory:') };
    const start = () => buildApp(new SimBroker(), store, { mode: 'demo', maxOrderUsd: 1000, real });
    const shown = async (app: ReturnType<typeof start>) => (await app.inject({ url: '/api/state', headers })).json().mode;
    const first = start();
    await first.inject({ method: 'POST', url: '/api/mode', headers, payload: { mode: 'real' } });
    expect(await shown(start())).toBe('real');
    await first.inject({ method: 'POST', url: '/api/mode', headers, payload: { mode: 'demo' } });
    expect(await shown(start())).toBe('demo');
    // Without the real account's key it can only be the demo account
    expect(await shown(buildApp(new SimBroker(), store, { mode: 'demo', maxOrderUsd: 1000 }))).toBe('demo');
  });

  it('says what is missing without a key for the real account', async () => {
    const app = buildApp(new SimBroker(), new Store(':memory:'), { mode: 'demo', maxOrderUsd: 1000 });
    const res = await app.inject({ method: 'POST', url: '/api/mode', headers, payload: { mode: 'real' } });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain('MODE=demo');
  });
});

describe('notifications', () => {
  it('lists all of eToro\'s notifications and still finds the price alerts among them', async () => {
    const messages = [
      { messageId: 'a', publishDate: '2026-12-11T14:00:00Z', notificationType: 'PriceAlert', message: '$DRIP just hit 46.0000', readStatus: 'New', actionLink: '/markets/DRIP?InstrumentSymbol=DRIP' },
      { messageId: 'b', publishDate: '2026-12-11T15:00:00Z', notificationType: 'BuyStopLossReached', message: 'Your stop loss on AAPL was reached', readStatus: 'Seen', imageTitle: 'AAPL' },
    ];
    const broker = new EtoroBroker('k', 'u', (async () => new Response(JSON.stringify({ messages }))) as typeof fetch);
    const store = new Store(':memory:');
    const alerts = new EtoroAlerts(broker, store);
    await alerts.check(Date.parse('2026-12-11T15:01:00Z'));
    expect(alerts.latest.map((n) => [n.id, n.type, n.symbol])).toEqual([['a', 'PriceAlert', 'DRIP'], ['b', 'BuyStopLossReached', 'AAPL']]);
    expect(alerts.unseen()).toEqual([{ id: 'a', symbol: 'DRIP', price: 46, reached: Date.parse('2026-12-11T14:00:00Z') }]);
  });

  it('tells about a position that appears, but not about old ones found at the start', async () => {
    const store = new Store(':memory:');
    const positions: Record<string, unknown>[] = [{ positionId: 'old', symbol: 'AAPL', side: 'buy', openRate: 1, amount: 10, units: 10, opened: '2020-01-01T00:00:00Z' }];
    const broker = { account: async () => ({ cash: 0, invested: 0, copyProfit: 0, orders: [], positions }) } as any;
    const trading = new Trading(broker, store, 1000);
    await trading.account();
    expect(trading.fills()).toEqual([]);
    positions.push({ positionId: 'new', symbol: 'BTC', side: 'sellShort', openRate: 50, amount: 20, units: 0.4, opened: new Date().toISOString() });
    await trading.account();
    expect(trading.fills()).toMatchObject([{ positionId: 'new', symbol: 'BTC', side: 'sellShort', amount: 20, rate: 50 }]);
    await trading.account();
    expect(trading.fills()).toHaveLength(1);
  });

  it('knows which fills came from limit orders, and which futures positions are gone', async () => {
    const store = new Store(':memory:');
    let orders: Record<string, unknown>[] = [{ orderId: 'o1', symbol: 'AAPL', side: 'buy', triggerRate: 100, amount: 50 }];
    const positions: Record<string, unknown>[] = [{ positionId: 'f', symbol: 'GOLD.FUT', side: 'buy', openRate: 1, amount: 10, units: 10, opened: '2020-01-01T00:00:00Z' }];
    const broker = { account: async () => ({ cash: 0, invested: 0, copyProfit: 0, orders, positions }) } as any;
    const trading = new Trading(broker, store, 1000);
    await trading.account();
    orders = [];
    const now = new Date().toISOString();
    positions.splice(0, 1,
      { positionId: 'limit', symbol: 'AAPL', side: 'buy', openRate: 100, amount: 50, units: 0.5, opened: now, orderId: 'o1' },
      { positionId: 'market', symbol: 'TSLA', side: 'buy', openRate: 300, amount: 50, units: 0.2, opened: now, orderId: 'm9' });
    await trading.account();
    expect(trading.fills().map((f) => [f.positionId, f.limit]).sort()).toEqual([['limit', true], ['market', false]]);
    expect(trading.goneFutures()).toMatchObject([{ positionId: 'f', symbol: 'GOLD.FUT' }]);
    trading.settleFutures(['f']);
    expect(trading.goneFutures()).toEqual([]);
  });

  it('lists only the shown account\'s notifications, and counts as new only what came after the list was opened', async () => {
    const store = new Store(':memory:');
    const event = (id: string, extra: Record<string, unknown> = {}) => store.addCorporateEvent({ id, symbol: 'AAPL', kind: 'near', text: `AAPL ${id}`, time: 1000, ...extra } as any);
    event('near:main:p1:stopLoss:1');
    event('near:real:p2:stopLoss:1');
    event('w1', { kind: 'waiting', text: 'Real account: AAPL refused', account: 'real' });
    event('s1', { kind: 'split' });
    const app = buildApp(new SimBroker(), store, { mode: 'sim', maxOrderUsd: 1000 });
    const get = async () => (await app.inject({ url: '/api/notifications', headers })).json();
    expect((await get()).corporate.map((e: { id: string }) => e.id).sort()).toEqual(['near:main:p1:stopLoss:1', 's1']);
    expect((await get()).seen).toBe(0);
    await app.inject({ method: 'POST', url: '/api/notifications/seen', headers, payload: { time: 5000 } });
    await app.inject({ method: 'POST', url: '/api/notifications/seen', headers, payload: { time: 4000 } });
    expect((await get()).seen).toBe(5000);
  });
});

describe('overnight fees per day', () => {
  const DAY = 86_400_000;
  const setup = (fees: number) => {
    const store = new Store(':memory:');
    const position = { positionId: 'p', symbol: 'AAPL', side: 'buy', openRate: 1, amount: 10, units: 10, fees, opened: new Date(Date.now() - 4 * DAY).toISOString() };
    const broker = { account: async () => ({ cash: 0, invested: 0, copyProfit: 0, orders: [], positions: [position] }) } as any;
    return { store, trading: new Trading(broker, store, 1000) };
  };

  it('uses the average since opening until the app has watched a position for a day', async () => {
    const { trading } = setup(8);
    expect((await trading.account()).positions[0]).toMatchObject({ dailyFee: expect.closeTo(2), dailyFeeFrom: 'opened' });
  });

  it('then uses the change over the last 7 days', async () => {
    const { store, trading } = setup(8);
    store.saveFeeSnapshot('p', 'old', 1, Date.now() - 8 * DAY);
    store.saveFeeSnapshot('p', 'older', 0, Date.now() - 9 * DAY);
    expect((await trading.account()).positions[0]).toMatchObject({ dailyFee: expect.closeTo(7 / 8), dailyFeeFrom: 'week' });
  });
});

describe('read notifications', () => {
  it('remembers what was marked as read, and takes over what was read on eToro', async () => {
    const messages = [
      { messageId: 'a', publishDate: '2026-12-11T14:00:00Z', notificationType: 'X', message: 'one', readStatus: 'Read' },
      { messageId: 'b', publishDate: '2026-12-11T15:00:00Z', notificationType: 'X', message: 'two', readStatus: 'Seen' },
    ];
    const found = await new EtoroBroker('k', 'u', (async () => new Response(JSON.stringify({ messages }))) as typeof fetch).notifications();
    expect(found.map((n) => [n.id, n.read, n.unread])).toEqual([['a', true, false], ['b', false, false]]);

    const app = buildApp(new SimBroker(), new Store(':memory:'), { mode: 'sim', maxOrderUsd: 1000 });
    const get = async () => (await app.inject({ url: '/api/notifications', headers })).json();
    expect((await get()).read).toEqual([]);
    await app.inject({ method: 'POST', url: '/api/notifications/read', headers, payload: { ids: ['fill:1', 'etoro:b'] } });
    await app.inject({ method: 'POST', url: '/api/notifications/read', headers, payload: { ids: ['fill:1'] } });
    expect((await get()).read.sort()).toEqual(['etoro:b', 'fill:1']);
    await app.inject({ method: 'POST', url: '/api/notifications/read', headers, payload: { ids: ['etoro:b', 'etoro:a'], read: false } });
    expect(await get()).toMatchObject({ read: ['fill:1'] });
    expect((await get()).unread.sort()).toEqual(['etoro:a', 'etoro:b']);
  });
});
