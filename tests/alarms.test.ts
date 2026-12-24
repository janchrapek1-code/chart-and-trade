import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { Alarms, watchFrom } from '../server/alarms';
import { Store } from '../server/store';
import { INTERVALS, type BaseInterval, type Candle } from '../shared/types';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const START = Date.UTC(2026, 11, 14, 10, 0, 30);

/** A price of 100 each minute, except where `spikes` has another extreme */
function world(id = 1) {
  const w = {
    now: START, bid: 100, spikes: new Map<number, { high?: number; low?: number; close?: number }>(), asked: [] as BaseInterval[],
    fails: new Set<BaseInterval>(), during: null as null | (() => void), store: new Store(':memory:'),
  };
  const find = async (symbol: string) => {
    if (symbol === 'GONE') throw new Error('not found');
    return { id, symbol, name: symbol };
  };
  const quotes = async (list: { symbol: string }[]) => list.map(({ symbol }) => ({ symbol, bid: w.bid, ask: w.bid + 1, time: '', delayed: false }));
  const candles = async (_: unknown, interval: BaseInterval, count: number): Promise<Candle[]> => {
    w.asked.push(interval);
    w.during?.();
    if (w.fails.has(interval)) throw new Error('refused');
    const length = INTERVALS[interval].seconds;
    const newest = Math.floor(w.now / 1000 / length) * length;
    return Array.from({ length: count }, (_, i) => {
      const time = newest - (count - 1 - i) * length;
      const c: Candle = { time, open: 100, high: 100, low: 100, close: 100 };
      for (const [at, s] of w.spikes) if (at >= time * 1000 && at < (time + length) * 1000) {
        c.high = Math.max(c.high, s.high ?? 100);
        c.low = Math.min(c.low, s.low ?? 100);
        c.close = s.close ?? c.close;
      }
      return c;
    });
  };
  /** A new one is the app after a start */
  const start = () => new Alarms(w.store, find, quotes, candles, () => w.now);
  return { w, start, alarm: (id = 'a') => w.store.alarms().find((a) => a.id === id)! };
}

describe('alarms touched while the app was off', () => {
  it('reports a touch that went back, with its time', async () => {
    const { w, start, alarm } = world();
    const first = start();
    await first.save('up', 'AAPL', 110);
    await first.save('down', 'AAPL', 90);
    w.spikes.set(START + 2 * HOUR, { high: 111 });
    w.spikes.set(START + 3 * HOUR, { low: 89 });
    w.now += 5 * HOUR;
    await start().check();
    expect(alarm('up').triggered).toBe(w.now);
    expect(Math.abs(alarm('up').missed! - (START + 2 * HOUR))).toBeLessThanOrEqual(MINUTE);
    expect(Math.abs(alarm('down').missed! - (START + 3 * HOUR))).toBeLessThanOrEqual(MINUTE);
    expect(w.asked).toEqual(['OneMinute']);
  });

  it('also after a restart of seconds, but not for what was before the alarm was set', async () => {
    const { w, start, alarm } = world();
    w.spikes.set(START - 20_000, { high: 120 });
    await start().save('new', 'AAPL', 110);
    w.now += 8000;
    await start().check();
    expect(alarm('new').triggered).toBeUndefined();
    w.spikes.clear();
    w.now += 2 * MINUTE;
    const before = start();
    await before.check();
    w.spikes.set(w.now + 2000, { high: 112 });
    w.now += 8000;
    await start().check();
    expect(alarm('new').missed).toBeDefined();
  });

  it('looks at no bars while it watches, and at them after the PC slept', async () => {
    const { w, start, alarm } = world();
    const app = start();
    await app.save('a', 'AAPL', 110);
    for (let i = 0; i < 20; i++) { w.now += 3000; await app.check(); }
    expect(w.asked).toEqual([]);
    w.spikes.set(w.now + HOUR, { high: 110 });
    w.now += 2 * HOUR;
    await app.check();
    expect(alarm().missed).toBeDefined();
  });

  it('gives the time also if the price is still beyond', async () => {
    const { w, start, alarm } = world();
    await start().save('a', 'AAPL', 110);
    w.spikes.set(START + HOUR, { high: 115, close: 115 });
    w.bid = 116;
    w.now += 2 * HOUR;
    await start().check();
    expect(Math.abs(alarm().missed! - (START + HOUR))).toBeLessThanOrEqual(MINUTE);
  });

  it('takes longer bars for longer absences', async () => {
    const { w, start, alarm } = world();
    await start().save('a', 'AAPL', 110);
    w.spikes.set(START + 100 * DAY, { high: 111 });
    w.now += 300 * DAY;
    await start().check();
    expect(w.asked).toEqual(['OneDay']);
    expect(Math.abs(alarm().missed! - (START + 100 * DAY))).toBeLessThanOrEqual(DAY);
  });

  it('takes the next size where a source lacks one', async () => {
    const { w, start, alarm } = world();
    await start().save('a', 'AAPL', 110);
    w.fails.add('OneMinute');
    w.spikes.set(START + HOUR, { high: 111 });
    w.now += 2 * HOUR;
    await start().check();
    expect(alarm().missed).toBeDefined();
    expect(w.asked).toEqual(['OneMinute', 'FiveMinutes']);
  });

  it('asks again later if no bars could be read, still rings at the price, and keeps the gap', async () => {
    const { w, start, alarm } = world();
    const first = start();
    await first.save('a', 'AAPL', 110);
    await first.save('b', 'AAPL', 130);
    w.spikes.set(START + HOUR, { high: 131 });
    for (const i of ['OneMinute', 'FiveMinutes', 'FifteenMinutes', 'OneHour', 'FourHours', 'OneDay'] as const) w.fails.add(i);
    w.bid = 112;
    w.now += 2 * HOUR;
    const app = start();
    await app.check();
    expect([!!alarm('a').triggered, !!alarm('b').triggered]).toEqual([true, false]);
    const asked = w.asked.length;
    w.now += 3000;
    await app.check();
    expect(w.asked.length).toBe(asked);
    w.fails.clear();
    w.now += 31_000;
    await app.check();
    expect(alarm('b').missed).toBeDefined();
  });

  it('leaves an alarm alone that was moved or deleted while the bars were read', async () => {
    const { w, start, alarm } = world();
    const first = start();
    await first.save('a', 'AAPL', 110);
    await first.save('b', 'AAPL', 110);
    w.spikes.set(START + HOUR, { high: 120 });
    w.now += 2 * HOUR;
    w.during = () => {
      w.store.saveAlarm({ ...alarm('a'), price: 125 });
      w.store.deleteAlarm('b');
      w.during = null;
    };
    await start().check();
    expect(w.store.alarms()).toMatchObject([{ id: 'a', price: 125 }]);
    expect(alarm('a').triggered).toBeUndefined();
  });

  it('watches a price changed by a split from then on', async () => {
    const { w, start, alarm } = world();
    await start().save('a', 'AAPL', 300);
    w.spikes.set(START + HOUR, { high: 151 });
    w.now += 2 * HOUR;
    w.store.saveAlarm({ ...alarm(), price: 150 });
    await start().check();
    expect(alarm().triggered).toBeUndefined();
  });

  it('counts only closes of formulas', async () => {
    const { w, start, alarm } = world(0);
    await start().save('a', 'AAPL/SPY', 110);
    w.spikes.set(START + HOUR, { high: 120 });
    w.now += 2 * HOUR;
    await start().check();
    expect(alarm().triggered).toBeUndefined();
    w.spikes.set(w.now + HOUR, { high: 120, close: 112 });
    w.now += 2 * HOUR;
    await start().check();
    expect(alarm().missed).toBeDefined();
  });

  it('watches an alarm from before this existed from the first look on', async () => {
    const { w, start, alarm } = world();
    w.store.saveAlarm({ id: 'a', symbol: 'AAPL', price: 110, above: true, created: START - DAY });
    w.spikes.set(START - HOUR, { high: 120 });
    await start().check();
    expect(alarm().triggered).toBeUndefined();
    w.spikes.set(START + HOUR, { high: 120 });
    w.now += 2 * HOUR;
    await start().check();
    expect(alarm().missed).toBeDefined();
  });

  it('counts for the alarm of an order from when it was filled', async () => {
    const { w, start, alarm } = world();
    w.store.saveAlarm({ id: 'a', symbol: 'AAPL', price: 110, above: true, created: START + 3 * HOUR });
    watchFrom(w.store, alarm(), START + HOUR);
    w.spikes.set(START + 2 * HOUR, { high: 111 });
    w.now += 3 * HOUR;
    await start().check();
    expect(alarm().missed).toBeDefined();
  });

  it('is not stopped by a ticker that is gone', async () => {
    const { w, start, alarm } = world();
    w.store.saveAlarm({ id: 'x', symbol: 'GONE', price: 5, above: true, created: START });
    w.store.saveAlarm({ id: 'a', symbol: 'AAPL', price: 110, above: true, created: START });
    w.bid = 111;
    await start().check();
    expect(alarm().triggered).toBe(START);
  });

  it('forgets the missed time when set again', async () => {
    const { w, start, alarm } = world();
    await start().save('a', 'AAPL', 110);
    w.spikes.set(START + HOUR, { high: 120 });
    w.now += 2 * HOUR;
    const app = start();
    await app.check();
    await app.save('a', 'AAPL', 110);
    expect([alarm().triggered, alarm().missed]).toEqual([undefined, undefined]);
    w.now += 3000;
    await app.check();
    expect(alarm().triggered).toBeUndefined();
  });

  it('adds its column to an older database, and leaves the looks out of backups', () => {
    const folder = mkdtempSync(join(tmpdir(), 'alarms-'));
    try {
      const file = join(folder, 'old.db');
      const old = new DatabaseSync(file);
      old.exec(`CREATE TABLE alarms (id TEXT PRIMARY KEY, symbol TEXT NOT NULL, price REAL NOT NULL, above INTEGER NOT NULL, created INTEGER NOT NULL,
        triggered INTEGER, seen INTEGER NOT NULL DEFAULT 0); INSERT INTO alarms VALUES ('a', 'GOLD', 4000, 1, 5, NULL, 0)`);
      old.close();
      const store = new Store(file);
      expect(store.alarms()).toEqual([{ id: 'a', symbol: 'GOLD', price: 4000, above: true, created: 5 }]);
      store.saveAlarm({ ...store.alarms()[0], triggered: 9, missed: 7 });
      expect(store.alarms()[0].missed).toBe(7);
      store.saveSetting('alarms-looked', '{}');
      expect(JSON.stringify(store.dump())).not.toContain('alarms-looked');
      (store as any).db.close();
    } finally { rmSync(folder, { recursive: true, force: true }); }
  });
});
