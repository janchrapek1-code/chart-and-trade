import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Backups } from '../server/backup';
import { Corporate, describeSplit, importantFilings, isAdjusted, shareAtYahoo } from '../server/corporate';
import { Store } from '../server/store';
import { defaultStyle, measureLines } from '../shared/drawings';
import { splitsSince } from '../shared/positions';
import type { Drawing, Instrument } from '../shared/types';

const DAY = 86_400_000;
const us = (symbol: string, id = 1): Instrument => ({ id, symbol, name: symbol, market: 'us' });
const drawing = (store: Store, symbol: string, price: number, id = `d-${symbol}`): Drawing =>
  ({ id, symbol, groupId: store.groups()[0].id, type: 'hline', points: [{ time: 1, price }], style: defaultStyle('hline'), upTo: 'OneMonth' } as Drawing);

it('measures the change, the bars and time, and the volume in between', () => {
  const candles = [0, 1, 2, 3].map((i) => ({ time: i * 3600, open: 1, high: 1, low: 1, close: 1, volume: 1000 }));
  const view = { candles, times: candles.map((c) => c.time), step: 3600, format: (n: number) => n.toFixed(2) } as any;
  const at = (i: number, price: number) => ({ time: i * 3600, price });
  expect(measureLines([at(1, 100), at(3, 110)], view)).toEqual(['+10.00 (+10.00%)', '2 bars, 2h', 'Vol 3K']);
  expect(measureLines([at(3, 110), at(2, 99)], view).slice(0, 2)).toEqual(['−11.00 (−10.00%)', '−1 bar, −1h']);
});

describe('backups', () => {
  let folder: string;
  beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'backup-')); });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));
  const filled = () => {
    const store = new Store(':memory:');
    store.addInstrument(us('AAPL'));
    store.addList('Mine', [{ symbol: 'AAPL' }, { section: 'Ünï "x"' }]);
    store.saveDrawing(drawing(store, 'AAPL', 100));
    store.saveNote({ id: 'n', symbol: 'AAPL', title: 't', text: 'line\nline', created: 1, modified: 2 });
    store.saveSetting('backup-every', 'weekly');
    return store;
  };

  it('brings everything back from the text file, and keeps what was there in another one', () => {
    const from = filled();
    const text = new Backups({ demo: from }, folder).text();
    const to = new Store(':memory:');
    to.addList('Other', []);
    to.logOrder({ requestId: 'r', symbol: 'AAPL', side: 'buy', triggerRate: 1, amount: 50 });
    const { saved } = new Backups({ demo: to }, folder).import(JSON.parse(text));
    const [a, b] = [from.dump().tables, to.dump().tables];
    for (const t of ['lists', 'watchlist', 'drawings', 'groups', 'notes']) expect(b[t]).toEqual(a[t]);
    expect(b.order_log.rows).toHaveLength(1);
    expect(readFileSync(join(folder, saved), 'utf8')).toContain('"Other"');
    expect(to.setting('backup-every')).toBeUndefined();
  });

  it('changes nothing when the file is damaged or of something else', () => {
    const store = filled();
    const before = store.dump();
    const b = new Backups({ demo: store }, folder);
    const good = JSON.parse(b.text());
    expect(() => b.import({})).toThrow('not a backup');
    expect(() => b.import({ ...good, databases: { sim: good.databases.demo } })).toThrow('no data for this mode');
    const bad = structuredClone(good);
    bad.databases.demo.tables.lists.rows[0][bad.databases.demo.tables.lists.columns.indexOf('items')] = '[{"sym';
    expect(() => b.import(bad)).toThrow('nothing was changed');
    expect(store.dump()).toEqual(before);
  });

  it('writes one when it is due and keeps the newest ten', () => {
    let now = Date.parse('2026-12-01T00:00:00Z');
    const store = new Store(':memory:');
    const b = new Backups({ demo: store }, folder, () => now);
    const check = () => {
      const old = readdirSync(folder);
      b.check();
      for (const f of readdirSync(folder)) if (!old.includes(f)) utimesSync(join(folder, f), now / 1000, now / 1000);
    };
    check(); now += DAY / 2; check();
    expect(readdirSync(folder)).toHaveLength(1);
    for (let i = 0; i < 12; i++) { now += DAY; check(); }
    expect(readdirSync(folder)).toHaveLength(10);
    store.saveSetting('backup-every', 'off');
    const newest = b.view().last;
    now += 30 * DAY; check();
    expect(b.view().last).toBe(newest);
  });
});

describe('corporate actions', () => {
  it('knows shares at Yahoo, and nothing else', () => {
    expect([us('AAPL.RTH'), us('BRK.B'), { ...us('BP.L'), market: 'stock' }, { ...us('01810.HK'), market: 'stock' }, { ...us('BTC'), market: 'always' }].map((i) => shareAtYahoo(i as Instrument)))
      .toEqual(['AAPL', 'BRK-B', 'BP.L', '1810.HK', null]);
  });
  it('names splits, consolidations and spin-offs', () => {
    expect(describeSplit({ numerator: 10, denominator: 1 })).toBe('10-for-1 share split');
    expect(describeSplit({ numerator: 3, denominator: 2 })).toBe('3-for-2 share split');
    expect(describeSplit({ numerator: 1, denominator: 5 })).toBe('1-for-5 share consolidation');
    expect(describeSplit({ numerator: 1253, denominator: 1000 })).toContain('spin-off');
  });
  const split = Date.parse('2026-12-10T14:30:00Z') / 1000;
  const days = ['2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'];
  it('sees whether the broker changed its older prices', () => {
    const yahoo = days.map((day) => ({ day, close: 10 }));
    const broker = (before: number) => days.map((day) => ({ day, close: day < '2026-12-10' ? before : 10 }));
    const at = { time: split, ratio: 10 };
    expect(isAdjusted(broker(10), yahoo, at)).toBe(true);
    expect(isAdjusted(broker(100), yahoo, at)).toBe(false);
    expect(isAdjusted(broker(37), yahoo, at)).toBe(null);
    expect(isAdjusted([], yahoo, at)).toBe(null);
  });
  it('counts only splits after a close that the chart shows adjusted', () => {
    const list = [{ time: 1_000_000, ratio: 4, adjusted: true }, { time: 2_000_000, ratio: 10, adjusted: true }, { time: 3_000_000, ratio: 1.3, adjusted: false }];
    expect([0, 1_500_000, 2_000_000, 2_500_000].map((t) => splitsSince(list, t))).toEqual([40, 10, 1, 1]);
  });

  const setup = (before: number) => {
    const [store, real] = [new Store(':memory:'), new Store(':memory:')];
    const s = { now: Date.parse('2026-12-09T12:00:00Z'), before, splits: {} as object, backups: 0 };
    const fetcher = (async () => Response.json({ chart: { result: [{
      meta: { gmtoffset: -18000 }, timestamp: days.map((d) => Date.parse(`${d}T14:30:00Z`) / 1000), indicators: { quote: [{ close: days.map(() => 10) }] }, events: { splits: s.splits },
    }] } })) as typeof fetch;
    const corporate = new Corporate(store, {
      held: async () => [], find: async (x) => us(x), quotes: async () => [], describe: async () => [], stores: [store, real], backup: () => { s.backups++; }, fetcher, now: () => s.now,
      candles: async () => days.map((d) => ({ time: Date.parse(`${d}T00:00:00Z`) / 1000, open: 1, high: 1, low: 1, close: d < '2026-12-10' ? s.before : 10 })),
    });
    store.saveDrawing(drawing(store, 'NVDA', 100));
    store.saveDrawing(drawing(store, 'AAPL', 100));
    store.saveAlarm({ id: 'old', symbol: 'NVDA', price: 90, above: false, created: s.now - DAY });
    const happen = () => {
      s.now = Date.parse('2026-12-11T12:00:00Z');
      s.splits = { [split]: { date: split, numerator: 10, denominator: 1 } };
    };
    const price = (x: string) => store.drawings(x)[0].points[0].price;
    return { store, real, corporate, s, happen, price };
  };

  it('also moves the waiting orders of the real account, and puts them back', async () => {
    const { store, real, corporate, s, happen } = setup(10);
    await corporate.check(us('NVDA'));
    real.saveWaiting({ id: 'r', symbol: 'NVDA', side: 'buy', triggerRate: 80, amount: 50, stopLoss: 70 });
    (real as any).db.prepare('UPDATE waiting SET created = ?').run('2026-12-09T10:00:00Z');
    happen();
    await corporate.check(us('NVDA'));
    expect([real.waiting()[0], s.backups]).toMatchObject([{ triggerRate: 8, stopLoss: 7 }, 1]);
    const event = store.corporateEvents().find((e) => e.undo)!;
    expect(event.text).toContain('1 waiting order');
    corporate.undo(event.id);
    expect(real.waiting()[0]).toMatchObject({ triggerRate: 80, stopLoss: 70 });
  });

  it('moves drawings and alarms after a split, once, and can put them back', async () => {
    const { store, corporate, s, happen, price } = setup(10);
    await corporate.check(us('NVDA'));
    happen();
    // Set off by the split itself; the other one was made at the new prices
    store.saveAlarm({ ...store.alarms()[0], triggered: s.now - 1000 });
    store.saveAlarm({ id: 'new', symbol: 'NVDA', price: 9, above: false, created: s.now - 500 });
    await corporate.check(us('NVDA'));
    await corporate.check(us('NVDA'));
    expect([price('NVDA'), price('AAPL'), s.backups]).toEqual([10, 100, 1]);
    const alarm = (id: string) => store.alarms().find((a) => a.id === id)!;
    expect([alarm('old').price, alarm('new').price, alarm('old').triggered]).toEqual([9, 9, undefined]);
    const [e, ...more] = store.corporateEvents();
    expect(more).toEqual([]);
    expect(e.text).toContain('10-for-1 share split on 10 Dec 2026. Moved to the new prices: 1 drawing, 1 alarm.');
    corporate.undo(e.id);
    expect([price('NVDA'), alarm('old').price, alarm('new').price]).toEqual([100, 90, 9]);
    expect(() => corporate.undo(e.id)).toThrow('nothing to put back');
  });

  it('leaves them alone while eToro shows the old prices, and moves them when it no longer does', async () => {
    const { store, corporate, s, happen, price } = setup(100);
    await corporate.check(us('NVDA'));
    happen();
    expect(await corporate.check(us('NVDA'))).toEqual([]);
    expect([price('NVDA'), store.corporateEvents()[0].text]).toEqual([100, expect.stringContaining('left as they are')]);
    s.before = 10;
    expect(await corporate.check(us('NVDA'))).toMatchObject([{ ratio: 10, adjusted: true }]);
    expect(price('NVDA')).toBe(10);
  });

  it('only tells about a split that was there at the first look', async () => {
    const { store, corporate, happen, price } = setup(10);
    happen();
    await corporate.check(us('NVDA'));
    expect([price('NVDA'), store.corporateEvents()[0].text]).toEqual([100, expect.stringContaining('Check your drawings')]);
  });

  it('follows a new ticker name everywhere', async () => {
    const store = new Store(':memory:');
    store.addInstrument(us('SQ', 5)); store.addInstrument({ id: 0, symbol: 'SQ/AAPL', name: 'SQ/AAPL' }); store.addInstrument(us('SQQQ', 6));
    const list = store.addList('L', [{ section: 'x' }, { symbol: 'SQ' }, { symbol: 'SQ/AAPL' }, { symbol: 'SQQQ' }]);
    store.saveDrawing(drawing(store, 'SQ', 50));
    store.setFlag('SQ', 'red');
    store.saveNote({ id: 'n', symbol: 'SQ', title: '', text: 'x', created: 1, modified: 1 });
    store.saveClosedPositions([{ positionId: 'p', symbol: 'SQ', side: 'buy', leverage: 1, units: 1, amount: 1, openRate: 1, closeRate: 1, opened: '2026-01-01', closed: '2026-01-02', profit: 0, fees: 0 }]);
    const corporate = new Corporate(store, { held: async () => [], find: async (x) => us(x), candles: async () => [], quotes: async () => [], stores: [store], describe: async () => [{ ...us('XYZ', 5), name: 'Block' }, us('SQQQ', 6)] });
    await corporate.names();
    await corporate.names();
    expect(store.listItems(list)).toEqual([{ section: 'x' }, { symbol: 'XYZ' }, { symbol: 'XYZ/AAPL' }, { symbol: 'SQQQ' }]);
    expect(store.instruments().map((i) => i.symbol)).toEqual(['XYZ', 'XYZ/AAPL', 'SQQQ']);
    expect([store.drawings('XYZ').length, store.drawings('SQ').length, store.flags(), store.notes()[0].symbol, store.closedPositions()[0].symbol]).toEqual([1, 0, { XYZ: 'red' }, 'XYZ', 'XYZ']);
    expect(store.corporateEvents().map((e) => e.text)).toEqual([expect.stringContaining('SQ is now called XYZ (Block)')]);
  });

  const company = { name: 'Acme', cik: '12', entityType: 'operating', filings: { recent: {
    form: ['DEFM14A', 'PREM14A', '8-K', '8-K', '10-Q', 'DEFM14A'], items: ['', '', '2.02,9.01', '3.01,9.01', '', ''], primaryDocument: ['a.htm', '', '', 'b.htm', '', ''],
    accessionNumber: ['0-1-6', '0-1-5', '0-1-4', '0-1-3', '0-1-2', '0-1-1'], filingDate: ['2026-12-10', '2026-12-09', '2026-12-08', '2026-12-07', '2026-12-06', '2026-12-05'],
  } } };
  it('picks the reports about mergers and delistings, each kind once', async () => {
    expect(importantFilings(company).map((f) => f.kind)).toEqual(['DEFM14A', 'PREM14A', '3.01', 'DEFM14A']);
    expect(importantFilings({ ...company, entityType: 'other' })).toEqual([]);
    const store = new Store(':memory:');
    const asked: string[] = [];
    const fetcher = (async (url: string) => {
      asked.push(url);
      return Response.json(url.includes('keysTyped') ? { hits: { hits: [{ _id: '99', _source: { tickers: 'ACMEX' } }, { _id: '12', _source: { tickers: 'ACME, ACMW' } }] } } : company);
    }) as typeof fetch;
    const corporate = new Corporate(store, { held: async () => [], find: async (x) => us(x), candles: async () => [], quotes: async () => [], describe: async () => [], stores: [store], fetcher, now: () => Date.parse('2026-12-12') });
    await corporate.filings(us('ACME'));
    await corporate.filings(us('ACME'));
    expect(asked).toEqual([expect.stringContaining('keysTyped=ACME'), expect.stringContaining('CIK0000000012.json'), expect.stringContaining('CIK0000000012.json')]);
    expect(store.corporateEvents().map((e) => [e.id, e.url])).toEqual([
      ['filing:ACME:PREM14A:0-1-5', 'https://www.sec.gov/Archives/edgar/data/12/015/'], ['filing:ACME:3.01:0-1-3', 'https://www.sec.gov/Archives/edgar/data/12/013/b.htm'], ['filing:ACME:DEFM14A:0-1-1', 'https://www.sec.gov/Archives/edgar/data/12/011/'],
    ]);
  });

  it('tells about a share without new prices, once', async () => {
    const store = new Store(':memory:');
    const now = Date.parse('2026-12-12');
    const quotes = async (l: Instrument[]) => l.map((i) => ({ symbol: i.symbol, bid: 1, ask: 1, time: new Date(now - (i.symbol === 'TWTR' ? 30 : 2) * DAY).toISOString() })) as any;
    const corporate = new Corporate(store, { held: async () => [], find: async (x) => us(x), candles: async () => [], quotes, describe: async () => [], stores: [store], now: () => now });
    await corporate.quiet([us('TWTR'), us('AAPL')]);
    await corporate.quiet([us('TWTR'), us('AAPL')]);
    expect(store.corporateEvents().map((e) => e.symbol)).toEqual(['TWTR']);
  });
});
