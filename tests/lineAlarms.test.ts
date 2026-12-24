import { describe, expect, it } from 'vitest';
import { Alarms } from '../server/alarms';
import { Store } from '../server/store';
import { barIndex, drawingAt, indicatorKey, indicatorValues, readIndicatorKey } from '../shared/lineAlarms';
import { defaultStyle } from '../shared/drawings';
import { INTERVALS, type Candle, type Interval } from '../shared/types';

const HOUR = 3_600_000;
const START = Date.UTC(2026, 11, 14, 10, 0, 30);
const hourOf = (ms: number) => Math.floor(ms / HOUR) * 3600;

/** Hourly bars at 100, around the clock, and one ticker whose bid can be set */
function world() {
  const w = { now: START, bid: 99, store: new Store(':memory:'), read: 0 };
  const find = async (symbol: string) => ({ id: 1, symbol, name: symbol });
  const quotes = async (list: { symbol: string }[]) => list.map(({ symbol }) => ({ symbol, bid: w.bid, ask: w.bid + 1, time: '', delayed: false }));
  const bars = async (_: unknown, interval: Interval, count: number): Promise<Candle[]> => {
    w.read++;
    const length = INTERVALS[interval].seconds;
    const newest = Math.floor(w.now / 1000 / length) * length;
    return Array.from({ length: count }, (_, i) => ({ time: newest - (count - 1 - i) * length, open: 100, high: 100, low: 100, close: 100 }));
  };
  const start = () => new Alarms(w.store, find, quotes, bars, () => w.now, bars);
  return { w, start, alarm: (id: string) => w.store.alarms().find((a) => a.id === id) };
}

describe('alarms on lines', () => {
  it('follow a sloped trend line by bars, and ring when the price reaches it', async () => {
    const { w, start, alarm } = world();
    const newest = hourOf(START);
    const id = '4b8f2c1e-0000-4000-8000-000000000001';
    w.store.saveDrawing({ id, symbol: 'BTC', groupId: 'general', type: 'trend', points: [{ time: newest - 10 * 3600, price: 92 }, { time: newest - 5 * 3600, price: 97 }], style: defaultStyle('trend'), upTo: 'TwelveMonths' });
    const alarms = start();
    const set = await alarms.save('line', 'BTC', 0, { interval: 'OneHour', log: false, drawing: id });
    expect(set.price).toBeCloseTo(102);
    expect(set.above).toBe(true);
    // Two hours later the line is at 104 (the bars stay at 100): 103 isn't enough
    w.now += 2 * HOUR;
    w.bid = 103;
    await alarms.check();
    expect(alarm('line')!.price).toBeCloseTo(104);
    expect(alarm('line')!.triggered).toBeUndefined();
    w.bid = 104.5;
    w.now += 1000;
    await alarms.check();
    expect(alarm('line')!.triggered).toBe(w.now);
  });

  it('are set anew from the side of the price when the line is moved, and go with a deleted drawing', async () => {
    const { w, start, alarm } = world();
    const newest = hourOf(START);
    const id = '4b8f2c1e-0000-4000-8000-000000000002';
    const draw = (price: number) => w.store.saveDrawing({ id, symbol: 'BTC', groupId: 'general', type: 'hline', points: [{ time: newest, price }], style: defaultStyle('hline'), upTo: 'TwelveMonths' });
    draw(110);
    const alarms = start();
    await alarms.save('h', 'BTC', 0, { interval: 'OneHour', log: false, drawing: id });
    expect(alarm('h')!.above).toBe(true);
    draw(90);
    w.now += 1000;
    await alarms.check();
    expect(alarm('h')).toMatchObject({ price: 90, above: false });
    expect(alarm('h')!.triggered).toBeUndefined();
    w.store.deleteDrawing(id);
    w.now += 1000;
    await alarms.check();
    expect(alarm('h')).toBeUndefined();
  });

  it('follow an indicator with the price now as the newest close', async () => {
    const { w, start, alarm } = world();
    const alarms = start();
    // SMA 4 of 100, 100, 100 and the bid 96: 99, above the price
    w.bid = 96;
    const set = await alarms.save('sma', 'BTC', 0, { interval: 'OneHour', log: false, indicator: { key: 'sma', n: 4 } });
    expect(set.price).toBeCloseTo(99);
    expect(set.above).toBe(true);
    w.bid = 100;
    w.now += 1000;
    await alarms.check();
    expect(alarm('sma')!.triggered).toBe(w.now);
  });

  it('reads the bars again only now and then', async () => {
    const { w, start } = world();
    const alarms = start();
    await alarms.save('sma', 'BTC', 0, { interval: 'OneHour', log: false, indicator: { key: 'sma', n: 4 } });
    const read = w.read;
    for (let i = 0; i < 5; i++) { w.now += 3000; await alarms.check(); }
    expect(w.read).toBe(read);
  });
});

describe('line geometry', () => {
  it('is straight by bars, also on a log scale through both points', () => {
    const bars: Candle[] = [0, 1, 2, 3].map((i) => ({ time: i * 3600, open: 1, high: 1, low: 1, close: 1 }));
    const index = barIndex(bars, 'OneHour');
    const points = [{ time: 0, price: 10 }, { time: 3600, price: 20 }];
    expect(drawingAt('trend', points, false, index, 3)).toBeCloseTo(40);
    expect(drawingAt('trend', points, true, index, 3)).toBeCloseTo(80);
  });

  it('keys of indicator lines read back', () => {
    for (const l of [{ key: 'sma', n: 50 }, { key: 'bb', n: -2 }, { key: 'gaussian', edge: 'upper' }] as const) expect(readIndicatorKey(indicatorKey(l))).toEqual(l);
    expect(readIndicatorKey('ind:rsi:14')).toBeNull();
    const bars: Candle[] = [1, 2, 3, 4].map((close, i) => ({ time: i * 86400, open: close, high: close, low: close, close }));
    expect(indicatorValues({ key: 'sma', n: 2 }, bars, 'OneDay').at(-1)).toBe(3.5);
  });
});
