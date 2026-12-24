import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../server/app';
import { afterMoves, chanceToday, chanceWithin, daysAfter, directed, livelyOf, madeToday, NearLevelWatch, pastMoves, probability, recentMoves, tradingDay, volatility } from '../server/near';
import { sessionBreak } from '../shared/sessions';
import { etoroDay, frameKey, frameView, framedOf, likeliest, nearByAsset, nearFrame, nearHint as markedNearHint, settled, THIS_WEEK, urgencies, type Hidden } from '../components/nearLevels';
import { notedEntries } from '../server/noted';
import { Periods, startsOf } from '../server/periods';
import { EtoroBroker } from '../server/etoro';
import { SimBroker } from '../server/sim';
import { Store } from '../server/store';
import { merged, moveItem, moveItems } from '../shared/tvWatchlist';
import { addedBelow, foldUnused, groupEnd, holdings, listedText, parentsOf, partsOf, PERCENT_DECIMALS, periodChange, shownPercent, wholePercent, periodKey, dayNumber, keepFolds, setListed, tickerText, toggleSubitems, transfer, type Known } from '../shared/watchlist';
import type { Candle, Instrument, ListItem, MarketQuote, Position } from '../shared/types';
import { plainText } from '../shared/hints';
/** Without the hint's bold marks */
const nearHint = (...a: Parameters<typeof markedNearHint>) => plainText(markedNearHint(...a));

const s = (...names: string[]): ListItem[] => names.map((n) => (n.startsWith('#') ? { section: n.slice(1) } : n.includes(':') ? { tv: n } : { symbol: n }));
const names = (items: ListItem[]) => items.map((i) => i.symbol ?? i.tv ?? `#${i.section}`).join(' ');
const known: Known = { isFormula: (n) => /[/+*]/.test(n), tvSymbols: {} };
const DAY = 86_400_000;
const at = (text: string) => Date.parse(text);

describe('subitems', () => {
  const parents = (...list: string[]) => parentsOf(s(...list), known);
  it('are the calculations directly after the ticker that they begin with', () => {
    expect(parents('TSLA', 'TSLA/SPY', 'TSLA/QQQ', 'NVDA')).toEqual([null, 0, 0, null]);
  });
  it('are none before it, after another ticker or with another first ticker', () => {
    expect(parents('TSLA/SPY', 'TSLA')).toEqual([null, null]);
    expect(parents('TSLA', 'NVDA', 'TSLA/SPY')).toEqual([null, null, null]);
    expect(parents('TSLA', 'SPY/TSLA', 'TSLA/SPY')).toEqual([null, null, null]);
    expect(parents('TSLA', '#Next', 'TSLA/SPY')).toEqual([null, null, null]);
  });
  it('can be without a price, or hang from one without', () => {
    expect(parents('TSLA', 'NASDAQ:TSLA/AMEX:SPY')).toEqual([null, 0]);
    expect(parents('AMEX:MNRS', 'AMEX:MNRS/AMEX:SPY')).toEqual([null, 0]);
  });
  it('can hang from a ticker with a hyphen', () => {
    expect(parents('WIG-BANKI.WA', 'WIG-BANKI.WA/WIG20.WA')).toEqual([null, 0]);
  });
  it('can be economic data, or hang from it', () => {
    const economic: Known = { ...known, isFormula: (n) => /[/+*]|\.CNBC-/.test(n) };
    const of = (...list: string[]) => parentsOf(s(...list), economic);
    expect(of('FEDFUNDS.FED', 'FEDFUNDS.FED/WALCL.FRED')).toEqual([null, 0]);
    expect(of('US10Y.CNBC', 'US10Y.CNBC-FEDFUNDS.FED', 'US10Y.CNBC-US02Y.CNBC')).toEqual([null, 0, 0]);
    expect(of('M2SL.FRED', 'M2SL.FRED/GOLD')).toEqual([null, 0]);
    expect(of('US10Y.CNBC-FEDFUNDS.FED', 'US10Y.CNBC')).toEqual([null, null]);
  });
  it('go along when their ticker moves', () => {
    const list = s('TSLA', 'TSLA/SPY', 'TSLA/QQQ', 'NVDA', 'AMD');
    const end = groupEnd(parentsOf(list, known), 0);
    expect(end).toBe(3);
    expect(names(moveItem(list, 0, 4, end))).toBe('NVDA TSLA TSLA/SPY TSLA/QQQ AMD');
    expect(moveItem(list, 0, 2, end)).toBe(list);
    expect(names(moveItem(list, 4, 0))).toBe('AMD TSLA TSLA/SPY TSLA/QQQ NVDA');
  });
  it('move several selected ones together, in their order', () => {
    const list = s('TSLA', 'TSLA/SPY', 'NVDA', 'AMD', 'AAPL', 'MSFT');
    expect(names(moveItems(list, [0, 1, 3], 5))).toBe('NVDA AAPL TSLA TSLA/SPY AMD MSFT');
    expect(names(moveItems(list, [2, 4], 0))).toBe('NVDA AAPL TSLA TSLA/SPY AMD MSFT');
    expect(names(moveItems(list, [3, 5], 6))).toBe('TSLA TSLA/SPY NVDA AAPL AMD MSFT');
    expect(moveItems(list, [0, 1], 1)).toBe(list);
  });
  it('fold, and all show again if one of them is hidden', () => {
    const list = s('#A', 'TSLA', 'TSLA/SPY', 'TSLA/QQQ', 'NVDA');
    const folded = toggleSubitems(list, parentsOf(list, known), 1);
    expect(folded.map((i) => !!i.folded)).toEqual([false, false, true, true, false]);
    const withNew = [...folded.slice(0, 4), { symbol: 'TSLA/GLD' }, folded[4]];
    expect(toggleSubitems(withNew, parentsOf(withNew, known), 1).some((i) => i.folded)).toBe(false);
    // Undo doesn't unfold them, and one added below doesn't show the last one
    expect(keepFolds(list, folded).map((i) => !!i.folded)).toEqual([false, false, true, true, false]);
    const added = addedBelow(folded, 'AMD', [folded[1]], known);
    expect(names(added)).toBe('#A TSLA TSLA/SPY TSLA/QQQ AMD NVDA');
    expect(added[3].folded).toBe(true);
  });
  it("aren't parted from it by one that is added below", () => {
    const list = s('TSLA', 'TSLA/SPY', 'NVDA');
    expect(names(addedBelow(list, 'AMD', [list[0]], known))).toBe('TSLA TSLA/SPY AMD NVDA');
    expect(names(addedBelow(list, 'TSLA/QQQ', [list[0]], known))).toBe('TSLA TSLA/QQQ TSLA/SPY NVDA');
  });
});

describe('sections', () => {
  it('can share a ticker, but each has it once', () => {
    expect(names(merged(s('#A', 'X', 'X', '#B', 'X')))).toBe('#A X #B X');
  });
  it('get what is moved or copied to them', () => {
    const list = s('#A', 'X', 'Y', '#B', 'X', 'Z');
    const moved = transfer(list, [1, 2], list, 3, false);
    expect(names(moved.to)).toBe('#A #B X Z Y');
    expect([moved.from === moved.to, moved.added, moved.there]).toEqual([true, 1, 1]);
    expect(names(transfer(list, [2], list, 3, true).to)).toBe('#A X Y #B X Z Y');
    expect(names(transfer(list, [5], list, -1, false).to)).toBe('Z #A X Y #B X');
    const other = s('#C', 'Q', '#D');
    const across = transfer(list, [2], other, 0, false);
    expect([names(across.from), names(across.to)]).toEqual(['#A X #B X Z', '#C Q Y #D']);
  });
  it('are copied as text with the shown names', () => {
    expect(tickerText(s('#A', 'SPX500', 'TSLA', '#B', 'TSLA', 'AMEX:MNRS'))).toEqual({ text: 'SPX\nTSLA\nAMEX:MNRS', count: 3 });
  });
  it('fold after 7 days without use', () => {
    const now = 20 * DAY;
    const result = foldUnused(s('#Old', '#Used', '#Unknown'), { since: 15 * DAY, sections: { Old: { modified: 12 * DAY }, Used: { modified: DAY, used: 19 * DAY } } }, now);
    expect(result.items.map((i) => !!i.folded)).toEqual([true, false, false]);
    expect([result.folded, result.next]).toEqual([1, 22 * DAY]);
    expect(foldUnused(s('#New'), { since: 19 * DAY, sections: {} }, now).folded).toBe(0);
  });
  it('note when their own content changed, not when they are folded', () => {
    const store = new Store(':memory:');
    store.addList('Test');
    const id = store.lists().find((l) => l.name === 'Test')!.id;
    store.saveListItems(id, s('#A', 'A:X', '#B', 'A:Y'), 1000);
    store.saveListItems(id, [{ section: 'A', folded: true }, ...s('A:X', '#B', 'A:Y', 'A:Z')], 2000);
    expect(store.sectionUses(id).sections).toMatchObject({ A: { modified: 1000 }, B: { modified: 2000 } });
    store.useSection(id, 'A', 3000);
    expect(store.sectionUses(id).sections.A).toMatchObject({ modified: 1000, used: 3000 });
    store.saveListItems(id, [{ section: 'Renamed', folded: true }, ...s('A:X', '#B', 'A:Y', 'A:Z')], 4000);
    expect(store.sectionUses(id).sections).toMatchObject({ Renamed: { modified: 1000, used: 3000 } });
    expect(store.sectionUses(id).sections.A).toBeUndefined();
    store.close();
  });
  it('of two lists are saved together or not at all', async () => {
    const store = new Store(':memory:');
    const app = buildApp(new SimBroker(), store, { mode: 'sim', maxOrderUsd: 1000 });
    store.addList('One', s('#A', 'A:X'));
    store.addList('Two', [{ section: 'B', folded: true }]);
    const id = (name: string) => store.lists().find((l) => l.name === name)!.id;
    const put = (before: ListItem[]) => app.inject({
      method: 'PUT', url: '/api/lists', headers: { host: '127.0.0.1:4100', origin: 'http://127.0.0.1:3000' },
      payload: [{ id: id('One'), before: s('#A', 'A:X'), items: s('#A') }, { id: id('Two'), before, items: s('#B', 'A:X') }],
    });
    expect((await put(s('#B', 'A:OLD'))).statusCode).toBe(409);
    expect(names(store.listItems(id('One'))!)).toBe('#A A:X');
    expect((await put(s('#B'))).statusCode).toBe(200);
    expect(names(store.listItems(id('One'))!)).toBe('#A');
    expect(store.listItems(id('Two'))).toMatchObject([{ section: 'B', folded: true }, { tv: 'A:X' }]);
    await app.close();
  });
});

describe('notes and positions in the list', () => {
  it('finds notes by the ticker and by the name on TradingView', () => {
    const note = (more: object) => ({ id: Math.random().toString(), title: '', text: 'text', created: 0, modified: 0, ...more });
    const list = s('TSLA', 'NVDA', 'AMEX:MNRS', 'AMD');
    const keys = notedEntries(list, [note({ symbol: 'TSLA' }), note({ tvSymbol: 'AMEX:MNRS' }), note({ symbol: 'AMD', text: ' ' })], {}, new Map());
    expect(keys).toHaveLength(2);
  });
  it('tells net long, net short and orders', () => {
    const p = (symbol: string, side: 'buy' | 'sellShort', units: number) => ({ positionId: `${symbol}${side}`, symbol, side, units, openRate: 1, amount: 1 }) as Position;
    const held = holdings([p('A', 'buy', 2), p('A', 'sellShort', 3), p('B', 'buy', 1), p('C', 'buy', 1), p('C', 'sellShort', 1)], [{ orderId: '1', symbol: 'D', side: 'buy', triggerRate: 1, amount: 1 }]);
    expect([held.get('A')!.side, held.get('B')!.side, held.get('C')!.side, held.get('D')]).toEqual(['short', 'long', null, { side: null, positions: 0, orders: 1, leveraged: false }]);
    const x = (symbol: string, ...leverages: number[]) => leverages.map((leverage) => ({ ...p(symbol, 'buy', 1), leverage }));
    const by = holdings([...x('E', 1, 1), ...x('F', 1, 5)], []);
    expect([by.get('E')!.leveraged, by.get('F')!.leveraged]).toEqual([false, true]);
  });
});

describe('change of a period', () => {
  const quote = (last: number, change: number, periods: MarketQuote['periods']) => ({ symbol: 'A', bid: last, ask: last, time: '', delayed: false, last, change, ext: null, dayStart: null, periods }) as MarketQuote;
  it('has the colour of its bar', () => {
    expect(periodChange(quote(105, 5, { D: { before: 100, open: 108, barBefore: 100 } }), 'D').bar).toBe('blue');
    expect(periodChange(quote(95, -5, { D: { before: 100, open: 92, barBefore: 100 } }), 'D').bar).toBe('orange');
    expect(periodChange(quote(105, 5, { D: { before: 100, open: 101, barBefore: 100 } }), 'D').bar).toBe(null);
    // Above the official close, but the bar is red
    expect(periodChange(quote(416, 0.27, { D: { before: 414.88, open: 416.5, barBefore: 417.37 } }), 'D').bar).toBe(null);
    // Below it, while the bar is blue
    expect(periodChange(quote(416, -0.3, { D: { before: 417.3, open: 416.5, barBefore: 415 } }), 'D').bar).toBe(null);
    expect(periodChange(quote(105, 5, { D: { before: 100, open: null } }), 'D').bar).toBe(null);
    expect(periodChange(quote(120, 1, { Y: { before: 80, open: 81 } }), 'Y').change).toBe(50);
  });
  it('shows percentages with one decimal, rounded', () => {
    expect(PERCENT_DECIMALS).toBe(1);
    expect([4.96, -0.04, 12.34, -9.96].map(shownPercent)).toEqual([5, -0, 12.3, -10]);
    // Tgt and drawdown: whole numbers, thousands as k, cut off
    expect([9826, 12.6, -3.6, 0.7, 999.6, 1999].map(wholePercent)).toEqual(['+9k%', '+12%', '−3%', '0%', '+999%', '+1k%']);
  });
  it('begins weeks on Monday', () => {
    const key = (date: string) => periodKey(dayNumber(date), 'W');
    expect(key('2026-12-14')).toBe(key('2026-12-20'));
    expect(key('2026-12-13')).toBe(key('2026-12-14') - 1);
  });
  const bar = (date: string, open: number, close: number): Candle => ({ time: at(`${date}T00:00:00Z`) / 1000, open, high: Math.max(open, close), low: Math.min(open, close), close });
  it('takes the starts from the daily bars', () => {
    const found = startsOf([bar('2025-12-31', 9, 10), bar('2026-01-02', 11, 12), bar('2026-11-30', 13, 14), bar('2026-12-11', 15, 16), bar('2026-12-14', 17, 18)], false, at('2026-12-14T20:00:00Z'))!;
    expect(found.starts.D[0].slice(1)).toEqual([16, 17]);
    expect(found.starts.W[0].slice(1)).toEqual([16, 17]);
    expect(found.starts.M[0].slice(1)).toEqual([14, 15]);
    expect(found.starts.Y[0].slice(1)).toEqual([10, 11]);
  });
  it('counts what is left of market data, whatever another group has left', async () => {
    const reply = (url: string) => new Response(JSON.stringify(url.includes('/me') ? { scopes: [] } : { items: [], instruments: [], results: [] }), {
      headers: { 'ratelimit-remaining': url.includes('/market-data/') ? '7' : '58', 'ratelimit-reset': '30' },
    });
    const broker = new EtoroBroker('key', 'user', (async (url: any) => reply(String(url))) as typeof fetch, 1, 'real');
    await broker.search('GOLD').catch(() => {});
    await broker.canTrade();
    expect(broker.spare()).toBe(7);
  });
  it('keeps what began a period, until the next one of those that is shown', async () => {
    const store = new Store(':memory:');
    let now = at('2026-12-15T12:00:00Z');
    let asked = 0;
    const gold: Instrument = { id: 1, symbol: 'GOLD', name: 'Gold', market: 'always' };
    const bars = () => {
      asked++;
      return Array.from({ length: 400 }, (_, n): Candle => {
        const time = (Math.floor(now / DAY) - 399 + n) * 86_400;
        return { time, open: 100, high: 101, low: 99, close: 100 };
      });
    };
    const make = () => new Periods(store, { bars: async () => bars(), closing: () => undefined, outside: () => false, spare: () => 120, now: () => now, pauseMs: 1 });
    let periods = make();
    const shows = async (time: string, period: 'D' | 'W' | 'M' | 'Y', price = 100) => {
      now = at(time);
      asked = 0;
      periods.of(gold, time, 100, now, price);
      periods.want([gold], period);
      await new Promise((r) => setTimeout(r, 15));
      return asked;
    };
    expect(await shows('2026-12-15T12:00:00Z', 'Y')).toBe(1); // the first time
    periods.stop();
    periods = make(); // a restart
    expect(await shows('2026-12-16T12:00:00Z', 'Y')).toBe(0);
    expect(await shows('2026-12-16T12:00:00Z', 'W')).toBe(0);
    expect(await shows('2026-12-21T12:00:00Z', 'M')).toBe(0);
    expect(await shows('2026-12-21T12:00:00Z', 'W')).toBe(1); // a new week
    expect(await shows('2026-12-22T12:00:00Z', 'D')).toBe(1);
    expect(await shows('2026-12-23T12:00:00Z', 'Y', 50)).toBe(1); // perhaps a split
    expect(await shows('2027-01-01T12:00:00Z', 'Y')).toBe(1); // a new year
    expect(periods.of(gold, '2027-01-01T12:00:00Z', 100, now).Y).toEqual({ before: 100, open: 100, barBefore: 100 });
    // A listing without new prices for over two weeks
    now = at('2028-02-01T12:00:00Z');
    asked = 0;
    periods.of(gold, '2027-01-01T12:00:00Z', 100, now, 100);
    periods.want([gold], 'D');
    await new Promise((r) => setTimeout(r, 15));
    expect(asked).toBe(0);
    periods.stop();
    store.close();
  });
  it('reads them again while a jump like a split is new', () => {
    const found = startsOf([bar('2026-12-09', 100, 100), bar('2026-12-10', 50, 50), bar('2026-12-11', 50, 50)], false, at('2026-12-15T00:00:00Z'))!;
    expect(found.unsettled).toBe(true);
  });
  it('reads a first price from the opening minutes again', async () => {
    const store = new Store(':memory:');
    let now = at('2026-12-14T14:33:00Z'); // Monday, 9:33 in New York
    let asked = 0;
    const share: Instrument = { id: 2, symbol: 'XHB', name: 'XHB', market: 'us' };
    const periods = new Periods(store, {
      bars: async () => { asked++; return [bar('2026-12-11', 100, 100), bar('2026-12-14', 101, 102)]; },
      closing: () => undefined, outside: () => false, spare: () => 120, now: () => now, pauseMs: 1,
    });
    const show = async () => {
      periods.of(share, new Date(now).toISOString(), 100, now, 102);
      periods.want([share], 'W');
      await new Promise((r) => setTimeout(r, 15));
    };
    await show();
    now = at('2026-12-14T14:45:00Z');
    await show();
    await show();
    expect(asked).toBe(2);
    periods.stop();
    store.close();
  });
  it('asks seldom for a share that has no bar of the session', async () => {
    const store = new Store(':memory:');
    let now = 0;
    let asked = 0;
    const share: Instrument = { id: 3, symbol: 'AES', name: 'AES', market: 'us' };
    const periods = new Periods(store, {
      bars: async () => { asked++; return [bar('2026-12-03', 15, 15), bar('2026-12-04', 15, 15)]; },
      closing: () => undefined, outside: () => false, spare: () => 120, now: () => now, pauseMs: 1,
    });
    const hour = async (from: string) => {
      asked = 0;
      for (let minute = 0; minute < 60; minute += 3) {
        now = at(from) + minute * 60_000;
        periods.of(share, '2026-12-04T20:00:00Z', 15, now, 15);
        periods.want([share], 'D');
        await new Promise((r) => setTimeout(r, 8));
      }
      return asked;
    };
    expect(await hour('2026-12-15T17:00:00Z')).toBeLessThanOrEqual(2); // noon in New York
    expect(await hour('2026-12-16T14:30:00Z')).toBeGreaterThanOrEqual(10); // after an open the bar can come minutes late
    periods.stop();
    store.close();
  });
  it('waits while few requests are left', async () => {
    const store = new Store(':memory:');
    let asked = 0;
    const periods = new Periods(store, { bars: async () => { asked++; return []; }, closing: () => undefined, outside: () => false, spare: () => 10, pauseMs: 1 });
    periods.want([{ id: 1, symbol: 'GOLD', name: 'Gold', market: 'always' }]);
    await new Promise((r) => setTimeout(r, 20));
    expect(asked).toBe(0);
    periods.stop();
    store.close();
  });
});

describe("the watchlist's frames", () => {
  const level = (price: number, chance: number) => ({ price, at: 100, chance });
  const account = {
    positions: [{ positionId: 'p', symbol: 'MSTR.RTH', stopLoss: 90, takeProfit: 120 }],
    orders: [
      { orderId: 'a', symbol: 'MSTR', triggerRate: 95 },
      { orderId: 'b', symbol: 'MSTR.RTH', triggerRate: 98 },
      { orderId: 'c', symbol: 'SOXS', triggerRate: 56 },
      { orderId: 'moved', symbol: 'TSLA', triggerRate: 300 },
    ],
    waiting: [{ id: 'auto', symbol: 'GOLD', triggerRate: 3600, auto: true }, { id: 'by-hand', symbol: 'SLV', triggerRate: 30 }],
    near: {
      p: { stopLoss: level(90, 0.6), week: { stopLoss: level(90, 0.8), takeProfit: level(120, 0.6) } },
      'order:a': { week: { trigger: level(95, 0.9) } },
      'order:b': { trigger: level(98, 0.3), week: { trigger: level(98, 0.55) } },
      'order:c': { trigger: level(56, 0.3), week: { trigger: level(56, 0.5) } },
      'order:moved': { trigger: level(310, 0.9) },
      'waiting:auto': { week: { trigger: level(3600, 0.7) } },
      'waiting:by-hand': { trigger: level(30, 0.9) },
    },
  } as unknown as Parameters<typeof nearByAsset>[0];

  it('frame likely fills of orders and of both kinds of waiting orders, by asset', () => {
    const day = nearByAsset(account, false);
    expect([...day.keys()].sort()).toEqual(['MSTR', 'SLV', 'SOXS']);
    expect(nearFrame(day.get('SOXS')!, false)).toBe('near-order');
    expect(nearHint([day.get('SOXS')!], false)).toContain('The order may be filled at 56');
    expect(nearFrame(day.get('SLV')!, false)).toBe('near-manual');
    expect(nearHint([day.get('SLV')!], false)).toContain("it isn't automatic");
    // One frame, the hint still has both
    expect(nearFrame(day.get('MSTR')!, false)).toBe('near-stop');
    // Each level on a line, its chance on the next (the user's wish, 2026-12-19)
    expect(nearHint([day.get('MSTR')!], false).split('\n').filter((l) => !l.startsWith('About'))).toHaveLength(2);
  });

  it('frame one level, the most important', () => {
    const all = { manual: level(1, 1), auto: level(2, 1), trigger: level(3, 1), alarm: level(4, 1), takeProfit: level(5, 1), stopLoss: level(6, 0.3) };
    const order: [keyof typeof all, string][] = [['stopLoss', 'stop'], ['takeProfit', 'profit'], ['alarm', 'alarm'], ['trigger', 'order'], ['auto', 'order'], ['manual', 'manual']];
    const left: Partial<typeof all> = { ...all };
    for (const [kind, frame] of order) {
      expect(framedOf(left)).toBe(all[kind]);
      expect(nearFrame(left, false)).toBe(`near-${frame}`);
      delete left[kind];
    }
    expect(nearFrame(all, false, 'ext-')).toBe('ext-near-stop');
  });

  it('put on W% what is only the week\'s before what is also today\'s', () => {
    const week = nearByAsset(account, true);
    expect(week.get('MSTR')!.trigger?.price).toBe(95); // the week's, before today's of the same kind
    expect(nearFrame(week.get('MSTR')!, true)).toBe('near-profit of-week');
    expect(nearFrame(week.get('GOLD')!, true)).toBe('near-order of-week');
    const soon = { trigger: { ...level(98, 0.4), ofToday: 0.22 } };
    expect(nearHint([soon], false)).toContain('today or on the next trading day (22 % today)');
    const daily = { ...level(90, 0.8), today: level(90, 0.6) };
    expect(nearFrame({ stopLoss: daily, alarm: level(97, 0.3) }, true)).toBe('near-alarm of-week');
    expect(nearFrame({ stopLoss: daily, alarm: { ...level(97, 0.9), today: level(97, 0.9) } }, true)).toBe('near-stop');
    expect(nearHint([{ stopLoss: daily, alarm: level(97, 0.3) }], true)).toMatch(/^May reach the alarm 97/);
  });

  it('are thicker for what is expected today, which changes no priority', () => {
    const today = { ...level(90, 0.6), byToday: true };
    expect(nearFrame({ takeProfit: today }, false)).toBe('near-profit by-today');
    expect(nearFrame({ stopLoss: level(80, 0.3), takeProfit: today }, false)).toBe('near-stop');
    expect(nearFrame({ stopLoss: { ...level(90, 0.8), today } }, true)).toBe('near-stop by-today');
    expect(nearFrame({ stopLoss: level(80, 0.3) }, true)).toBe('near-stop of-week');
    // Of a group the one of today, though another is likelier by the next trading day
    expect(likeliest([{ stopLoss: level(80, 0.7) }, { stopLoss: today }]).stopLoss?.price).toBe(90);
    // On W% still first what is only the week's
    expect(likeliest([{ stopLoss: { ...level(90, 0.8), today } }, { stopLoss: level(70, 0.3) }]).stopLoss?.price).toBe(70);
  });

  it('hide what looks the same on a click while the ticker is open, then all show again', () => {
    const all = [{ stopLoss: level(90, 0.6) }, { stopLoss: level(88, 0.4), takeProfit: level(120, 0.5) }, { stopLoss: level(90, 0.6) }, { alarm: level(97, 0.3) }];
    let hidden: Hidden = {};
    const view = (current = 'MSTR') => frameView(all, 'MSTR', false, {
      mode: 'real', hidden, current,
      onHide: (keys, hide) => { hidden = hide ? { ...hidden, ...Object.fromEntries(keys.map((k) => [k, { urgency: 1, day: 1 }])) } : {}; },
    });
    expect(view('GOLD').toggle).toBeUndefined();
    const framed: (number | undefined)[] = [];
    const lines: number[] = [];
    const texts = new Set<string>();
    for (let n = 0; n < 5; n++) {
      const { shown, hint, toggle } = view();
      framed.push(framedOf(shown)?.price);
      const levels = plainText(hint).split('\n').filter((x) => x.startsWith('May reach'));
      lines.push(levels.length);
      texts.add(levels.join('\n').replaceAll(' [frame hidden]', ''));
      toggle!();
    }
    // One click for both stops, as their frames look the same
    expect(framed).toEqual([90, 120, 97, undefined, 90]);
    // The hint has the likeliest of each kind all the time, the same ones in the same order
    expect(lines).toEqual([3, 3, 3, 3, 3]);
    expect([...texts]).toHaveLength(1);
    expect(view().hint).toContain('[frame hidden]');
    // Orders and automatic ones are both blue, a waiting one is cyan. On W% the dashed stop goes before the solid one.
    const clicks = (all: Parameters<typeof frameView>[0], week: boolean) => {
      let off: Hidden = {};
      const looks: string[] = [];
      for (let n = 0; n < 5; n++) {
        const v = frameView(all, 'MSTR', week, { mode: 'real', hidden: off, current: 'MSTR',
          onHide: (keys, hide) => { off = hide ? { ...off, ...Object.fromEntries(keys.map((k) => [k, { urgency: 0, day: 1 }])) } : {}; } });
        looks.push(nearFrame(v.shown, week));
        if (!looks[n]) break;
        v.toggle!();
      }
      return looks;
    };
    expect(clicks([{ trigger: level(1, 0.5) }, { auto: level(2, 0.5) }, { manual: level(3, 0.5) }], false)).toEqual(['near-order', 'near-manual', '']);
    expect(clicks([{ stopLoss: level(80, 0.4) }, { stopLoss: { ...level(90, 0.6), byToday: true } }], false)).toEqual(['near-stop by-today', '']);
    expect(clicks([{ stopLoss: level(70, 0.3) }, { stopLoss: level(72, 0.3) }, { stopLoss: { ...level(90, 0.8), today: level(90, 0.6) } }], true))
      .toEqual(['near-stop of-week', 'near-stop', '']);
    hidden = Object.fromEntries([90, 88].map((p) => [frameKey('real', 'MSTR', 'stopLoss', p), { urgency: 1, day: 1 }]));
    // A group's row still says the likeliest while all of its frames are hidden
    const group = frameView([{ stopLoss: level(88, 0.4) }, { stopLoss: level(90, 0.6) }], 'MSTR', false, { mode: 'real', hidden, current: null, onHide: () => {} });
    expect([framedOf(group.shown), group.level.stopLoss?.price]).toEqual([undefined, 90]);
    expect(frameKey('real', 'MSTR', 'alarm', 97)).toBe(frameKey('demo', 'MSTR', 'alarm', 97));
  });

  it('keeps a hidden frame hidden for its level, also once it is more urgent or on a later day', () => {
    const now = (urgency: number) => new Map([['k', urgency]]);
    const was = (urgency: number, day = 5): Hidden => ({ k: { urgency, day } });
    for (const [from, to, day] of [[1, 2, 5], [0, 1, 5], [2, 2, 6], [0, THIS_WEEK, 5], [THIS_WEEK, THIS_WEEK, 12]]) {
      const hidden = was(from);
      expect(settled(hidden, now(to), day)).toBe(hidden);
    }
    // A level that is gone: kept for a while, as it may only not be loaded yet
    const gone = was(2);
    expect(settled(gone, new Map(), 9)).toBe(gone);
    expect(settled(gone, new Map(), 40)).toEqual({});
    const weekly = { ...level(80, 0.5), thisWeek: true, ofThisWeek: 0.31 };
    expect(nearFrame({ stopLoss: weekly }, true)).toBe('near-stop of-week this-week');
    expect(nearHint([{ stopLoss: weekly }], true)).toContain('(31 % this week)');
    // With the day's frame as well that one's thickness counts
    expect(nearFrame({ stopLoss: { ...weekly, today: level(80, 0.3) } }, true)).toBe('near-stop');
    expect(likeliest([{ stopLoss: level(70, 0.7) }, { stopLoss: weekly }]).stopLoss?.price).toBe(80);
    const ofWeek = { positions: [{ positionId: 'w', symbol: 'MSTR', stopLoss: 80 }], orders: [], waiting: [], near: { w: { week: { stopLoss: weekly } } } } as unknown as Parameters<typeof urgencies>[0];
    expect(urgencies(ofWeek, 'real', []).get(frameKey('real', 'MSTR', 'stopLoss', 80))).toBe(THIS_WEEK);
    const base = { ...account!, positions: [{ positionId: 'x', symbol: 'MSTR.RTH', stopLoss: 90, takeProfit: 120 }], orders: [], waiting: [],
      near: { x: { stopLoss: { ...level(90, 0.6), byToday: true }, week: { stopLoss: level(90, 0.8), takeProfit: level(120, 0.4) } } } } as unknown as Parameters<typeof urgencies>[0];
    const found = urgencies(base, 'real', []);
    expect([found.get(frameKey('real', 'MSTR', 'stopLoss', 90)), found.get(frameKey('real', 'MSTR', 'takeProfit', 120))]).toEqual([2, 0]);
    for (const time of ['2026-12-15T21:59:00Z', '2026-12-15T22:01:00Z', '2026-07-01T21:00:00Z']) expect(etoroDay(at(time))).toBe(tradingDay(at(time)).day);
  });

  it('frame likely alarms too, after stop loss and take profit, before orders', () => {
    const near = { ...account!.near, 'alarm:m': { trigger: level(97, 0.5), week: { trigger: level(97, 0.6) } }, 'alarm:a': { week: { trigger: level(0.63, 0.44) } }, 'alarm:old': { trigger: level(5, 0.9) } };
    const alarms = [{ id: 'm', symbol: 'MSTR', price: 97 }, { id: 'a', symbol: 'AUDUSD', price: 0.63 }, { id: 'old', symbol: 'SLV', price: 5, triggered: 1 }];
    const day = nearByAsset({ ...account!, near }, false, alarms);
    expect(day.get('SLV')!.alarm).toBeUndefined();
    expect(nearFrame(day.get('MSTR')!, false)).toBe('near-stop');
    expect(day.get('MSTR')!.trigger?.price).toBe(98); // the order's stays in the hint
    expect(nearHint([day.get('MSTR')!], false)).toContain('May reach the alarm 97');
    const { stopLoss, ...rest } = day.get('MSTR')!;
    expect(nearFrame(rest, false)).toBe('near-alarm');
    expect(nearFrame(nearByAsset({ ...account!, near }, true, alarms).get('AUDUSD')!, true)).toBe('near-alarm of-week');
  });
});

describe('levels that are likely to be reached', () => {
  let store: Store;
  afterEach(() => store.close());
  const bars = Array.from({ length: 70 }, (_, n): Candle => ({ time: at('2026-10-01T00:00:00Z') / 1000 + n * 86_400, open: 100, high: 102, low: 98, close: 100 }));
  const watcher = (positions: Partial<Position>[], time: string, quoted = time, market: Instrument['market'] = 'always', price = 100, spare = 120) => {
    store = new Store(':memory:');
    const held = positions.map((p, n) => ({ positionId: String(n), symbol: 'GOLD', side: 'buy', openRate: 100, amount: 100, units: 1, ...p }) as Position);
    return new NearLevelWatch(store, {
      accounts: () => [{ key: 'main', label: '', positions: async () => held }],
      find: async (symbol) => ({ id: 1, symbol, name: symbol, market }),
      quotes: async (list) => list.map((i) => ({ symbol: i.symbol, bid: price, ask: price, time: quoted, delayed: false })),
      candles: async () => bars, spare: () => spare, now: () => at(time),
    });
  };
  it('frames the near one, not the far one, and tells once', async () => {
    const watch = watcher([{ stopLoss: 99.6, takeProfit: 130 }], '2026-12-15T12:00:00Z');
    await watch.check();
    await watch.check();
    expect(Object.keys(watch.view('main')['0'])).toEqual(['stopLoss', 'week']);
    expect(store.corporateEvents().filter((e) => e.kind === 'near')).toHaveLength(1);
  });
  it('says what is expected today: not at the end of the day, nor while closed until the next', async () => {
    const early = watcher([{ stopLoss: 99.6 }], '2026-12-15T12:00:00Z');
    await early.check();
    expect(early.view('main')['0'].stopLoss?.byToday).toBe(true);
    store.close();
    const late = watcher([{ stopLoss: 99.6 }], '2026-12-15T21:55:00Z');
    await late.check();
    expect(late.view('main')['0'].stopLoss).toBeDefined();
    expect(late.view('main')['0'].stopLoss?.byToday).toBeUndefined();
    store.close();
    const closed = watcher([{ stopLoss: 99.9 }], '2026-12-11T23:00:00Z', '2026-12-11T16:30:00Z', 'stock');
    await closed.check();
    expect(closed.view('main')['0'].stopLoss?.ofToday).toBeGreaterThanOrEqual(0.25);
    expect(closed.view('main')['0'].stopLoss?.byToday).toBeUndefined();
  });
  it('keeps the thicker frame down to a 20 % chance of today', async () => {
    store = new Store(':memory:');
    let price = 100;
    let stop = 99.6;
    const watch = new NearLevelWatch(store, {
      accounts: () => [{ key: 'main', label: '', positions: async () => [{ positionId: 'a', symbol: 'GOLD', side: 'buy', stopLoss: stop }] as Position[] }],
      find: async (symbol) => ({ id: 1, symbol, name: symbol, market: 'always' }),
      quotes: async (list) => list.map((i) => ({ symbol: i.symbol, bid: price, ask: price, time: '2026-12-15T12:00:00Z', delayed: false })),
      candles: async () => wandering(), spare: () => 120, now: () => at('2026-12-15T12:00:00Z'),
    });
    await watch.check();
    // A level with a chance between the two limits
    const days = wandering();
    price = days.at(-1)!.close;
    let between = 0;
    for (let away = 0.001; away < 0.2 && !between; away += 0.0005) {
      stop = price * (1 - away);
      await watch.check();
      const chance = watch.chancesOf('main').a.stopLoss!.today;
      if (chance < 0.25 && chance >= 0.2) between = stop;
    }
    expect(between).toBeGreaterThan(0);
    const thick = async () => {
      await watch.check();
      return !!watch.view('main').a?.stopLoss?.byToday;
    };
    stop = between;
    expect(await thick()).toBe(false);
    const later = price;
    price = between * 1.0001;
    expect(await thick()).toBe(true);
    price = later;
    expect(await thick()).toBe(true);
  });
  it('says what is expected this week rather than next, from 25 % down to 20 %', async () => {
    store = new Store(':memory:');
    const last = wandering().at(-1)!.close;
    let [now, stop, price] = ['2026-12-14T12:00:00Z', last, last];
    const watch = new NearLevelWatch(store, {
      accounts: () => [{ key: 'main', label: '', positions: async () => [{ positionId: 'a', symbol: 'DAX', side: 'buy', stopLoss: stop }] as Position[] }],
      find: async (symbol) => ({ id: 1, symbol, name: symbol, market: 'stock' }),
      quotes: async (list) => list.map((i) => ({ symbol: i.symbol, bid: price, ask: price, time: now, delayed: false })),
      candles: async () => wandering(), spare: () => 120, now: () => at(now),
    });
    const look = async () => {
      await watch.check();
      return watch.view('main').a;
    };
    const found = { this: 0, next: 0, between: 0 };
    for (let away = 0.001; away < 0.4; away += 0.001) {
      stop = last * (1 - away);
      const seen = await look();
      const week = seen?.week?.stopLoss;
      if (!week || seen.stopLoss) continue;
      expect(!!week.thisWeek).toBe(week.ofThisWeek! >= 0.25);
      if (week.thisWeek) found.this = stop;
      else found.next ||= stop;
      if (!week.thisWeek && week.ofThisWeek! >= 0.2) found.between ||= stop;
    }
    expect(Math.min(found.this, found.next, found.between)).toBeGreaterThan(0);
    stop = found.between;
    expect((await look()).week!.stopLoss!.thisWeek).toBeUndefined();
    price = stop * 1.0001;
    expect((await look()).week!.stopLoss!.thisWeek).toBe(true);
    price = last;
    expect((await look()).week!.stopLoss!.thisWeek).toBe(true);
    // Closed for the weekend, the coming week is the first
    [now, stop] = ['2026-12-19T12:00:00Z', last * 0.999];
    const closed = (await look()).week!.stopLoss!;
    expect([closed.thisWeek, closed.ofThisWeek]).toEqual([undefined, undefined]);
  });
  it('tells once where positions share a level', async () => {
    const watch = watcher([{ takeProfit: 100.3 }, { takeProfit: 100.3 }], '2026-12-15T12:00:00Z');
    await watch.check();
    const events = store.corporateEvents().filter((e) => e.kind === 'near');
    expect(events).toHaveLength(1);
    expect(events[0].text).toContain('of 2 positions');
  });
  it('turns the levels round for a short position', async () => {
    const watch = watcher([{ side: 'sellShort', stopLoss: 100.3, takeProfit: 70 }], '2026-12-15T12:00:00Z');
    await watch.check();
    expect(Object.keys(watch.view('main')['0'])).toEqual(['stopLoss', 'week']);
    expect(Object.keys(watch.view('main')['0'].week!)).toEqual(['stopLoss']);
  });
  it('frames also with an old price, but not a dead listing', async () => {
    const old = watcher([{ stopLoss: 99.9 }], '2026-12-15T12:00:00Z', '2026-12-15T04:00:00Z');
    await old.check();
    expect(old.view('main')['0'].stopLoss?.next).toBe(undefined);
    store.close();
    // Closed for the weekend: Monday
    const shares = watcher([{ stopLoss: 99.9 }], '2026-12-11T23:00:00Z', '2026-12-11T16:30:00Z', 'stock');
    await shares.check();
    expect(shares.view('main')['0'].stopLoss?.next).toBe(dayNumber('2026-12-14'));
    store.close();
    const dead = watcher([{ stopLoss: 99.9 }], '2026-12-15T12:00:00Z', '2026-12-08T12:00:00Z');
    await dead.check();
    expect(dead.view('main')).toEqual({});
  });
  it('keeps a frame until the level is reached or moved, or the price has moved away', async () => {
    store = new Store(':memory:');
    const start = '2026-12-15T12:00:00Z';
    let [now, quote, price, spare, stop] = [start, start, 100, 120, 99.6];
    let open = true;
    const make = () => new NearLevelWatch(store, {
      accounts: () => [{ key: 'main', label: '', positions: async () => (open ? [{ positionId: 'a', symbol: 'BLOK', side: 'buy', stopLoss: stop }] as Position[] : []) }],
      find: async (symbol) => ({ id: 1, symbol, name: symbol, market: 'us' }),
      quotes: async (list) => list.map((i) => ({ symbol: i.symbol, bid: price, ask: price, time: quote, delayed: false })),
      candles: async () => bars, spare: () => spare, now: () => at(now),
    });
    let watch = make();
    const framed = async () => {
      await watch.check();
      return !!watch.view('main').a?.stopLoss;
    };
    const told = () => store.corporateEvents().filter((e) => e.kind === 'near').length;
    expect(await framed()).toBe(true);
    // Quiet until the day has nearly run out
    now = '2026-12-15T21:55:00Z';
    expect(await framed()).toBe(true);
    // The next trading day is still ahead
    expect(watch.view('main').a.stopLoss?.kept).toBe(undefined);
    expect(told()).toBe(1);
    // A little further away, with a new price
    [price, quote] = [100.1, now];
    expect(await framed()).toBe(true);
    // A restart, before the volatility is loaded
    [watch, spare] = [make(), 5];
    expect(watch.view('main').a?.stopLoss?.price).toBe(99.6);
    expect(await framed()).toBe(true);
    expect(told()).toBe(1);
    // No price
    [spare, price] = [120, 0];
    expect(await framed()).toBe(true);
    // Away
    price = 105;
    expect(await framed()).toBe(false);
    // Back, the level moved
    [now, quote, price] = ['2026-12-16T12:00:00Z', '2026-12-16T12:00:00Z', 100];
    expect(await framed()).toBe(true);
    stop = 90;
    expect(await framed()).toBe(false);
    stop = 99.6;
    expect(await framed()).toBe(true);
    // Reached
    open = false;
    expect(await framed()).toBe(false);
  });
  it('takes the last price of US shares over a weekend, for the next trading day, and tells once', async () => {
    store = new Store(':memory:');
    let now = '';
    let quote = '2026-12-11T20:59:59Z';
    let bid = 100;
    const watch = new NearLevelWatch(store, {
      accounts: () => [{ key: 'main', label: '', positions: async () => [
        { positionId: 'rth', symbol: 'MSTR.RTH', side: 'buy', stopLoss: 99.6 },
        { positionId: 'all', symbol: 'TSLA', side: 'buy', takeProfit: 100.4 },
        { positionId: 'far', symbol: 'TSLA', side: 'buy', takeProfit: 130 },
      ] as Position[] }],
      find: async (symbol) => ({ id: symbol.length, symbol, name: symbol, market: symbol.endsWith('.RTH') ? 'stock' : 'us' }),
      // RTH's own price would be far from its stop loss
      quotes: async (list) => list.map((i) => ({ symbol: i.symbol, bid: i.symbol.endsWith('.RTH') ? 150 : bid, ask: bid, time: quote, delayed: false })),
      candles: async () => bars, spare: () => 120, now: () => at(now),
    });
    const monday = dayNumber('2026-12-14');
    const told = () => store.corporateEvents().filter((e) => e.kind === 'near');
    for (now of ['2026-12-11T21:05:00Z', '2026-12-12T15:00:00Z', '2026-12-12T23:00:00Z', '2026-12-13T16:00:00Z']) {
      await watch.check();
      const view = watch.view('main');
      expect(Object.keys(view).sort()).toEqual(['all', 'rth']);
      expect([view.all.takeProfit?.next, view.rth.stopLoss?.next]).toEqual([monday, monday]);
      expect(told()).toHaveLength(2);
    }
    expect(told().every((e) => e.text.includes('within the next two trading days') && e.text.includes('last price 100'))).toBe(true);
    // Monday's trading day begins on Sunday at 17:00 in New York: then it is today, without another notification
    for (now of ['2026-12-13T22:30:00Z', '2026-12-14T09:00:00Z']) {
      await watch.check();
      expect(watch.view('main').all.takeProfit?.next).toBe(undefined);
      expect(watch.view('main').rth.stopLoss).toBeDefined();
      expect(told()).toHaveLength(2);
    }
    // A price of eight days ago is no reason to take them away
    now = '2026-12-19T15:00:00Z';
    await watch.check();
    expect(Object.keys(watch.view('main')).sort()).toEqual(['all', 'rth']);
  });
  it('knows when shares are closed for a weekend', () => {
    store = new Store(':memory:');
    const until = (text: string) => {
      const found = sessionBreak(at(text));
      return found?.weekend ? found.next : null;
    };
    expect(until('2026-12-11T20:59:00Z')).toBe(null);
    expect(until('2026-12-11T21:00:00Z')).toBe(dayNumber('2026-12-14'));
    expect(until('2026-12-14T14:29:00Z')).toBe(dayNumber('2026-12-14'));
    expect(until('2026-12-14T14:30:00Z')).toBe(null);
    expect(until('2026-12-15T22:00:00Z')).toBe(null);
    // Christmas on a Friday and a half day before it
    expect(until('2026-12-24T18:30:00Z')).toBe(dayNumber('2026-12-28'));
    // Martin Luther King Day
    expect(until('2027-01-16T12:00:00Z')).toBe(dayNumber('2027-01-19'));
    // A holiday within the week
    expect(until('2026-11-26T15:00:00Z')).toBe(null);
  });
  it('frames US shares after 17:00 from Monday to Thursday, also with a quiet price', async () => {
    for (const evening of ['2026-12-14T22:05:00Z', '2026-12-15T23:00:00Z', '2026-12-17T22:05:00Z']) {
      const watch = watcher([{ symbol: 'TSLA', stopLoss: 99.9 }], evening, undefined, 'us');
      await watch.check();
      expect(watch.view('main')['0'].stopLoss?.next).toBe(undefined);
      store.close();
    }
    // Also without a new price
    const quiet = watcher([{ symbol: 'BLOK', stopLoss: 99.9 }], '2026-12-15T23:00:00Z', '2026-12-15T21:00:00Z', 'us');
    await quiet.check();
    expect(quiet.view('main')['0'].stopLoss).toBeDefined();
  });
  it('frames RTH positions by the 24/5 price while their session is closed', async () => {
    store = new Store(':memory:');
    let now = '';
    let quote = '';
    const watch = new NearLevelWatch(store, {
      accounts: () => [{ key: 'main', label: '', positions: async () => [
        { positionId: 'rth', symbol: 'MSTR.RTH', side: 'buy', stopLoss: 99.6 },
        { positionId: 'short', symbol: 'MSTR.RTH', side: 'sellShort', stopLoss: 100.4 },
      ] as Position[] }],
      find: async (symbol) => ({ id: symbol.length, symbol, name: symbol, market: symbol.endsWith('.RTH') ? 'stock' : 'us' }),
      quotes: async (list) => list.map((i) => (i.symbol.endsWith('.RTH')
        // RTH's own has none: only the asset's could frame them
        ? { symbol: i.symbol, bid: 0, ask: 0, time: now, delayed: false }
        // Its wide spread at night is no reason for a short's frame
        : { symbol: i.symbol, bid: 100, ask: 103, time: quote || now, delayed: false })),
      candles: async () => bars, spare: () => 120, now: () => at(now),
    });
    const told = () => store.corporateEvents().filter((e) => e.kind === 'near').length;
    // In the session its own price counts
    now = '2026-12-15T15:00:00Z';
    await watch.check();
    expect(watch.view('main')).toEqual({});
    // Closed, but eToro's day goes on: for tomorrow's session
    now = '2026-12-15T21:10:00Z';
    await watch.check();
    expect([watch.view('main').rth.stopLoss?.next, watch.view('main').short.stopLoss?.next]).toEqual([dayNumber('2026-12-16'), dayNumber('2026-12-16')]);
    // Both in one
    expect(told()).toBe(1);
    // eToro's next day has begun: today, also if the 24/5 price is quiet for hours, and not told again
    quote = '2026-12-15T22:10:00Z';
    for (now of ['2026-12-15T22:10:00Z', '2026-12-16T05:00:00Z', '2026-12-16T14:29:00Z']) {
      await watch.check();
      expect(watch.view('main').rth.stopLoss).toBeDefined();
      expect(watch.view('main').rth.stopLoss?.next).toBe(undefined);
      expect(told()).toBe(1);
    }
    // It opens, without a price of its own yet
    now = '2026-12-16T14:30:00Z';
    await watch.check();
    expect(watch.view('main').rth.stopLoss).toBeDefined();
    // A holiday within the week: Christmas Eve's half day
    quote = '';
    now = '2026-12-23T23:30:00Z';
    await watch.check();
    expect(watch.view('main').rth.stopLoss?.next).toBe(undefined);
  });
  it('tells once of a level: not again after the close or on a new day, but again once it moved', async () => {
    store = new Store(':memory:');
    let now = '';
    let stopLoss = 99.9;
    const watch = new NearLevelWatch(store, {
      accounts: () => [{ key: 'main', label: '', positions: async () => [{ positionId: 'rth', symbol: 'MSTR.RTH', side: 'buy', stopLoss }] as Position[] }],
      find: async (symbol) => ({ id: symbol.length, symbol, name: symbol, market: symbol.endsWith('.RTH') ? 'stock' : 'us' }),
      quotes: async (list) => list.map((i) => ({ symbol: i.symbol, bid: 100, ask: 100, time: now, delayed: false })),
      candles: async () => bars, spare: () => 120, now: () => at(now),
    });
    const told = () => store.corporateEvents().filter((e) => e.kind === 'near').length;
    for (now of ['2026-12-15T15:00:00Z', '2026-12-15T21:10:00Z']) {
      await watch.check();
      expect(watch.view('main').rth.stopLoss).toBeDefined();
      expect(told()).toBe(1);
    }
    // A new day
    now = '2026-12-15T22:10:00Z';
    await watch.check();
    expect(told()).toBe(1);
    stopLoss = 99.8;
    now = '2026-12-15T22:20:00Z';
    await watch.check();
    expect(told()).toBe(2);
  });
  // Days that wander, so that runs of them get further than one
  const wandering = (): Candle[] => {
    let [close, seed] = [100, 7];
    return Array.from({ length: 400 }, (_, n) => {
      const open = close;
      seed = (seed * 16807) % 2147483647;
      close *= Math.exp(0.02 * ((seed / 2147483647) * 2 - 1));
      return { time: n * 86_400, open, high: Math.max(open, close) * 1.004, low: Math.min(open, close) * 0.996, close };
    });
  };
  /** The level below 100 that has about this chance within `share` days */
  const below = (days: Candle[], share: number, chance: number) => {
    let away = 0.01;
    while (afterMoves(chanceWithin(100, 100 - away, volatility(days)!, share, pastMoves(days)), share, livelyOf(days, volatility(days))) > chance) away += 0.02;
    return 100 - away;
  };
  const watching = (days: Candle[], time: string, stopLoss: number) => {
    store = new Store(':memory:');
    return new NearLevelWatch(store, {
      accounts: () => [{
        key: 'main', label: '',
        positions: async () => [{ positionId: 'p', symbol: 'AUDUSD', side: 'buy', stopLoss }] as Position[],
        orders: async () => [{ orderId: 'o', symbol: 'AUDUSD', side: 'sellShort', amount: 20, triggerRate: stopLoss }],
      }],
      find: async (symbol) => ({ id: 1, symbol, name: symbol, market: 'always' }),
      quotes: async (list) => list.map((i) => ({ symbol: i.symbol, bid: 100, ask: 100, time, delayed: false })),
      candles: async () => days, spare: () => 120, now: () => at(time),
    });
  };
  it('frames for W% what may be reached by the end of next week, without notifications', async () => {
    const days = wandering();
    // A Friday: only next week's five days could get that far
    const time = '2026-12-18T09:00:00Z';
    const watch = watching(days, time, below(days, 5.6, 0.35));
    await watch.check();
    const levels = watch.view('main').p;
    expect([levels.stopLoss, !!levels.week?.stopLoss]).toEqual([undefined, true]);
    expect(store.corporateEvents().filter((e) => e.kind === 'near')).toHaveLength(0);
    store.close();
    const saturday = watcher([{ symbol: 'TSLA', stopLoss: 98.5 }], '2026-12-12T15:00:00Z', '2026-12-11T20:59:00Z', 'us');
    await saturday.check();
    expect(saturday.view('main')['0'].week?.stopLoss?.next).toBe(dayNumber('2026-12-14'));
  });
  it('counts what is left of a week', () => {
    store = new Store(':memory:');
    const left = (date: string, kind: 'us' | 'always' | 'stock' = 'us', weekends = false) => daysAfter(kind, weekends, dayNumber(date));
    expect([left('2026-12-14'), left('2026-12-18'), left('2026-12-21'), left('2026-12-21', 'stock')]).toEqual([4, 0, 3, 4]);
    expect([left('2026-12-14', 'always', true), left('2026-12-18', 'always', true), left('2026-12-18', 'always')]).toEqual([6, 2, 0]);
    const withNext = (date: string, kind: 'us' | 'always' = 'always', weekends = false) => daysAfter(kind, weekends, dayNumber(date), 1);
    expect([withNext('2026-12-16'), withNext('2026-12-18'), withNext('2026-12-21', 'us'), withNext('2026-12-18', 'always', true)]).toEqual([7, 5, 7, 9]);
  });
  it("takes the ticker's own days into account, each direction apart", () => {
    store = new Store(':memory:');
    // Falls 4 % below the close before on two days of three, and hardly rises above it
    const falling = Array.from({ length: 200 }, (_, n): Candle => ({ time: n * 86_400, open: 100, high: 100.5, low: n % 3 ? 96 : 99.5, close: 100 }));
    const [days, daily] = [pastMoves(falling), volatility(falling)!];
    const plain = probability(100, 96.5, daily, 1);
    expect(chanceToday(100, 96.5, daily, 1, days)).toBeGreaterThan(plain);
    expect(chanceToday(100, 103.5, daily, 1, days)).toBeLessThan(plain);
    expect(chanceToday(100, 96.5, daily, 1, [])).toBe(plain);
    expect(chanceToday(100, 96.5, daily, 0.2, days)).toBeLessThan(chanceToday(100, 96.5, daily, 1, days));
  });
  it('frames orders, automatic waiting orders and alarms, and tells of orders from the day after they were made', async () => {
    store = new Store(':memory:');
    const start = '2026-12-15T12:00:00Z';
    let now = start;
    const order = { symbol: 'GOLD', amount: 50, created: start };
    const watch = new NearLevelWatch(store, {
      accounts: () => [
        {
          key: 'main', label: '',
          orders: async () => [
            { ...order, orderId: 'buy', side: 'buy', triggerRate: 99.7 }, { ...order, orderId: 'short', side: 'sellShort', triggerRate: 100.3 },
            { ...order, orderId: 'far', side: 'buy', triggerRate: 70 }, { ...order, orderId: 'gone', side: 'buy', triggerRate: 99.8, busy: 'cancelling' },
          ],
          waiting: () => [
            { ...order, id: 'auto', side: 'buy', triggerRate: 99.6, auto: true }, { ...order, id: 'manual', side: 'buy', triggerRate: 99.6 },
            { ...order, id: 'sent', side: 'buy', triggerRate: 99.6, auto: true, sent: true },
          ],
        },
        { key: 'alarms', label: '', alarms: () => [
          { id: 'a', symbol: 'GOLD', price: 99.5, above: false, created: at(start) },
          { id: 'done', symbol: 'GOLD', price: 99.5, above: false, created: at(start), triggered: at(start) },
        ] },
      ],
      find: async (symbol) => ({ id: 1, symbol, name: symbol, market: 'always' }),
      quotes: async (list) => list.map((i) => ({ symbol: i.symbol, bid: 100, ask: 100, time: now, delayed: false })),
      candles: async () => bars, spare: () => 120, now: () => at(now),
    });
    const told = () => store.corporateEvents().filter((e) => e.kind === 'near').map((e) => e.text);
    await watch.check();
    expect(Object.keys(watch.view('main')).sort()).toEqual(['order:buy', 'order:short', 'waiting:auto', 'waiting:manual']);
    expect(Object.keys(watch.view('alarms'))).toEqual(['alarm:a']);
    expect(watch.view('main')['order:buy'].week?.trigger?.price).toBe(99.7);
    expect(told()).toEqual([]);
    now = '2026-12-16T12:00:00Z';
    await watch.check();
    await watch.check();
    expect(told()).toHaveLength(1);
    expect(told()[0]).toContain('GOLD may reach 3 levels');
    expect(told()[0]).toContain('short order of $50 at 100.3 (');
    expect(told()[0]).toContain('automatic buy order of $50 at 99.6 in the waiting list (');
    // The one that isn't automatic has only its frame
    expect(told()[0].match(/in the waiting list/g)).toHaveLength(1);
  });
  it('frames and tells everything from a quarter, also what is only likely by the next trading day', async () => {
    const days = wandering();
    const watch = watching(days, '2026-12-15T21:30:00Z', below(days, 1.03, 0.32));
    await watch.check();
    const view = watch.view('main');
    const chance = watch.chancesOf('main').p.stopLoss!;
    // Hardly today, as the day is about to end
    expect(chance.today).toBeLessThan(0.1);
    expect(chance.day).toBeGreaterThanOrEqual(0.25);
    expect(chance.day).toBeLessThan(0.5);
    expect(chance.week).toBeGreaterThanOrEqual(chance.day);
    expect(view.p.stopLoss?.chance).toBe(chance.day);
    expect(view.p.week?.stopLoss).toBeDefined();
    expect(view['order:o'].trigger).toBeDefined();
    const told = store.corporateEvents().filter((e) => e.kind === 'near').map((e) => e.text);
    expect(told).toHaveLength(1);
    expect(told[0]).toMatch(/may reach 2 levels today or on the next trading day .*stop loss [\d.]+ \(\d+ %, today (<1|\d) %\).*short order of \$20/);
  });
  it('puts the levels of one ticker that are found together into one notification, the likeliest first', async () => {
    store = new Store(':memory:');
    const stop = (id: string, stopLoss: number, symbol = 'BMNR') => ({ positionId: id, symbol, side: 'buy', stopLoss }) as Position;
    const target = { positionId: 't', symbol: 'BMNR', side: 'buy', takeProfit: 100.2 } as Position;
    const held = [stop('a', 99.2), stop('b', 99.8), stop('c', 99.4), stop('d', 99.8), target, stop('g', 99.7, 'CRCL')];
    let now = '2026-12-15T12:00:00Z';
    const watch = new NearLevelWatch(store, {
      accounts: () => [
        { key: 'main', label: '', positions: async () => held },
        { key: 'real', label: 'Real account: ', positions: async () => [stop('r', 99.8)] },
      ],
      find: async (symbol) => ({ id: 1, symbol, name: symbol, market: 'always' }),
      quotes: async (list) => list.map((i) => ({ symbol: i.symbol, bid: 100, ask: 100, time: now, delayed: false })),
      candles: async () => bars, spare: () => 120, now: () => at(now),
    });
    const told = () => store.corporateEvents().filter((e) => e.kind === 'near').map((e) => e.text);
    await watch.check();
    await watch.check();
    expect(told()).toHaveLength(3);
    // Of each kind the nearest only, with its frame: the next ones follow from it
    const two = told().find((t) => t.startsWith('BMNR'))!;
    expect(two).toMatch(/^BMNR may reach 2 levels .*last price 100\)/);
    expect(two).toContain('stop loss 99.8 of 2 positions');
    expect(two).toContain('take profit 100.2');
    expect(Object.keys(watch.view('main')).sort()).toEqual(['b', 'd', 'g', 't']);
    expect(told().find((t) => t.startsWith('CRCL'))).toContain('may reach its stop loss 99.7 (last price 100): about');
    expect(told().find((t) => t.startsWith('Real account: BMNR'))).toContain('its stop loss 99.8');
    // A further one isn't told, one that comes before is, by itself
    held.push(stop('h', 99.1));
    now = '2026-12-15T12:00:30Z';
    await watch.check();
    expect(told()).toHaveLength(3);
    held.push(stop('i', 99.9));
    now = '2026-12-15T12:01:00Z';
    await watch.check();
    expect(told()).toHaveLength(4);
    expect(told().filter((t) => t.includes('its stop loss 99.9'))).toHaveLength(1);
    // Also once that one and those after it are gone, the next one isn't news
    held.splice(0, held.length, stop('a', 99.2), stop('h', 99.1));
    now = '2026-12-15T12:02:00Z';
    await watch.check();
    expect(told()).toHaveLength(4);
  });
  it('keeps a frame that only fades as the time runs out', async () => {
    const days = wandering();
    const level = below(days, 1.03, 0.16);
    store = new Store(':memory:');
    let time = '2026-12-14T23:00:00Z';
    const watch = new NearLevelWatch(store, {
      accounts: () => [{ key: 'main', label: '', positions: async () => [{ positionId: 'p', symbol: 'AUDUSD', side: 'buy', stopLoss: level }] as Position[] }],
      find: async (symbol) => ({ id: 1, symbol, name: symbol, market: 'always' }),
      quotes: async (list) => list.map((i) => ({ symbol: i.symbol, bid: 100, ask: 100, time, delayed: false })),
      candles: async () => days, spare: () => 120, now: () => at(time),
    });
    await watch.check();
    expect(watch.view('main').p?.stopLoss).toBeDefined();
    time = '2026-12-15T21:50:00Z';
    await watch.check();
    expect(watch.view('main').p?.stopLoss?.kept).toBe(true);
    expect(store.corporateEvents().filter((e) => e.kind === 'near')).toHaveLength(1);
  });
  it('counts longer times by runs of days and raises chances after strong moves either way', () => {
    store = new Store(':memory:');
    const days = wandering();
    const [moves, daily] = [pastMoves(days), volatility(days)!];
    const within = (share: number) => chanceWithin(100, 97, daily, share, moves);
    expect(within(8)).toBeGreaterThan(within(2));
    expect(within(2)).toBeGreaterThan(within(1));
    expect(afterMoves(0.2, 2, { moved: 2, rising: 0 })).toBeGreaterThan(afterMoves(0.2, 2, { moved: 0, rising: 0 }));
    expect(afterMoves(0.2, 2, { moved: 1, rising: 0.3 })).toBeGreaterThan(afterMoves(0.2, 2, { moved: 1, rising: -0.3 }));
    const turned = (sign: number) => livelyOf([...days, ...[1, 2, 3].map((n) => {
      const close = days.at(-1)!.close * Math.exp(sign * 0.03 * n);
      return { time: (400 + n) * 86_400, open: close, high: close * 1.001, low: close * 0.999, close };
    })], daily)!.moved;
    expect(turned(-1)).toBeCloseTo(turned(1), 6);
  });
  it("puts an order's chance a little against the recent direction", () => {
    store = new Store(':memory:');
    const rising = recentMoves([90, 92, 94, 96, 98].map((close, n): Candle => ({ time: n * 86_400, open: close, high: close + 1, low: close - 1, close })));
    expect(directed(0.3, 98, 102, 0.02, rising)).toBeLessThan(0.3);
    expect(directed(0.3, 98, 94, 0.02, rising)).toBeGreaterThan(0.3);
    expect(Math.abs(directed(0.5, 98, 102, 0.001, rising) - 0.5)).toBeLessThan(0.04);
    expect(directed(0.3, 98, 102, 0.02, null)).toBe(0.3);
  });
  it("counts an order's day by the trading day too", () => {
    store = new Store(':memory:');
    expect(madeToday('2026-12-15T22:30:00Z', at('2026-12-16T20:00:00Z'))).toBe(true);
    expect(madeToday('2026-12-14T12:00:00Z', at('2026-12-16T12:00:00Z'))).toBe(false);
    expect(madeToday(undefined, at('2026-12-16T12:00:00Z'))).toBe(false);
  });
  it('waits for the volatility while few requests are left', async () => {
    const watch = watcher([{ stopLoss: 99.9 }], '2026-12-15T12:00:00Z', undefined, 'always', 100, 5);
    await watch.check();
    expect(watch.view('main')).toEqual({});
  });
  it('is less likely further away and later in the day', () => {
    store = new Store(':memory:');
    const daily = volatility(bars)!;
    expect(probability(100, 100, daily, 1)).toBeCloseTo(1, 3);
    expect(probability(100, 101, daily, 1)).toBeGreaterThan(probability(100, 102, daily, 1));
    expect(probability(100, 101, daily, 1)).toBeGreaterThan(probability(100, 101, daily, 0.2));
    expect(tradingDay(at('2026-12-15T22:30:00Z'))).toEqual({ day: dayNumber('2026-12-16'), hours: 0.5 });
  });
});

describe('Add to watchlist', () => {
  const list: ListItem[] = [{ symbol: 'AAA' }, { section: 'S' }, { symbol: 'MSTR' }, { section: 'S' }, { symbol: 'BBB' }];
  const part = (at: number) => partsOf(list, 'MSTR')[at];
  it('tells the parts of a list apart, also two of one name', () => {
    expect(partsOf(list, 'MSTR').map((p) => [p.name, p.has])).toEqual([[null, false], ['S', true], ['S', false]]);
  });
  it('puts a ticker at the end of the part that was ticked, once', () => {
    expect(setListed(list, 'MSTR', part(0), true)).toEqual([list[0], { symbol: 'MSTR' }, ...list.slice(1)]);
    expect(setListed(list, 'MSTR', part(2), true)).toEqual([...list, { symbol: 'MSTR' }]);
    expect(setListed(list, 'MSTR', part(1), true)).toBe(list);
    expect(setListed([], 'MSTR', null, true)).toEqual([{ symbol: 'MSTR' }]);
  });
  it('takes it out of that part, or of the whole list', () => {
    const twice = [...list, { symbol: 'MSTR' }];
    expect(setListed(twice, 'MSTR', part(2), false)).toEqual(list);
    expect(setListed(twice, 'MSTR', null, false)).toEqual(list.filter((i) => i.symbol !== 'MSTR'));
  });
  it('changes nothing if the section is gone', () => {
    expect(setListed([{ section: 'Other' }], 'MSTR', part(1), true)).toBeNull();
  });
  it('says where it is, once all lists are loaded', () => {
    const lists = [{ id: 'a', name: 'First' }, { id: 'b', name: 'Second' }];
    expect(listedText(lists, { a: list }, 'MSTR')).toBe('');
    expect(listedText(lists, { a: list, b: [{ symbol: 'MSTR' }] }, 'MSTR')).toBe('On watchlists:\n  First › S\n  Second');
    expect(listedText(lists, { a: list, b: [] }, 'ZZZ')).toBe('Not on a watchlist');
  });
});
