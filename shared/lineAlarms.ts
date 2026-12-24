import { averagePace, timeToIndex, type Pace, decimalsOf } from './geometry';
import { deviation, ema, sma, type Series } from './indicators';
import { higherOf } from './indicatorList';
import { gaussianChannel, keltner, onHigher, type GaussianSettings } from './studies';
import { INTERVALS, type Candle, type DrawingType, type Interval, type Point } from './types';

// Alarms on a sloped line: a trend line or ray (also horizontal ones), or a line of an indicator over the bars (the user's wish, 2026-12-19).
// The alarm's price is the line's value now; the service works it out again at every look, from the same bars as the chart.

/** Drawings that an alarm can follow */
export const ALARM_DRAWINGS: readonly DrawingType[] = ['trend', 'ray', 'hline', 'hray'];
/** Indicators over the bars whose lines an alarm can follow */
export const ALARM_INDICATORS = ['sma', 'ema', 'bb', 'bbHigh', 'smaHigh', 'gaussian', 'keltner'] as const;
export type AlarmIndicator = (typeof ALARM_INDICATORS)[number];

/** n = the period of an SMA, or the band of Bollinger bands (2, -2, 1, -1); edge = of the Gaussian or Keltner channel (middle: only Keltner's) */
export interface IndicatorLine { key: AlarmIndicator; n?: number; edge?: 'upper' | 'middle' | 'lower'; gaussian?: GaussianSettings }
/** The bars it is measured on, as the chart then was, and whether the price scale was logarithmic. drawing = its id. */
export interface AlarmLine { interval: Interval; log: boolean; drawing?: string; indicator?: IndicatorLine }

/** The key of an indicator's line, as the chart selects it: ind:sma:50 */
export const INDICATOR_PREFIX = 'ind:';
export const indicatorKey = (l: Pick<IndicatorLine, 'key' | 'n' | 'edge'>) => `${INDICATOR_PREFIX}${l.key}:${l.n ?? l.edge}`;
export function readIndicatorKey(key: string): IndicatorLine | null {
  if (!key.startsWith(INDICATOR_PREFIX)) return null;
  const [name, part] = key.slice(INDICATOR_PREFIX.length).split(':');
  if (!(ALARM_INDICATORS as readonly string[]).includes(name)) return null;
  if (name === 'gaussian') return part === 'upper' || part === 'lower' ? { key: name, edge: part } : null;
  if (name === 'keltner') return part === 'upper' || part === 'middle' || part === 'lower' ? { key: name, edge: part } : null;
  const n = Number(part);
  return Number.isFinite(n) && n !== 0 ? { key: name as AlarmIndicator, n } : null;
}

/** As the legend names it: SMA 50, BB +2, SMA 50 1W, GC upper */
export function indicatorName(l: IndicatorLine, interval: Interval): string {
  const higher = higherOf(interval)?.label ?? '';
  const band = (n: number) => `${n > 0 ? '+' : '−'}${Math.abs(n)}`;
  switch (l.key) {
    case 'sma': return `SMA ${l.n}`;
    case 'ema': return `EMA ${l.n}`;
    case 'bb': return `BB ${band(l.n!)}`;
    case 'bbHigh': return `BB ${higher} ${band(l.n!)}`;
    case 'smaHigh': return `SMA ${l.n} ${higher}`;
    case 'gaussian': return `GC ${l.edge}`;
    case 'keltner': return `KC ${l.edge}`;
  }
}

/** The line's name for texts: "the trend line", "SMA 50" */
export const lineName = (line: AlarmLine, type?: DrawingType) =>
  line.indicator ? indicatorName(line.indicator, line.interval) : type === 'ray' ? 'the ray' : type === 'hline' || type === 'hray' ? 'the horizontal line' : 'the trend line';

/** The indicator's values on these bars (higher = the weeks or months of HTF ones), as the chart draws them */
export function indicatorValues(l: IndicatorLine, bars: Candle[], interval: Interval, higher: Candle[] = []): Series {
  const closes = bars.map((c) => c.close);
  switch (l.key) {
    case 'sma': return sma(closes, l.n!);
    case 'ema': return ema(closes, l.n!);
    case 'bb': {
      const [average, spread] = [sma(closes, 20), deviation(closes, 20)];
      return average.map((m, i) => (m === null ? null : m + l.n! * spread[i]!));
    }
    case 'bbHigh': case 'smaHigh': {
      const to = higherOf(interval);
      if (!to) return bars.map(() => null);
      const { average, spread } = onHigher(bars, higher, to.period, l.key === 'smaHigh' ? l.n! : 20);
      return l.key === 'smaHigh' ? average : average.map((m, i) => (m === null ? null : m + l.n! * spread[i]!));
    }
    case 'gaussian': {
      if (!l.gaussian) return bars.map(() => null);
      const { upper, lower } = gaussianChannel(bars, l.gaussian);
      return l.edge === 'upper' ? upper : lower;
    }
    case 'keltner': return keltner(bars)[l.edge ?? 'middle'];
  }
}

/** The bars with the price now as the newest one's close, as the chart shows them */
export function withPrice(bars: Candle[], price: number): Candle[] {
  const last = bars.at(-1);
  if (!last) return bars;
  return [...bars.slice(0, -1), { ...last, close: price, high: Math.max(last.high, price), low: Math.min(last.low, price) }];
}

/** Where a drawing's line is at a bar number: through both points, also beyond them, by bar numbers as on the chart; log = on a log scale */
export function drawingAt(type: DrawingType, points: Point[], log: boolean, index: (time: number) => number, at: number): number | null {
  const [a, b] = points;
  if (!a) return null;
  if (type === 'hline' || type === 'hray' || !b) return a.price;
  const [ia, ib] = [index(a.time), index(b.time)];
  if (ia === ib) return null;
  const share = (at - ia) / (ib - ia);
  if (log && a.price > 0 && b.price > 0) return Math.exp(Math.log(a.price) + share * (Math.log(b.price) - Math.log(a.price)));
  return a.price + share * (b.price - a.price);
}

/** Bar numbers of times on these bars, as the chart counts them (ahead = the calendar after the newest bar) */
export function barIndex(bars: Candle[], interval: Interval, ahead?: (n: number) => number | null) {
  const times = bars.map((c) => c.time);
  const step = INTERVALS[interval].seconds;
  const pace: Pace = { average: averagePace(times, step), ahead };
  return (time: number) => timeToIndex(times, time, step, pace);
}

/** The bar that a moment (seconds) belongs to: the newest that has begun by then */
export const barOf = (index: (time: number) => number, time: number) => Math.floor(index(time) + 1e-9);

/** A line's value with as many decimals as the price has (at least 2), as alarm prices are typed: notifications and lists show it as it is */
export function roundedLike(value: number, price: number): number {
  return Number(value.toFixed(decimalsOf([price])));
}
