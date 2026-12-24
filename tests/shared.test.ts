import { describe, expect, it } from 'vitest';
import { isOutlier, outlierOf, rangeWithout } from '../shared/outliers';
import { averagePace, decimalsOf, indexToTime, nudged, placeTip, timeToIndex } from '../shared/geometry';
import { barsMoved, barsResized, barsScale, barsTurned, buildShape, CLICKS, defaultStyle, hitShape, makePattern, patternBars, regression, validPointCount, vwap, type View } from '../shared/drawings';
import { candleTone, crosses, deviation, macd, rsi, rsiExtremes, shrinking, streakEvents, sma, smaAhead, smaWidth, streaks, untilFlat } from '../shared/indicators';
import { checkLevels, checkOrder, defaultTakeProfit } from '../shared/order';
import { DRAWING_TYPES, type Candle, type DrawingType, type Style } from '../shared/types';
import { parseFormula } from '../shared/formula';
import { breakeven, closedIn, periodStart } from '../shared/positions';
import type { ClosedPosition, Position } from '../shared/types';
import { etoroUrl, researchLinks } from '../shared/research';
import { guessTvSymbol, sameTicker, tvUrl, withoutExchange } from '../shared/tradingview';
import { convertDrawings, parseColor, type TvDrawing } from '../shared/tvImport';

describe('indicators', () => {
  it('SMA', () => expect(sma([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]));
  it('SMA with the price staying where it is', () => {
    expect(smaAhead([1, 2, 3, 4, 5, 8], 3, 4)).toEqual([7, 8, 8, 8]);
    expect(smaAhead([1, 2], 3, 4)).toEqual([]);
    expect(smaAhead([], 3, 4)).toEqual([]);
  });
  it('candle colours: compared with the close before, and with the open', () => {
    const before = { close: 10 };
    expect(candleTone({ open: 10.5, close: 11 }, before)).toBe('green');
    expect(candleTone({ open: 12, close: 11 }, before)).toBe('blue');
    expect(candleTone({ open: 8, close: 9 }, before)).toBe('orange');
    expect(candleTone({ open: 9.5, close: 9 }, before)).toBe('red');
    expect(candleTone({ open: 9, close: 10 })).toBe('green');
    expect(candleTone({ open: 10, close: 9 })).toBe('red');
  });
  it('stretches with the RSI at least as extreme as now', () => {
    expect(rsiExtremes([null, 29, 25, 35, 30.001, 60, 80, 30])).toEqual({ over: false, stretches: [{ from: 1, to: 2, peak: 2 }, { from: 4, to: 4, peak: 4 }, { from: 7, to: 7, peak: 7 }] });
    expect(rsiExtremes([20, 71, 69, 70, 75, 70])).toEqual({ over: true, stretches: [{ from: 1, to: 1, peak: 1 }, { from: 3, to: 5, peak: 4 }] });
    expect(rsiExtremes([20, 80, 50]).stretches).toEqual([]);
    expect(rsiExtremes([]).stretches).toEqual([]);
  });
  it('histogram bars on their way back to zero', () => {
    expect(shrinking([null, 1, 2, 1, -3, -2, -4, 1])).toEqual([false, false, false, true, false, true, false, false]);
  });
  it('closes in a row, compared with the close before', () => {
    expect(streaks([5, 6, 7, 7, 8, 7, 6, 5, 6])).toEqual([null, 1, 2, 0, 1, -1, -2, -3, 1]);
    expect(streaks([])).toEqual([]);
  });
  it('finds every row as long as the newest one, also inside longer ones', () => {
    // Two in a row are nothing, three are, and so is one the other way right after three
    expect(streakEvents([null, -1, -2, -3, 1, 2, -1, -2])).toEqual({ ends: [], bars: [] });
    expect(streakEvents([null, -1, -2, -3, 1, -1, -2, -3])).toEqual({ ends: [3, 7], bars: [3, 2, 1, 7, 6, 5] });
    expect(streakEvents([null, -1, -2, -3, 1, -1, 1, -1, -2, -3, 1])).toEqual({ ends: [4, 10], bars: [4, 3, 2, 1, 10, 9, 8, 7] });
    // Not after a row of four
    expect(streakEvents([null, -1, -2, -3, -4, 1, -1, -2, -3, 1]).ends).toEqual([9]);
    expect(streakEvents([])).toEqual({ ends: [], bars: [] });
  });
  it('projects only until an average is flat, so that there are no crosses on that part', () => {
    expect(untilFlat([3, 2, 1, 1, 1], 4)).toEqual([3, 2, 1]);
    expect(untilFlat([3, 2, 1], 4)).toEqual([3, 2, 1]);
    expect(untilFlat([1, 1, 1], 4)).toEqual([1]);
    expect(untilFlat([1, 1, 1], 1)).toEqual([]);
    expect(untilFlat([], 1)).toEqual([]);
    // The 20 has only the last price in it after 19 bars, the 100 not within 50
    const closes = Array.from({ length: 300 }, (_, i) => 100 + Math.sin(i / 3) * 7);
    expect([20, 50, 100].map((p) => untilFlat(smaAhead(closes, p, 50), 0).length)).toEqual([19, 49, 50]);
    expect(crosses([3, 3, 2, 1, null, null], [4, 4, 4, 4, 2, 0])).toEqual([]);
  });

  it('crosses, also when both are equal in between, but not when they only touch', () => {
    expect(crosses([null, 1, 3, 3, 1], [2, 2, 2, 2, 2])).toEqual([{ index: 2, up: true }, { index: 4, up: false }]);
    expect(crosses([1, 2, 2, 3], [2, 2, 2, 2])).toEqual([{ index: 3, up: true }]);
    expect(crosses([1, 2, 1, 2 + 1e-12, 1], [2, 2, 2, 2, 2])).toEqual([]);
  });

  it('RSI matches the widely published 14-period Wilder example', () => {
    const closes = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28, 46.0];
    const r = rsi(closes, 14);
    expect(r[13]).toBeNull();
    expect(r[14]).toBeCloseTo(70.46, 1);
    expect(r[15]).toBeCloseTo(66.25, 1);
  });

  it('RSI at the extremes', () => {
    const up = Array.from({ length: 20 }, (_, i) => i + 1);
    expect(rsi(up).at(-1)).toBe(100);
    expect(rsi([...up].reverse()).at(-1)).toBe(0);
    expect(rsi(Array(20).fill(5)).at(-1)).toBe(50);
  });

  it('MACD starts where it has enough data, and settles at the known value for a straight line', () => {
    // On a line rising by 1, an EMA lags by (period - 1) / 2, so MACD = (26 - 12) / 2 = 7
    const m = macd(Array.from({ length: 60 }, (_, i) => i));
    expect(m.line[24]).toBeNull();
    expect(m.line[25]).toBeCloseTo(7);
    expect(m.signal[32]).toBeNull();
    expect(m.signal[33]).toBeCloseTo(7);
    expect(m.histogram[59]).toBeCloseTo(0);
  });

  it('copes with too little data', () => {
    expect(macd([1, 2]).line).toEqual([null, null]);
    expect(rsi([])).toEqual([]);
  });
});

describe('drawing positions', () => {
  const times = [100, 200, 300, 900]; // a weekend-style gap before the last bar
  it('converts both ways, inside gaps and beyond both ends', () => {
    for (const [time, index] of [[100, 0], [250, 1.5], [600, 2.5], [900, 3], [1100, 5], [0, -1]]) {
      expect(timeToIndex(times, time, 100)).toBeCloseTo(index);
      expect(indexToTime(times, index, 100)).toBe(time);
    }
  });
  it('reads price precision', () => {
    expect(decimalsOf([1.12345, 2])).toBe(5);
    expect(decimalsOf([230])).toBe(2);
  });
});

describe('default take profit', () => {
  it("is a profit of 10 times the amount, as eToro's", () => {
    expect(defaultTakeProfit('buy', 100, 1, 2)).toBe(1100);
    expect(defaultTakeProfit('buy', 30.11, 5, 2)).toBe(90.33);
    expect(defaultTakeProfit('sellShort', 100, 20, 2)).toBe(50);
  });
  it("is the lowest price for a short that can't make that much", () => {
    expect(defaultTakeProfit('sellShort', 100, 5, 2)).toBe(0.01);
    expect(defaultTakeProfit('sellShort', 100, 10, 4)).toBe(0.0001);
  });
  it('has none without a trigger price', () => expect(defaultTakeProfit('buy', NaN, 1, 2)).toBeUndefined());
});

describe('order checks', () => {
  const buy = { side: 'buy' as const, triggerRate: 100, amount: 50 };
  const short = { side: 'sellShort' as const, triggerRate: 100, amount: 50 };
  it('accepts sensible orders', () => {
    expect(checkOrder({ ...buy, stopLoss: 90, takeProfit: 120 }, 1000)).toBeNull();
    expect(checkOrder({ ...short, stopLoss: 110, takeProfit: 80 }, 1000)).toBeNull();
    expect(checkOrder({ ...buy, leverage: 5, stopLoss: 90, alarm: 105 }, 1000)).toBeNull();
  });
  it.each([
    [{ ...buy, amount: 1001 }, /limit/], [{ ...buy, amount: NaN }, /amount/], [{ ...buy, triggerRate: 0 }, /trigger/],
    [{ ...buy, stopLoss: 101 }, /below/], [{ ...buy, takeProfit: 99 }, /above/], [{ ...buy, stopLoss: NaN }, /stop loss/],
    [short, /requires a stop loss/], [{ ...short, stopLoss: 99 }, /above/], [{ ...short, stopLoss: 110, takeProfit: 101 }, /below/],
    [{ ...buy, leverage: 5 }, /requires a stop loss/], [{ ...buy, alarm: 0 }, /alarm/], [{ ...buy, leverage: 0 }, /leverage/], [{ ...buy, leverage: 2.5 }, /leverage/],
  ])('refuses %o', (order, reason) => expect(checkOrder(order, 1000)).toMatch(reason));
});

describe('TradingView links', () => {
  it('builds the deep link, guessing the exchange where possible', () => {
    expect(tvUrl(guessTvSymbol('AAPL'))).toBe('https://www.tradingview.com/chart/?symbol=NASDAQ:AAPL');
    expect(guessTvSymbol('VOD.L')).toBe('LSE:VOD');
    expect(guessTvSymbol('BRK.B')).toBe('BRK.B');
    expect(tvUrl('NSE:M&M')).toBe('https://www.tradingview.com/chart/?symbol=NSE:M%26M');
  });
});

describe('bands and widths', () => {
  it('standard deviation of the whole group, as in Bollinger Bands', () => {
    expect(deviation([2, 4, 4, 4, 5, 5, 7, 9], 8)).toEqual([null, null, null, null, null, null, null, 2]);
  });
  it('wider lines for longer averages', () => expect([20, 50, 100, 200].map(smaWidth)).toEqual([1, 2, 3, 4]));
});

describe('shapes', () => {
  const candle = (i: number, close: number, volume?: number): Candle => ({ time: i * 60, open: close, high: close + 1, low: close - 1, close, volume });
  const candles = Array.from({ length: 10 }, (_, i) => candle(i, 100 + i));
  // One bar = 10 px, one unit of price = 1 px
  const view: View = {
    x: (t) => t / 6, y: (p) => 200 - p, width: 400, height: 300, candles, times: candles.map((c) => c.time), step: 60, format: (p) => p.toFixed(2),
  };
  const build = (type: DrawingType, points: [number, number][], style: Partial<Style> = {}, extra = {}) =>
    buildShape({ type, points: points.map(([i, price]) => ({ time: i * 60, price })), style: { ...defaultStyle(type), ...style }, ...extra }, view)!;
  const texts = (b: ReturnType<typeof build>) => b.parts.flatMap((p) => (p.kind === 'text' ? [p.text] : []));
  const lines = (b: ReturnType<typeof build>) => b.parts.flatMap((p) => (p.kind === 'line' ? [p.at] : []));

  it('every shape can be drawn and grabbed', () => {
    for (const type of DRAWING_TYPES) {
      const n = type === 'path' ? 4 : type === 'bars' ? 2 : type === 'triangle' ? 3 : CLICKS[type];
      expect(validPointCount(type, n)).toBe(true);
      const b = build(type, ([[1, 110], [5, 130], [3, 150], [7, 100]] as [number, number][]).slice(0, n), {}, type === 'bars' ? { bars: makePattern(candles, 60, 300) } : {});
      const [first] = lines(b);
      expect(hitShape(b, (first[0][0] + first[1][0]) / 2, (first[0][1] + first[1][1]) / 2), type).not.toBeNull();
      expect(hitShape(b, 390, 295), type).toBeNull();
    }
  });

  it('Fib retracement: the first click is 1, the second 0', () => {
    // Drawn before the levels had their own settings
    const old = { fibLevels: undefined, prices: undefined };
    expect(texts(build('fib', [[0, 100], [5, 200]], { ...old, levels: [0, 0.618, 1] }))).toEqual(['0 (200.00)', '0.618 (138.20)', '1 (100.00)']);
    const zone = build('fib', [[0, 100], [5, 200]], { ...old, levels: [0.382, 0.5, 0.618], hiddenLevels: [0.382, 0.618], levelLabels: false, trendLine: false, oneColor: true });
    expect(texts(zone)).toEqual([]);
    expect(lines(zone)).toHaveLength(1);
    expect(zone.parts.filter((p) => p.kind === 'fill')).toHaveLength(2);
    // New ones: 1.618 starts off
    expect(texts(build('fib', [[0, 100], [5, 200]]))).toHaveLength(7);
  });
  it('Fib retracement with the settings of TradingView: levels, colours, background, reverse, prices and levels', () => {
    const slot = (value: number, color: string, opacity: number, on: boolean) => ({ value, color, opacity, on });
    // The user's screenshot: 0.382 and 0.618 transparent orange (no line, but they bound the background), 0.5 orange and dotted, no labels
    const fibLevels = [slot(0, '#787b86', 100, false), slot(0.236, '#f23645', 100, false), slot(0.382, '#ff9800', 0, true), slot(0.5, '#ff9800', 100, true),
      slot(0.618, '#ff9800', 0, true), slot(0.786, '#4682b4', 100, false), slot(1, '#787b86', 100, false), slot(1.618, '#2962ff', 100, false)];
    const zone = build('fib', [[0, 100], [5, 200]], { fibLevels, line: 'dotted', fillOpacity: 30, levelLabels: false, prices: false });
    expect(texts(zone)).toEqual([]);
    const shown = zone.parts.filter((p) => p.kind === 'line');
    expect(shown.map((p) => p.kind === 'line' && p.color)).toEqual(['#808695', '#ff9800']);
    expect(zone.parts.filter((p) => p.kind === 'fill').map((p) => p.kind === 'fill' && p.color)).toEqual(['#ff9800', '#ff9800']);
    const named = (style: Partial<Style>) => texts(build('fib', [[0, 100], [5, 200]], { fibLevels: [slot(0, '#111111', 100, true), slot(0.618, '#222222', 100, true)], ...style }));
    expect(named({})).toEqual(['0 (200.00)', '0.618 (138.20)']);
    expect(named({ reverse: true, percents: true })).toEqual(['0% (100.00)', '61.8% (161.80)']);
    expect(named({ levelLabels: false })).toEqual(['200.00', '138.20']);
    expect(named({ prices: false })).toEqual(['0', '0.618']);
    // Extended both ways, the levels cross the whole chart
    expect(lines(build('fib', [[2, 100], [5, 200]], { fibLevels: [slot(0.5, '#111111', 100, true)], extendLeft: true, extendRight: true, trendLine: false }))[0].map(([x]) => x)).toEqual([0, 400]);
  });
  it('text is in the middle of a line, which has a gap there that can still be clicked', () => {
    const points: Partial<Record<DrawingType, [number, number][]>> = {
      hline: [[0, 100]], hray: [[2, 100]], vline: [[9, 0]], trend: [[1, 110], [19, 150]], ray: [[1, 110], [19, 150]], curve: [[1, 110], [19, 110], [10, 150]],
      path: [[1, 110], [3, 110], [19, 150], [21, 150]], channel: [[1, 110], [19, 150], [1, 80]],
    };
    for (const [type, at] of Object.entries(points) as [DrawingType, [number, number][]][]) {
      const b = build(type, at, {}, { text: 'low' });
      const text = b.parts.find((p) => p.kind === 'text')!;
      const shown = b.parts.filter((p) => p.kind === 'line' && p.alpha !== 0);
      expect(text, type).toMatchObject({ text: 'low', align: 'center', base: 'middle' });
      expect(hitShape({ parts: shown, handles: [] }, ...(text.at as [number, number])), type).toBeNull();
      expect(hitShape({ ...b, handles: [] }, ...(text.at as [number, number])), type).toBe(-1);
      expect(shown.length, type).toBe(lines(build(type, at)).length + 1);
    }
    const trend = build('trend', points.trend!, {}, { text: 'low' });
    expect(trend.parts.find((p) => p.kind === 'text')!.at).toEqual([100, 70]);
    expect([lines(trend)[0][0], lines(trend).at(-1)!.at(-1)]).toEqual([[10, 90], [190, 50]]);
    // Only the end of a path has an arrow
    expect(build('path', points.path!, {}, { text: 'low' }).parts.flatMap((p) => (p.kind === 'line' ? [!!p.arrow] : []))).toEqual([false, false, true]);
  });
  it('text goes above a line that is too short for it', () => {
    const b = build('trend', [[1, 110], [5, 110]], {}, { text: 'a long text' });
    expect(b.parts.find((p) => p.kind === 'text')).toMatchObject({ base: 'bottom', at: [30, 84] });
    expect(lines(b)).toHaveLength(1);
  });
  it('text above, inside and below a rectangle', () => {
    const at = (textV: Style['textV']) => build('rect', [[1, 110], [5, 150]], { textV }, { text: 'zone' }).parts.find((p) => p.kind === 'text');
    expect(at('top')).toMatchObject({ at: [30, 45], base: 'bottom' });
    expect(at('middle')).toMatchObject({ at: [30, 70], base: 'middle' });
    expect(at('bottom')).toMatchObject({ at: [30, 95], base: 'top' });
    expect(defaultStyle('rect').textV).toBe('middle');
  });
  it('measures prices and time', () => {
    expect(texts(build('priceRange', [[0, 200], [5, 150]]))).toEqual(['−50.00 (−25.00%)']);
    expect(texts(build('dateRange', [[0, 200], [7, 150]]))).toEqual(['7 bars, 7m']);
  });
  it('a parallel channel keeps its distance', () => {
    const [a, b] = lines(build('channel', [[0, 100], [10, 120], [5, 130]]));
    expect(a.map(([, y]) => y)).toEqual([100, 80]);
    expect(b.map(([, y]) => y)).toEqual([80, 60]);
  });
  it('a bars pattern resizes by its frame and keeps its scale', () => {
    const shape = { type: 'bars' as const, bars: [[1, 1.2, 0.9, 1.1], [1.1, 1.5, 1, 1.4]], style: defaultStyle('bars'), points: [{ time: 60, price: 100 }, { time: 120, price: 140 }] };
    expect(barsScale(shape).k).toBeCloseTo(1);
    // The top right corner to 200: the low stays at 90, the high goes from 150 to 200
    const big = { ...shape, points: barsResized(shape, 1, { time: 180, price: 200 }) };
    expect(barsScale(big).price(1.5)).toBeCloseTo(200);
    expect(barsScale(big).price(0.9)).toBeCloseTo(90);
    expect(big.points[1].time).toBe(180);
    const moved = barsMoved(big, 10, [60, 180]);
    expect(barsScale({ ...big, points: moved }).k).toBeCloseTo(barsScale(big).k);
    const turned = { ...big, style: { ...big.style, flip: true }, points: barsTurned(big, { flip: true }) };
    expect(barsScale(turned).k).toBeCloseTo(barsScale(big).k);
  });
  it('a parallel channel extends to the right edge', () => {
    const [a, b] = lines(build('channel', [[0, 100], [10, 120], [5, 130]], { extendRight: true }));
    expect(a[1][0]).toBe(view.width);
    const [short] = lines(build('channel', [[0, 100], [10, 120], [5, 130]]));
    const slope = ([p, q]: number[][]) => (q[1] - p[1]) / (q[0] - p[0]);
    expect(slope(a)).toBeCloseTo(slope(short));
    expect(b[1][1] - a[1][1]).toBe(-20);
  });
  it('a ray goes on past its second point only', () => {
    const [[start, end]] = lines(build('ray', [[1, 100], [2, 100]]));
    expect(start).toEqual([10, 100]);
    expect(end[0]).toBeGreaterThan(400);
  });
  it('regression through the closes', () => {
    expect(regression([1, 2, 3, 4])).toEqual({ slope: 1, start: 1, deviation: 0 });
    expect(regression([0, 2, 0, 2]).deviation).toBeCloseTo(Math.sqrt(0.8), 10);
  });
  it('VWAP weights by volume, and every bar equally when there is none', () => {
    expect(vwap([candle(0, 10, 1), candle(1, 20, 3)]).values).toEqual([10, 17.5]);
    expect(vwap([candle(0, 10), candle(1, 20)])).toEqual({ values: [10, 15], hasVolume: false });
    expect(texts(build('avwap', [[2, 0]]))).toEqual(['VWAP (no volume data)']);
  });
  it('copies bars, mirrors and flips them', () => {
    const bars = makePattern([candle(0, 100), { time: 60, open: 100, high: 125, low: 100, close: 125 }], 60, 0);
    expect(bars[1]).toEqual([1, 1.25, 1, 1.25]);
    expect(patternBars(bars, true, false)[0]).toEqual([1, 1, 0.8, 0.8]);
    expect(patternBars(bars, false, true)[1]).toEqual([1, 1, 0.8, 0.8]);
    expect(makePattern(candles, 6000, 9000)).toEqual([]);
  });
});

it('checks the levels of an open position against the current price', () => {
  expect(checkLevels('buy', 100, 99, 101)).toBeNull();
  expect(checkLevels('buy', 100)).toBeNull();
  expect(checkLevels('buy', 100, 101)).toMatch(/current price/);
  expect(checkLevels('sellShort', 100, undefined, 90)).toMatch(/stop loss on short positions/);
});

describe('points beyond the loaded bars', () => {
  it('skips weekends at the average pace, and converts back', () => {
    const day = 86400;
    const weekdays = Array.from({ length: 100 }, (_, i) => (Math.floor(i / 5) * 7 + (i % 5)) * day);
    const pace = averagePace(weekdays, day);
    const last = weekdays.at(-1)!;
    expect(timeToIndex(weekdays, last + day, day, pace)).toBe(100);
    expect(timeToIndex(weekdays, last + 70 * day, day, pace)).toBeCloseTo(99 + 50, -0.5);
    for (const i of [-40, -1, 99.5, 101, 160]) expect(timeToIndex(weekdays, indexToTime(weekdays, i, day, pace), day, pace)).toBeCloseTo(i, 3);
  });
  it('follows the date label\'s calendar where it is given', () => {
    const day = 86400;
    const weekdays = Array.from({ length: 100 }, (_, i) => (Math.floor(i / 5) * 7 + (i % 5)) * day);
    const last = weekdays.at(-1)!;
    // The next weekdays, with a holiday as the third
    const days = [1, 4, 6, 7, 8, 11, 12, 13, 14, 15];
    const paced = { average: averagePace(weekdays, day), ahead: (n: number) => (n <= days.length ? last + days[n - 1] * day : null) };
    expect(timeToIndex(weekdays, last + 4 * day, day, paced)).toBe(101);
    expect(indexToTime(weekdays, 102, day, paced)).toBe(last + 6 * day);
    expect(timeToIndex(weekdays, last + 5 * day, day, paced)).toBeCloseTo(101.5);
    expect(indexToTime(weekdays, 99.5, day, paced)).toBe(last + 0.5 * day);
    for (const i of [99.25, 100, 103.5, 108]) expect(timeToIndex(weekdays, indexToTime(weekdays, i, day, paced), day, paced)).toBeCloseTo(i, 3);
    // Beyond the calendar: the average pace
    expect(timeToIndex(weekdays, last + 70 * day, day, paced)).toBeCloseTo(99 + 50, -0.5);
  });
});

it('recognises the same instrument on another exchange', () => {
  const same = [['NASDAQ:AAPL', 'BATS:AAPL'], ['WING', 'NASDAQ:WING'], ['BITSTAMP:BTCUSD', 'BINANCE:BTCUSDT'], ['FX:EURUSD', 'OANDA:EURUSD'], ['TVC:GOLD', 'tvc:gold']];
  const different = [['NASDAQ:AAPL', 'NASDAQ:AMZN'], ['U', 'TSXV:U'], ['AAPL', 'NASDAQ:AAPL/NASDAQ:QQQ'], ['TVC:GOLD', 'NYSE:GOLD'], ['NASDAQ:AAPL', '']];
  for (const [a, b] of same) expect(sameTicker(a, b), `${a} ${b}`).toBe(true);
  for (const [a, b] of different) expect(sameTicker(a, b), `${a} ${b}`).toBe(false);
});

describe('drawings copied from TradingView', () => {
  const all = { minutes: true, minutesFrom: 1, minutesTo: 59, hours: true, hoursFrom: 1, hoursTo: 24, days: true, daysFrom: 1, daysTo: 366, weeks: true, weeksFrom: 1, weeksTo: 52 };
  const convert = (d: Partial<TvDrawing>, type = 'stock') => convertDrawings({
    symbol: 'NASDAQ:AAPL', type, skipped: [],
    drawings: [{ key: 'k', name: 'trend_line', props: {}, visibility: all, points: [{ time: 1_000_000, price: 10 }, { time: 2_000_000, price: 20 }], ...d }],
  });
  const one = (d: Partial<TvDrawing>) => convert(d).drawings[0];

  it('reads colours', () => {
    expect(parseColor('rgba( 255, 152, 0, 0.5796)')).toEqual({ hex: '#ff9800', alpha: 0.5796 });
    expect(parseColor('#2962FF')).toEqual({ hex: '#2962ff', alpha: 1 });
    expect(parseColor('#abc')).toEqual({ hex: '#aabbcc', alpha: 1 });
    expect(parseColor('red')).toBeNull();
  });

  it('keeps colour, opacity, width, line style and text', () => {
    const d = one({ name: 'horizontal_line', points: [{ time: 1, price: 5 }], props: { linecolor: 'rgba(0, 188, 212, 0.7)', linewidth: 3, linestyle: 1, text: 'A\nB', textcolor: '#ff0000', fontsize: 12, horzLabelsAlign: 'right', vertLabelsAlign: 'top' } });
    expect(d).toMatchObject({ type: 'hline', text: 'A B', upTo: 'TwelveMonths', style: { color: '#00bcd4', opacity: 70, width: 3, line: 'dotted', textSize: 12, textH: 'right', textV: 'bottom' } });
  });

  it('places daily bars on their date, and points that lay in the future', () => {
    const at = (p: object, type?: string) => convert({ name: 'horizontal_ray', points: [{ time: 0, price: 1, ...p }] }, type).drawings[0].points[0].time;
    const date = (y: number, m: number, d: number, h = 0, min = 0) => Date.UTC(y, m - 1, d, h, min) / 1000;
    expect(at({ time: date(2026, 7, 1, 13, 30), interval: '1D' })).toBe(date(2026, 7, 1));
    expect(at({ time: date(2026, 6, 30, 22), interval: '1D' })).toBe(date(2026, 7, 1));
    expect(at({ time: date(2026, 7, 1, 13, 30), interval: '60' })).toBe(date(2026, 7, 1, 13, 30));
    expect(at({ time: date(2026, 7, 1, 13, 30), interval: '1D', offset: 5 })).toBe(date(2026, 7, 8));
    expect(at({ time: date(2026, 7, 1), interval: '1D', offset: 5 }, 'spot crypto')).toBe(date(2026, 7, 6));
    expect(at({ time: date(2026, 7, 1), interval: '1W', offset: 5, shown: date(2026, 8, 3, 13, 30) })).toBe(date(2026, 8, 3));
  });

  it('takes over up to which interval a drawing shows', () => {
    const upTo = (v: object) => { const r = convert({ visibility: { ...all, ...v } }); return [r.drawings[0].upTo, r.changed.intervals]; };
    expect(upTo({})).toEqual(['TwelveMonths', 0]);
    expect(upTo({ months: true })).toEqual(['TwelveMonths', 0]);
    expect(upTo({ months: true, monthsTo: 1 })).toEqual(['OneMonth', 0]);
    expect(upTo({ months: true, monthsFrom: 1, monthsTo: 6 })).toEqual(['ThreeMonths', 0]);
    expect(upTo({ weeksTo: 20 })).toEqual(['ThreeMonths', 0]);
    expect(upTo({ months: false })).toEqual(['TwoWeeks', 0]);
    expect(upTo({ weeksTo: 1 })).toEqual(['OneWeek', 0]);
    expect(upTo({ weeks: false })).toEqual(['TwoDays', 0]);
    expect(upTo({ days: false, weeks: false })).toEqual(['FourHours', 0]);
    expect(upTo({ minutesTo: 10, hours: false, days: false, weeks: false })).toEqual(['FiveMinutes', 0]);
    expect(upTo({ minutes: false })).toEqual(['TwelveMonths', 1]);
    expect(upTo({ minutes: false, hours: false, days: false, weeks: false })).toEqual(['OneMinute', 1]);
  });

  it('turns extended lines into rays', () => {
    const points = one({ props: {} }).points;
    expect(one({ props: { extendRight: true } })).toMatchObject({ type: 'ray', points });
    expect(one({ props: { extendLeft: true } })).toMatchObject({ type: 'ray', points: [...points].reverse() });
    expect(convert({ name: 'extended', props: {} }).changed.extended).toBe(1);
  });

  it('leaves out Fib levels that are switched off, and keeps transparent ones for the fill', () => {
    const d = one({ name: 'fib_retracement', props: { level1: [0, '#111111', false, ''], level3: [0.382, 'rgba(255, 152, 0, 0)', true, ''], level4: [0.5, 'rgba(255, 152, 0, 0.58)', true, ''] } });
    expect(d.style).toMatchObject({ levels: [0.382, 0.5], hiddenLevels: [0.382], oneColor: true, color: '#ff9800', fill: '#ff9800', opacity: 100, levelLabels: true, trendLine: true });
    // Every slot with its own colour and transparency, also the one switched off
    expect(d.style.fibLevels).toEqual([
      { value: 0, color: '#111111', opacity: 100, on: false }, { value: 0.382, color: '#ff9800', opacity: 0, on: true }, { value: 0.5, color: '#ff9800', opacity: 60, on: true },
    ]);
    const plain = one({ name: 'fib_retracement', props: { fillBackground: false, showCoeffs: false, showPrices: false, trendline: { visible: false }, level3: [0.382, 'rgba(255, 152, 0, 0)', true, ''], level4: [0.5, '#ff9800', true, ''] } });
    expect(plain.style).toMatchObject({ levels: [0.5], hiddenLevels: [], fillOpacity: 0, levelLabels: false, prices: false, trendLine: false });
    const more = one({ name: 'fib_retracement', props: { extendLines: true, extendLinesLeft: true, coeffsAsPercents: true, trendline: { color: '#2962ff', linestyle: 1 }, level1: [0.5, '#ff9800', true, ''] } });
    expect(more.style).toMatchObject({ extendLeft: true, extendRight: true, percents: true, trendColor: '#2962ff', trendStyle: 'dotted' });
  });

  it('takes the channel style from its main line', () => {
    const three = [{ time: 1, price: 1 }, { time: 2, price: 2 }, { time: 1, price: 3 }];
    const d = one({ name: 'parallel_channel', points: three, props: { fillBackground: false, level2: { color: '#ff0000', visible: true, coeff: 0, lineStyle: 2, lineWidth: 1 } } });
    expect(d.style).toMatchObject({ color: '#ff0000', line: 'dashed', width: 1, fillOpacity: 0 });
  });

  it('places copied bars at their prices, also turned around', () => {
    const bars = [[100, 120, 90, 110], [110, 150, 100, 140]];
    expect(one({ name: 'bars_pattern', bars })).toMatchObject({ points: [{ price: 100 }, { price: 140 }], bars: [[1, 1.2, 0.9, 1.1], [1.1, 1.5, 1, 1.4]] });
    expect(one({ name: 'bars_pattern', bars: [...bars].reverse(), props: { flipped: true } }).points.map((p) => p.price)).toEqual([140, 100]);
    expect(convert({ name: 'bars_pattern' }).skipped[0].reason).toMatch(/bars/);
    // TradingView's points are the first high and the last low: the bars, kept as drawn, give the height
    expect(one({ name: 'bars_pattern', bars, points: [{ time: 1_000_000, price: 100.5 }, { time: 2_000_000, price: 180 }] }).points[1].price).toBe(bars.at(-1)![3]);
  });

  it('splits a date and price range, and says what it leaves out', () => {
    expect(convert({ name: 'date_and_price_range' }).drawings.map((d) => [d.key, d.type])).toEqual([['k', 'priceRange'], ['k/dates', 'dateRange']]);
    expect(convert({ name: 'elliott_impulse_wave' }).skipped).toEqual([{ name: 'elliott_impulse_wave', reason: 'this app has no such tool' }]);
    expect(convert({ name: 'constructor' }).drawings).toEqual([]);
    expect(convert({ props: { visible: false } }).skipped[0].reason).toMatch(/hidden/);
  });
});

describe('formulas', () => {
  it('calculates in the usual order', () => {
    const at = (text: string, ...values: number[]) => parseFormula(text)?.run(values);
    expect(at('aapl / spy', 340, 680)).toBe(0.5);
    expect(at('A+B*C', 1, 2, 3)).toBe(7);
    expect(at('A-B-C', 10, 2, 3)).toBe(5);
    expect(at('(A+B)/2', 1, 5)).toBe(3);
    expect(at('1/A', 4)).toBe(0.25);
    expect(at('-A+A*0.5', 4)).toBe(-2);
    expect(parseFormula('brk.b/00700.HK/brk.b')).toMatchObject({ text: 'BRK.B/00700.HK/BRK.B', symbols: ['BRK.B', '00700.HK'] });
  });

  it('refuses what is not a formula', () => {
    for (const s of ['AAPL', '', '1+2', 'AAPL/', '/AAPL', 'A//B', '(A+B', 'A+B)', '(A)', 'A B', 'A/B?', 'https://x.example/', '()/A']) expect(parseFormula(s), s).toBeNull();
  });

  it('are linked to the same formula on TradingView', () => {
    expect(guessTvSymbol('AAPL/SPY')).toBe('NASDAQ:AAPL/AMEX:SPY');
    expect(guessTvSymbol('(AAPL+VOD.L)/2')).toBe('(NASDAQ:AAPL+LSE:VOD)/2');
    expect(guessTvSymbol('BF-B')).toBe('BF-B');
    expect(withoutExchange('NASDAQ:AAPL/AMEX:SPY')).toBe('AAPL/SPY');
    expect(withoutExchange('NASDAQ:AAPL')).toBe('AAPL');
    expect(sameTicker('NASDAQ:AAPL/AMEX:SPY', 'BATS:AAPL/BATS:SPY')).toBe(true);
    expect(sameTicker('1/NASDAQ:AAPL', '1/NASDAQ:AAPL')).toBe(true);
    for (const other of ['AMEX:SPY/NASDAQ:AAPL', 'NASDAQ:AAPL*AMEX:SPY', 'NASDAQ:AAPL', 'AMEX:SPY']) expect(sameTicker('NASDAQ:AAPL/AMEX:SPY', other), other).toBe(false);
  });
});

it('links to the page on eToro', () => expect(etoroUrl('NOVO-B.CO')).toBe('https://www.etoro.com/markets/NOVO-B.CO'));

it('places the tooltip of a closed position beside its ray', () => {
  const [tip, chart] = [{ width: 200, height: 100 }, { width: 600, height: 400 }];
  const at = (x: number, y: number, ray: number | null, height = 400) => placeTip({ x, y }, tip, { ...chart, height }, ray);
  expect(at(100, 50, null)).toEqual({ left: 114, top: 64 });
  expect(at(100, 300, null)).toEqual({ left: 114, top: 186 });
  // The ray is below the marker: above the mouse, or under the ray if there is no room
  expect(at(100, 150, 200)).toEqual({ left: 114, top: 36 });
  expect(at(100, 70, 120)).toEqual({ left: 114, top: 132 });
  // The ray is above the marker
  expect(at(100, 250, 200)).toEqual({ left: 114, top: 264 });
  expect(at(100, 350, 300)).toEqual({ left: 114, top: 188 });
  // No room on either side of it: to the left, where there is no ray
  expect(at(300, 70, 100, 180)).toEqual({ left: 86, top: 80 });
  expect(at(550, 50, null).left).toBe(336);
  // Without a ray it stays inside the chart: below the mouse where there is no room above, and the other way (a tip beyond
  // the window brought a scrollbar that shook the chart)
  expect(at(100, 250, null, 300)).toEqual({ left: 114, top: 136 });
  expect(at(100, 120, null, 200)).toEqual({ left: 114, top: 6 });
  expect(at(100, 60, null, 120)).toEqual({ left: 114, top: 20 });
});

it('links US shares and funds to Estimize and Zacks', () => {
  expect(researchLinks('AAPL', 'NASDAQ:AAPL').map((l) => l.url)).toEqual([
    'https://www.estimize.com/aapl?metric_name=revenue&chart=historical',
    'https://www.zacks.com/stock/quote/AAPL?q=AAPL&icid=quote-stock_overview-search_popular-zcom-main_menu_wrapper-AAPL',
  ]);
  for (const s of ['BRK.B', 'STRC', 'SPY']) expect(researchLinks(s, guessTvSymbol(s)), s).toHaveLength(2);
  for (const s of ['BTC', 'EURUSD', 'AUDNZD', 'GOLD', 'VOD.L', '00700.HK', 'SAP.DE']) expect(researchLinks(s, guessTvSymbol(s)), s).toEqual([]);
});

describe('breakeven', () => {
  const now = Date.parse('2026-12-12T12:00:00Z');
  const pos = (extra: Partial<Position>): Position =>
    ({ positionId: 'p', symbol: 'X', side: 'buy', openRate: 100, amount: 1000, units: 10, opened: '2026-12-10T12:00:00Z', ...extra });
  const closedOne = (profit: number, fees: number | null): ClosedPosition => ({
    positionId: 'c', symbol: 'X', side: 'buy', leverage: 1, units: 1, amount: 100, openRate: 1, closeRate: 1,
    opened: '2026-11-01T00:00:00Z', closed: '2026-12-11T12:00:00Z', profit, fees,
  });

  it('brings back the fees of the open positions, and rises with overnight fees', () => {
    const { open } = breakeven([pos({ fees: 5, dailyFee: 1 })], [], now);
    // 100.5 now, 0.1 a day higher, starting two days ago
    expect(open!.perDay).toBeCloseTo(0.1);
    expect(open!.start).toBe(Date.parse('2026-12-10T12:00:00Z') / 1000);
    expect(open!.price + open!.perDay * 2).toBeCloseTo(100.5);
  });

  it('falls for shorts, averages several positions and counts closed ones', () => {
    const short = breakeven([pos({ side: 'sellShort', fees: 5, dailyFee: 1 })], [], now).open!;
    expect(short.perDay).toBeCloseTo(-0.1);
    expect(short.price + short.perDay * 2).toBeCloseTo(99.5);
    const two = [pos({ units: 10, openRate: 100 }), pos({ positionId: 'q', units: 30, openRate: 120, opened: '2026-12-11T12:00:00Z' })];
    const { open, all } = breakeven(two, [closedOne(80, 20)], now);
    expect(open!.price).toBeCloseTo(115);
    // 60 dollars made, over 40 units: 1.5 lower; starts with the newest change
    expect(all!.price).toBeCloseTo(113.5);
    expect(all!.start).toBe(Date.parse('2026-12-11T12:00:00Z') / 1000);
  });

  it('has no price when long and short cancel out', () => {
    expect(breakeven([pos({}), pos({ positionId: 'q', side: 'sellShort' })], [], now)).toEqual({ open: null, all: null });
    expect(breakeven([], [], now)).toEqual({ open: null, all: null });
  });
});

describe('realized P/L periods and rough breakeven', () => {
  // A Saturday, at noon local time
  const now = new Date(2026, 11, 12, 12, 0).getTime();
  it('begins each period where expected', () => {
    expect(periodStart('all', now)).toBeNull();
    expect(periodStart('7d', now)).toBe(now - 7 * 86_400_000);
    expect(periodStart('week', now)).toBe(new Date(2026, 11, 7).getTime());
    expect(periodStart('month', now)).toBe(new Date(2026, 11, 1).getTime());
    expect(periodStart('year', now)).toBe(new Date(2026, 0, 1).getTime());
    expect(periodStart('3m', now)).toBe(new Date(2026, 8, 12, 12, 0).getTime());
    expect(periodStart('1y', now)).toBe(new Date(2025, 11, 12, 12, 0).getTime());
  });

  it('keeps the closed positions of the period', () => {
    const at = (closed: string) => ({ positionId: closed, symbol: 'X', side: 'buy', leverage: 1, units: 1, amount: 1, openRate: 1, closeRate: 1, opened: closed, closed, profit: 1, fees: 0 }) as ClosedPosition;
    const list = [at(new Date(2026, 11, 10).toISOString()), at(new Date(2026, 10, 20).toISOString()), at(new Date(2025, 5, 1).toISOString())];
    expect(closedIn(list, 'month', now).map((p) => p.positionId)).toEqual([list[0].positionId]);
    expect(closedIn(list, 'year', now)).toHaveLength(2);
    expect(closedIn(list, 'all', now)).toHaveLength(3);
  });

  it('calls the slope rough while a fee is averaged since opening', () => {
    const p = { positionId: 'p', symbol: 'X', side: 'buy', openRate: 100, amount: 1000, units: 10, fees: 2, dailyFee: 1 } as Position;
    expect(breakeven([{ ...p, dailyFeeFrom: 'opened' }], [], now).open!.rough).toBe(true);
    expect(breakeven([{ ...p, dailyFeeFrom: 'week' }], [], now).open!.rough).toBe(false);
  });
});

describe('points left out of the automatic scale', () => {
  const day = 86400;
  const bars = [[5, 1], [6, 2], [7, -50], [40, 3], [8, 4]].map(([high, low], i) => ({ time: i * day, high, low }));

  it('takes only the highest or lowest point that still counts', () => {
    const lowest = outlierOf(bars[2], bars, day, [])!;
    expect(lowest).toEqual({ from: 2 * day, to: 3 * day, side: 'low', price: -50 });
    expect(outlierOf(bars[4], bars, day, [])).toBeNull();
    expect(rangeWithout(bars, day, [lowest])).toEqual({ low: 1, high: 40 });
    expect(outlierOf(bars[2], bars, day, [lowest])).toBeNull();
    const highest = outlierOf(bars[3], bars, day, [lowest])!;
    expect(rangeWithout(bars, day, [lowest, highest])).toEqual({ low: 1, high: 8 });
  });

  it('finds the point in other intervals', () => {
    const lowest = outlierOf(bars[2], bars, day, [])!;
    expect(isOutlier({ time: 0, high: 40, low: -50 }, 7 * day, [lowest])).toBe(true);
    expect(isOutlier({ time: 2 * day, high: 7, low: 3 }, 3600, [lowest])).toBe(false);
    expect(isOutlier({ time: 2 * day + 3600, high: 7, low: -50 }, 3600, [lowest])).toBe(true);
    expect(isOutlier({ time: 9 * day, high: 7, low: -60 }, day, [lowest])).toBe(false);
  });
});

describe('moving a level with the arrow keys', () => {
  it('goes to the next round price that is at least a pixel away', () => {
    expect(nudged(3631.07, true, 1.3, 0.01)).toBe(3632);
    expect(nudged(3632, true, 1.3, 0.01)).toBe(3634);
    expect(nudged(3631.07, false, 1.3, 0.01)).toBe(3630);
    expect(nudged(3630, false, 1.3, 0.01)).toBe(3628);
    expect(nudged(0.6329, false, 0.00004, 0.0001)).toBe(0.6328);
    expect(nudged(84000, true, 73, 1)).toBe(84100);
  });
  it('takes the smallest step or ten times as far', () => {
    expect(nudged(33.5, true, 0.02, 0.01, { fine: true })).toBe(33.51);
    expect(nudged(33.5, false, 0.02, 0.01, { fine: true })).toBe(33.49);
    expect(nudged(33.5, true, 0.02, 0.01, { fast: true })).toBe(33.6);
  });
  it('there and back again, also below zero, but never takes a price to zero', () => {
    for (const price of [0.0021, 1.1, 10.55, 94.74, 3600, -0.25]) expect(nudged(nudged(price, true, 0, 0.0001), false, 0, 0.0001)).toBe(price);
    expect(nudged(0.01, false, 0.02, 0.01)).toBe(0.01);
  });
});
