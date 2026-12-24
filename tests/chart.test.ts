import { describe, expect, it } from 'vitest';
import { barAt, closesBeside, dateLabel, heikinAshi, isFirstFriday, isWeekend, peaks, withoutDividends } from '../shared/bars';
import { readableOnLight } from '../components/theme';
import { CHART_ELEMENTS, changeElement, colorIn, elementStyle, readStyles, stylesIn } from '../shared/chartStyles';
import { CLICKS, symmetrical } from '../shared/drawings';
import { defaultStopLoss } from '../shared/order';
import { marginForStop } from '../shared/positions';
import { COLLAR, collarEnded, spxLines } from '../shared/spx';
import type { Candle } from '../shared/types';

const at = (s: string) => Date.parse(`${s}T00:00Z`) / 1000;
const DAY = 86_400;
const bar = (time: number, close: number, extra: Partial<Candle> = {}): Candle => ({ time, open: close, high: close, low: close, close, ...extra });

describe('bars', () => {
  it('Heikin-Ashi', () => {
    expect(heikinAshi([{ time: 1, open: 10, high: 14, low: 8, close: 12 }, { time: 2, open: 12, high: 13, low: 11, close: 12 }])).toEqual([
      { time: 1, open: 11, high: 14, low: 8, close: 11 }, { time: 2, open: 11, high: 13, low: 11, close: 12 },
    ]);
  });
  it('takes dividends out of older prices', () => {
    const days = [0, 1, 2, 3].map((n) => bar(n * DAY, 100));
    const list = [{ time: DAY, factor: 0.5 }, { time: 3 * DAY, factor: 0.9 }];
    expect(withoutDividends(days, list, DAY).map((c) => c.close)).toEqual([45, 90, 90, 100]);
    expect(withoutDividends(days, [], DAY)).toBe(days);
  });
  it('knows the highest price so far, also from before the chart', () => {
    const bars = [bar(100 * DAY, 5), bar(101 * DAY, 8), bar(102 * DAY, 6)];
    expect(peaks(bars)).toEqual([5, 8, 8]);
    expect(peaks(bars, [bar(50 * DAY, 7)])).toEqual([7, 8, 8]);
  });
  it('names days, weekends and the first Friday of a month', () => {
    expect(isFirstFriday(at('2026-12-04'), 'OneDay')).toBe(true);
    for (const d of ['2026-12-11', '2026-12-03']) expect(isFirstFriday(at(d), 'OneDay')).toBe(false);
    expect(isFirstFriday(at('2026-12-04'), 'OneWeek')).toBe(false);
    expect(['2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14'].map((d) => isWeekend(at(d)))).toEqual([false, true, true, false]);
    expect(dateLabel(at('2026-12-04'), 'OneDay')).toMatch(/^Fri,? 4 Dec 2026$/);
    expect(dateLabel(at('2026-12-01'), 'OneMonth')).toBe('December 2026');
    expect(dateLabel(at('2026-10-01'), 'ThreeMonths')).toBe('Oct – Dec 2026');
    expect(dateLabel(at('2026-01-01'), 'ThreeMonths')).toBe('Jan – Mar 2026');
    expect(dateLabel(at('2026-01-01'), 'TwelveMonths')).toBe('2026');
    // A week that begins late on Sunday
    expect(dateLabel(at('2026-12-07') - 7200, 'OneWeek')).toBe('7 Dec – 11 Dec 2026');
    expect(dateLabel(at('2026-12-07'), 'TwoWeeks')).toBe('7 Dec – 18 Dec 2026');
    expect(dateLabel(at('2026-12-28'), 'OneWeek')).toBe('28 Dec 2026 – 1 Jan 2027');
  });
  it('puts another market beside these bars', () => {
    const bars = [4, 5, 6, 7, 20].map((n) => bar(n * DAY, 1));
    expect(closesBeside(bars, [bar(5 * DAY, 10), bar(7 * DAY, 11)], DAY)).toEqual([null, 10, 10, 11, null]);
    expect([0, 5.5, 99].map((n) => barAt(bars, n * DAY))).toEqual([0, 1, 4]);
  });
});

describe('triangle', () => {
  it('needs two clicks and stays symmetrical around its tip', () => {
    expect(CLICKS.triangle).toBe(2);
    const p = [{ x: 0, price: 10 }, { x: 5, price: 20 }, { x: 10, price: 10 }];
    const sides = (moved: number, changed: typeof p) => symmetrical(changed, moved).map((q) => [q.x, q.price]);
    expect(sides(0, [{ x: 1, price: 8 }, p[1], p[2]])).toEqual([[1, 8], [5, 20], [9, 8]]);
    expect(sides(2, [p[0], p[1], { x: 12, price: 12 }])).toEqual([[-2, 12], [5, 20], [12, 12]]);
    expect(sides(1, [p[0], { x: 7, price: 30 }, p[2]])).toEqual([[2, 10], [7, 30], [12, 10]]);
  });
});

describe('chart styles', () => {
  it('have their own settings for long and short', () => {
    const keys = CHART_ELEMENTS.map((e) => e.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys.filter((x) => x.startsWith('buy.'))) expect(keys).toContain(k.replace('buy.', 'sellShort.'));
    const changed = changeElement({}, 'buy.position.stopLoss', { color: '#112233' });
    expect(elementStyle(changed, 'buy.position.stopLoss').color).toBe('#112233');
    expect(elementStyle(changed, 'sellShort.position.stopLoss').color).toBe('#673ab7');
  });
  it('can have other colours in light mode', () => {
    const color = (s: Parameters<typeof stylesIn>[0], theme: 'dark' | 'light', key = 'gamma') => elementStyle(stylesIn(s, theme), key).color;
    const before = color({}, 'dark');
    const light = changeElement({}, 'gamma', colorIn({}, 'gamma', 'light', '#111111'));
    expect([color(light, 'dark'), color(light, 'light')]).toEqual([before, '#111111']);
    const both = changeElement(light, 'gamma', colorIn(light, 'gamma', 'dark', '#eeeeee'));
    expect([color(both, 'dark'), color(both, 'light')]).toEqual(['#eeeeee', '#111111']);
    expect(readStyles(JSON.parse(JSON.stringify(both)))).toEqual(both);
    expect(changeElement(both, 'gamma', { color: '#222222', light: undefined })).toEqual({ gamma: { color: '#222222' } });
    // Only dark mode changes; light mode keeps what it had, also a colour of the theme
    const grid = changeElement({}, 'grid', colorIn({}, 'grid', 'dark', '#123456'));
    expect([color(grid, 'dark', 'grid'), color(grid, 'light', 'grid')]).toEqual(['#123456', elementStyle({}, 'grid').color]);
    expect(readStyles(grid)).toEqual(grid);
  });
  it('give weekend bars settings of their own, in the other bars’ colours until changed', () => {
    const color = (s: Parameters<typeof stylesIn>[0], key: string, theme: 'dark' | 'light' = 'dark') => elementStyle(stylesIn(s, theme), key).color;
    expect(elementStyle({}, 'weekend.green')).toMatchObject({ opacity: 50, color: elementStyle({}, 'bar.green').color });
    const bars = changeElement({}, 'bar.green', { color: '#111111', light: '#222222' });
    expect([color(bars, 'weekend.green'), color(bars, 'weekend.green', 'light')]).toEqual(['#111111', '#222222']);
    // Its own colour stays, even the default one
    const own = changeElement(bars, 'weekend.green', { color: elementStyle({}, 'bar.green').color });
    expect(color(own, 'weekend.green')).toBe(elementStyle({}, 'bar.green').color);
    expect(color(own, 'bar.green')).toBe('#111111');
    // Changing dark mode leaves light mode as it was
    const dark = changeElement(bars, 'weekend.green', colorIn(bars, 'weekend.green', 'dark', '#333333'));
    expect([color(dark, 'weekend.green'), color(dark, 'weekend.green', 'light')]).toEqual(['#333333', '#222222']);
    expect(readStyles({ 'weekend.red': { opacity: 80 } })).toEqual({ 'weekend.red': { opacity: 80 } });
  });
  it('keep only what differs, and ignore what is wrong', () => {
    const before = elementStyle({}, 'gamma');
    const changed = changeElement({}, 'gamma', { opacity: 50 });
    expect(changed).toEqual({ gamma: { opacity: 50 } });
    expect(changeElement(changed, 'gamma', { opacity: before.opacity })).toEqual({});
    expect(changeElement(changed, 'gamma', null)).toEqual({});
    expect(readStyles({ gamma: { color: 'red', opacity: 500, width: 3 }, nothing: { width: 1 }, collar: 5 })).toEqual({ gamma: { width: 3 } });
    expect(readStyles(null)).toEqual({});
  });
});

describe('S&P 500 levels', () => {
  it('are drawn until the collar ends', () => {
    const now = Date.parse('2026-12-14');
    expect(spxLines(COLLAR, now).map((l) => l.price)).toEqual([8105, 7290, 6150]);
    expect(spxLines({ ...COLLAR, gamma: 7500, gammaAt: 5 }, Date.parse('2027-01-02'))).toEqual([{ key: 'gamma', name: 'gamma', price: 7500, time: 5 }]);
    expect([now, Date.parse('2027-01-02')].map((n) => collarEnded(COLLAR, n))).toEqual([false, true]);
  });
});

describe('stop loss of a new order', () => {
  it('loses half of the amount, or what the broker allows', () => {
    expect(defaultStopLoss('buy', 100, 5, 2)).toBe(90);
    expect(defaultStopLoss('sellShort', 100, 1, 2)).toBe(150);
    expect(defaultStopLoss('buy', 100, 10, 2, 0.8)).toBe(92);
    expect(defaultStopLoss('buy', 100, 1, 2)).toBeUndefined();
    expect(defaultStopLoss('buy', NaN, 5, 2)).toBeUndefined();
  });
  it('never needs added margin, also after rounding', () => {
    for (const side of ['buy', 'sellShort'] as const) for (const leverage of [2, 5, 10, 20]) for (const rate of [0.3337, 7.77, 101.3, 94321.7]) {
      const stop = defaultStopLoss(side, rate, leverage, 2)!;
      expect(marginForStop({ side, leverage, openRate: rate, units: (100 * leverage) / rate, amount: 100 }, stop), `${side} ${leverage} ${rate}`).toBeLessThanOrEqual(0.005);
    }
  });
});

describe('blue and orange as text in light mode', () => {
  const lum = (color: string) => [1, 3, 5].reduce((sum, at, n) => {
    const x = parseInt(color.slice(at, at + 2), 16) / 255;
    return sum + [0.2126, 0.7152, 0.0722][n] * (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  }, 0);
  it('can be read on every row and keep their colour', () => {
    for (const color of ['#ff9f2e', '#3b82f6', '#ffffff', '#ffff00', '#22d3ee', '#ff00ff']) {
      const text = readableOnLight(color);
      for (const row of ['#f4f6fa', '#e2e8f3', '#cfe0fb']) expect((lum(row) + 0.05) / (lum(text) + 0.05)).toBeGreaterThanOrEqual(4.5);
    }
    const [r, g, b] = [1, 3, 5].map((at) => parseInt(readableOnLight('#ff9f2e').slice(at, at + 2), 16));
    expect([r > 1.5 * g, g > 2 * b]).toEqual([true, true]);
  });
  it('leave what is already dark as it is', () => {
    expect(readableOnLight('#102030')).toBe('#102030');
  });
});
