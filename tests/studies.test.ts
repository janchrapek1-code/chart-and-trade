import { describe, expect, it } from 'vitest';
import { defaultStyle } from '../shared/drawings';
import { DEFAULT_INDICATORS, lowerShown, moveLower, openLower, readIndicators, type IndicatorSettings } from '../shared/indicatorList';
import { findLevels, marketBottom } from '../shared/levels';
import { withDrawings, type Scaled } from '../shared/scale';
import { betweenAverages, disparity, gaussianChannel, keltner, onHigher, realizedVolatility, squeezeMomentum, superGuppy, unusuallyHigh } from '../shared/studies';
import type { Candle } from '../shared/types';

const DAY = 86400;
const MONDAY = Date.UTC(2026, 0, 5) / 1000;
const bar = (time: number, close: number, high = close + 1, low = close - 1): Candle => ({ time, open: close, high, low, close });
const days = (closes: number[], step = DAY) => closes.map((c, i) => bar(MONDAY + i * step, c));

describe('Gaussian channel', () => {
  const settings = { source: 'close', poles: 4, period: 55, multiplier: 2, reducedLag: true, fast: true } as const;
  it('is the price ± the true range times the multiplier where nothing moves', () => {
    const { upper, lower } = gaussianChannel(days(Array(200).fill(100)), settings);
    expect(upper[10]).toBeNull();
    expect(upper.at(-1)).toBeCloseTo(104);
    expect(lower.at(-1)).toBeCloseTo(96);
  });
  it('knows nothing of later bars', () => {
    const closes = Array.from({ length: 200 }, (_, i) => 100 + 10 * Math.sin(i / 7));
    const early = gaussianChannel(days(closes.slice(0, 120)), settings).upper;
    expect(gaussianChannel(days(closes), settings).upper.slice(0, 120)).toEqual(early);
  });
});

describe('higher timeframe', () => {
  it('on a day takes the weeks that had ended and that day, not how the week ended', () => {
    const weeks = [10, 20, 99].map((close, i) => bar(MONDAY + i * 7 * DAY, close));
    const { average } = onHigher([bar(MONDAY + 7 * DAY, 14), bar(MONDAY + 15 * DAY, 30)], weeks, 'week', 2);
    expect(average).toEqual([12, 25]);
  });
  it('counts a week that is dated on the Sunday before it', () => {
    const weeks = [10, 20].map((close, i) => bar(MONDAY + i * 7 * DAY - 2 * 3600, close));
    expect(onHigher([bar(MONDAY + 8 * DAY, 30)], weeks, 'week', 2).average).toEqual([20]);
  });
  it('on an hour begins the next day at 17:00 in New York, in winter and in summer', () => {
    for (const [monday, five] of [[MONDAY, 22], [Date.UTC(2026, 5, 1) / 1000, 21]]) {
      const list = [10, 20, 30].map((close, i) => bar(monday + i * DAY, close));
      // The last hour of Tuesday, then the first of Wednesday
      const hours = [bar(monday + DAY + (five - 1) * 3600, 16), bar(monday + DAY + five * 3600, 26)];
      expect(onHigher(hours, list, 'day', 2).average).toEqual([13, 23]);
    }
  });
  it('is empty until there are enough of them', () => {
    expect(onHigher(days([1, 2]), [], 'month', 20).average).toEqual([null, null]);
  });
});

describe('disparity and EMA', () => {
  it('divides the price by its average', () => expect(disparity([1, 1, 4], 3)).toEqual([null, null, 2]));
  it('fills between the averages only where both are', () => {
    expect(betweenAverages(Array(19).fill(5))).toEqual([]);
    expect(betweenAverages(Array(25).fill(5)).at(-1)).toEqual({ index: 24, ema: 5, sma: 5 });
  });
});

describe('realized volatility', () => {
  // 1 % up and down on each of five days a week is 16 a year
  const closes: number[] = [];
  const times: number[] = [];
  for (let i = 0; i < 200; i++) {
    if (i % 7 > 4) continue;
    times.push(MONDAY + i * DAY);
    closes.push(closes.length % 2 ? 101 : 100);
  }
  it('is about 16 for 1 % a day', () => {
    const last = realizedVolatility(times.map((t, i) => bar(t, closes[i])), DAY).at(-1)!;
    expect(last).toBeGreaterThan(15);
    expect(last).toBeLessThan(17);
  });
  it('has nothing for the first four weeks', () => {
    expect(realizedVolatility(times.map((t, i) => bar(t, closes[i])), DAY).slice(0, 18).every((v) => v === null)).toBe(true);
  });
  it('marks what is more than two deviations above the average', () => {
    const values = Array.from({ length: 100 }, (_, i) => (i === 50 || i === 51 ? 50 : 10 + (i % 2)));
    expect(unusuallyHigh(values).stretches).toEqual([{ from: 50, to: 51 }]);
  });
  it('marks the raised ones without those that are unusually high', () => {
    const values = Array.from({ length: 100 }, (_, i) => (i === 50 ? 60 : i === 70 ? 17 : 10 + (i % 2)));
    expect(unusuallyHigh(values, 0.3, 2).stretches).toEqual([{ from: 70, to: 70 }]);
  });
});

describe('support and resistance', () => {
  // Three tops at 120 and then below it
  const closes = Array.from({ length: 100 }, (_, i) => {
    const away = Math.min(...[20, 45, 70].map((top) => Math.abs(i - top)));
    return 119 - Math.min(away, 14);
  });
  it('finds a horizontal resistance and projects it', () => {
    const found = findLevels(days(closes), false).filter((l) => l.kind === 'resistance' && l.shape === 'horizontal');
    expect(found).toMatchObject([
      { from: { index: 20, price: 120 }, to: { index: 70, price: 120 }, touches: 3, ahead: false },
      { from: { index: 70, price: 120 }, to: { index: 99, price: 120 }, touches: 3, ahead: true },
    ]);
  });
  it('draws no horizontal level once a close went beyond it', () => {
    const broken = [...closes.slice(0, 90), 121, 122, 123, 124, 125, 126, 127, 128, 129, 130];
    expect(findLevels(days(broken), false).filter((l) => l.kind === 'resistance' && l.shape === 'horizontal')).toEqual([]);
  });
  // Tops at 10, 30, 50 and 70, falling ever faster, with the bars between them below the lines from top to top
  const tops = [[10, 200], [30, 170], [50, 120], [70, 60]];
  const falling = Array.from({ length: 81 }, (_, i) => {
    if (i < 10) return 150 + 4 * i;
    const n = tops.findLastIndex(([at]) => at <= i);
    const [[a, from], [b, to]] = [tops[n], tops[n + 1] ?? [90, 0]];
    return from + ((to - from) * (i - a)) / (b - a) - Math.min(16, 5 * Math.min(i - a, b - i));
  });
  const rays = (closes: number[], kind: 'support' | 'resistance') => findLevels(days(closes), false).filter((l) => l.kind === kind && l.shape === 'diagonal');
  it('chains rays from the highest high, draws the last and keeps those before as its fan', () => {
    const [solid, ahead] = rays(falling, 'resistance');
    expect([solid.from.index, solid.to.index, ahead.ahead, ahead.to.index]).toEqual([50, 70, true, 80]);
    expect(solid.fan!.map((f) => [f.from.index, f.to.index])).toEqual([[10, 30], [30, 50]]);
  });
  it('does the same upside down for support', () => {
    const [solid] = rays(falling.map((c) => 400 - c), 'support');
    expect([solid.from.index, solid.to.index]).toEqual([50, 70]);
    expect(solid.fan!.map((f) => f.from.index)).toEqual([10, 30]);
  });
  it('goes back to the ray before once a close broke the last', () => {
    // Bar 78 is too new to be a swing: there the last ray is at 36 and the one before it at 50
    const [solid] = rays(falling.map((c, i) => (i === 78 ? 45 : c)), 'resistance');
    expect([solid.from.index, solid.to.index]).toEqual([30, 50]);
  });
  // Straight runs between these closes, at these bars
  const zigzag = (points: number[][]) => points.slice(1).flatMap(([b, to], n) => {
    const [a, from] = points[n];
    return Array.from({ length: b - a }, (_, i) => from + ((to - from) * (i + 1)) / (b - a));
  });
  const downtrend = [150, ...zigzag([[0, 150], [10, 200], [25, 120], [40, 160], [60, 80], [75, 110], [100, 50], [115, 70], [130, 40], [141, 55]])];
  it('makes a channel: in a fall the support is a chain from the first major low after the high', () => {
    const [solid] = rays(downtrend, 'support');
    expect([solid.from.index, solid.to.index]).toEqual([100, 130]);
    expect(solid.fan!.map((f) => [f.from.index, f.to.index])).toEqual([[25, 60], [60, 100]]);
  });
  it('mirrors the channel in a rise: the resistance then starts after the low', () => {
    const [solid] = rays(downtrend.map((c) => 250 - c), 'resistance');
    expect([solid.from.index, solid.to.index]).toEqual([100, 130]);
  });
  it('finds nothing in too few bars', () => expect(findLevels(days([1, 2, 3]), true)).toEqual([]));
  describe('the fan of the running market', () => {
    // A bull market from bar 30, with higher lows at bars 90, 150 and 210
    const rising = [100, ...zigzag([[0, 100], [30, 80], [60, 96], [90, 86], [120, 100], [150, 90], [180, 106], [210, 96], [240, 110]])];
    const fan = (closes: number[]) => {
      const [solid] = rays(closes, 'support');
      return solid.fan!.map((f) => [f.from.index, f.to.index]);
    };
    it('joins major lows since the market began, the lines that hold', () => {
      const found = fan(rising);
      expect(found.length).toBeGreaterThan(0);
      expect(found.length).toBeLessThanOrEqual(4);
      expect(found.every(([a, b]) => a >= 30 && [30, 90, 150, 210].includes(a) && [90, 150, 210].includes(b))).toBe(true);
      expect(found).toContainEqual([30, 150]);
    });
    it('keeps the market bottom after a fall into a bear market', () => {
      const fallen = [...rising, ...zigzag([[0, rising[rising.length - 1]], [40, 70]])];
      expect(marketBottom(days(rising), rising.length - 1)).toBe(marketBottom(days(fallen), fallen.length - 1));
    });
    it('keeps a line through a short dip and drops it after a long one', () => {
      // Bars from 231 on are pushed under the line through the last two lows
      const under = (bars: number, to: number) => rising.map((c, i) => (i > 230 && i <= 230 + bars ? to : c));
      expect(fan(under(2, 96))).toContainEqual([150, 210]);
      expect(fan(under(6, 96))).not.toContainEqual([150, 210]);
    });
  });

});

describe('automatic scale', () => {
  const candles = days(Array(100).fill(100));
  const view = { candles, times: candles.map((c) => c.time), step: DAY, pace: DAY, from: 20, to: 110, log: false };
  const shape = (type: 'hline' | 'trend' | 'ray' | 'hray' | 'target', ...points: [number, number][]): Scaled => ({ type, points: points.map(([i, price]) => ({ time: MONDAY + i * DAY, price })), style: defaultStyle(type) });
  it('takes in a line near the prices, not one far away', () => {
    expect(withDrawings({ low: 90, high: 110 }, [shape('hline', [0, 125]), shape('hline', [0, 1000])], view)).toEqual({ low: 90, high: 125 });
  });
  it('takes only the part of a line that is in view', () => {
    expect(withDrawings({ low: 90, high: 110 }, [shape('trend', [0, 80], [10, 80])], view)).toEqual({ low: 90, high: 110 });
    expect(withDrawings({ low: 90, high: 110 }, [shape('trend', [10, 110], [30, 130])], view)).toEqual({ low: 90, high: 130 });
  });
  it('follows a ray that begins in view to the newest bar', () => {
    expect(withDrawings({ low: 90, high: 110 }, [shape('ray', [29, 50], [39, 60])], view)).toEqual({ low: 90, high: 120 });
  });
  it('takes no ray that begins out of view', () => {
    expect(withDrawings({ low: 90, high: 110 }, [shape('ray', [0, 21], [10, 31]), shape('hray', [19, 120]), shape('target', [5, 125])], view)).toEqual({ low: 90, high: 110 });
    expect(withDrawings({ low: 90, high: 110 }, [shape('hray', [20, 120])], view)).toEqual({ low: 90, high: 120 });
  });
  it('takes the line of an order from after the newest bar as beginning there', () => {
    expect(withDrawings({ low: 90, high: 110 }, [{ ...shape('hray', [150, 120]), level: true }], view)).toEqual({ low: 90, high: 120 });
  });
  it('leaves the bars half of the height, whatever is above and below', () => {
    const both = [shape('hline', [0, 118]), shape('hline', [0, 72]), shape('hline', [0, 79])];
    expect(withDrawings({ low: 90, high: 110 }, both, view)).toEqual({ low: 79, high: 118 });
    expect(withDrawings({ low: 90, high: 110 }, [shape('hline', [0, 72])], view)).toEqual({ low: 72, high: 110 });
    // With margins of 30 % there is only room for 0.4 of the prices' range
    expect(withDrawings({ low: 90, high: 110 }, both, { ...view, usable: 0.7 })).toEqual({ low: 90, high: 118 });
  });
});

describe('indicators below the chart', () => {
  const settings = (change: Partial<IndicatorSettings> = {}) => ({ ...DEFAULT_INDICATORS, ...change });
  it('opens a fourth at the bottom, in place of the bottom one', () => {
    expect(lowerShown(openLower(settings(), 'volume', [])!, [])).toEqual(['rsi', 'macd', 'volume']);
  });
  it('replaces the lowest that is not pinned', () => {
    expect(lowerShown(openLower(settings(), 'volume', ['streak'])!, ['streak'])).toEqual(['rsi', 'streak', 'volume']);
    expect(openLower(settings(), 'volume', ['rsi', 'macd', 'streak'])).toBeNull();
  });
  it('always shows a pinned one', () => expect(lowerShown(settings(), ['volatility'])).toEqual(['rsi', 'macd', 'volatility']));
  it('moves one past its neighbour on the screen', () => {
    const s = settings({ macd: false });
    expect(lowerShown(moveLower(s, ['rsi', 'streak'], 'streak', -1), [])).toEqual(['streak', 'rsi']);
  });
  it('keeps the settings of before, with the new ones hidden', () => {
    const read = readIndicators({ sma: false, smaPeriods: [50, 200], bb: true, rsi: true, macd: false, streak: true });
    expect(read).toMatchObject({ sma: false, smaPeriods: [50, 200], macd: false, ema: false, volume: false, gaussian: false, bbHigh: false, smaHigh: false, disparity: false, volatility: false });
  });
});

describe('Keltner channel, Squeeze Momentum and SuperGuppy', () => {
  const bars = (closes: number[], wick = 1) => closes.map((close, i) => ({ time: i * 86_400, open: close, high: close + wick, low: close - wick, close }));
  it('puts the bands 2 average true ranges from the middle', () => {
    const { upper, middle, lower } = keltner(bars(Array(30).fill(100)));
    expect([middle[18], upper[29], middle[29], lower[29]]).toEqual([null, 104, 100, 96]);
  });
  it('is in a squeeze while the closes stay together and past it when they run', () => {
    expect(squeezeMomentum(bars(Array(60).fill(100))).squeeze.at(-1)).toBe('on');
    const { momentum, squeeze } = squeezeMomentum(bars(Array.from({ length: 60 }, (_, i) => 100 + 3 * i)));
    expect(squeeze.at(-1)).toBe('off');
    expect([momentum[37], momentum.at(-1)! > 0]).toEqual([null, true]);
  });
  it('colours a trend that all averages follow', () => {
    const up = superGuppy(Array.from({ length: 120 }, (_, i) => 100 + i));
    expect([up.fast.length, up.slow.length, up.fastTrend.at(-1), up.slowTrend.at(-1), up.slowTrend[60]]).toEqual([11, 16, 'up', 'up', 'none']);
    const down = superGuppy(Array.from({ length: 120 }, (_, i) => 300 - i));
    expect([down.fastTrend.at(-1), down.slowTrend.at(-1)]).toEqual(['down', 'down']);
  });
});
