import { deviation, ema, sma, type Series } from './indicators';
import { newYork } from './sessions';
import type { Candle } from './types';

// The indicators that need more than the closing prices of their own bars

const DAY = 86_400;
const YEAR = 365.25 * DAY;
const FOUR_WEEKS = 28 * DAY;
/** Of realized volatility, except on days */
const BARS = 21;

export const SOURCES = { close: 'Close', hlc3: 'HLC3', hl2: 'HL2', ohlc4: 'OHLC4' } as const;
export interface GaussianSettings { source: keyof typeof SOURCES; poles: number; period: number; multiplier: number; reducedLag: boolean; fast: boolean }

const PRICE: Record<GaussianSettings['source'], (c: Candle) => number> = {
  close: (c) => c.close, hlc3: (c) => (c.high + c.low + c.close) / 3, hl2: (c) => (c.high + c.low) / 2, ohlc4: (c) => (c.open + c.high + c.low + c.close) / 4,
};

/** Ehlers' Gaussian filter: the same exponential average as many times in a row as there are poles */
export function gaussianFilter(values: number[], period: number, poles: number): number[] {
  const beta = (1 - Math.cos((2 * Math.PI) / period)) / (2 ** (1 / poles) - 1);
  const alpha = -beta + Math.sqrt(beta * beta + 2 * beta);
  let out = values;
  for (let p = 0; p < poles; p++) {
    let last = out[0] ?? 0;
    out = out.map((v) => (last += alpha * (v - last)));
  }
  return out;
}

/** Filtered price ± filtered true range × multiplier. The first half period, while the filter settles, is left out. */
export function gaussianChannel(bars: Candle[], { source, poles, period, multiplier, reducedLag, fast }: GaussianSettings): { upper: Series; lower: Series } {
  const lag = reducedLag ? Math.round((period - 1) / (2 * poles)) : 0;
  const ahead = (values: number[]) => values.map((v, i) => (i >= lag ? v + (v - values[i - lag]) : v));
  const filtered = (values: number[]) => {
    const input = ahead(values);
    const all = gaussianFilter(input, period, poles);
    if (!fast) return all;
    const one = gaussianFilter(input, period, 1);
    return all.map((v, i) => (v + one[i]) / 2);
  };
  const middle = filtered(bars.map(PRICE[source]));
  const range = filtered(bars.map((c, i) => (i ? Math.max(c.high, bars[i - 1].close) - Math.min(c.low, bars[i - 1].close) : c.high - c.low)));
  const settled = Math.floor(period / 2);
  const band = (sign: number): Series => middle.map((m, i) => (i < settled ? null : m + sign * multiplier * range[i]));
  return { upper: band(1), lower: band(-1) };
}

/** How far each bar reached, counting from the close before */
const trueRanges = (bars: Candle[]) => bars.map((c, i) => (i ? Math.max(c.high, bars[i - 1].close) - Math.min(c.low, bars[i - 1].close) : c.high - c.low));

/** Wilder's average, as in the average true range: it begins with the plain average */
function wilder(values: number[], period: number): Series {
  let last = 0;
  return values.map((v, i) => {
    if (i < period) { last += v / period; return i === period - 1 ? last : null; }
    return (last += (v - last) / period);
  });
}

/** TradingView's Keltner channel with its defaults: the 20-bar EMA of the closes, ± 2 average true ranges of 10 bars */
export function keltner(bars: Candle[]): { upper: Series; middle: Series; lower: Series } {
  const middle = ema(bars.map((c) => c.close), 20);
  const range = wilder(trueRanges(bars), 10);
  const at = (by: number): Series => middle.map((m, i) => (m === null || range[i] === null ? null : m + by * range[i]!));
  return { upper: at(2), middle, lower: at(-2) };
}

/** on = the Bollinger bands are inside the Keltner channel, off = outside it, none = neither */
export type Squeeze = 'on' | 'off' | 'none';

/** LazyBear's Squeeze Momentum: Bollinger bands 20 × 2, Keltner 20 × 1.5 with plain averages, momentum over 20 bars */
export function squeezeMomentum(bars: Candle[]): { momentum: Series; squeeze: (Squeeze | null)[] } {
  const n = 20;
  const closes = bars.map((c) => c.close);
  const [average, spread, range] = [sma(closes, n), deviation(closes, n), sma(trueRanges(bars), n)];
  const squeeze = average.map((m, i): Squeeze | null => {
    if (m === null) return null;
    const [band, channel] = [2 * spread[i]!, 1.5 * range[i]!];
    return band < channel ? 'on' : band > channel ? 'off' : 'none';
  });
  // How far the close is from the middle of the 20 bars' range and their average
  const from = average.map((m, i) => {
    if (m === null) return null;
    let [high, low] = [-Infinity, Infinity];
    for (let k = i - n + 1; k <= i; k++) [high, low] = [Math.max(high, bars[k].high), Math.min(low, bars[k].low)];
    return closes[i] - ((high + low) / 2 + m) / 2;
  });
  // The end of the straight line that fits its last 20 values best
  const momentum = from.map((_, i) => {
    if (i < 2 * n - 2) return null;
    let [sum, weighted] = [0, 0];
    for (let k = 0; k < n; k++) { const v = from[i - n + 1 + k]!; sum += v; weighted += k * v; }
    const slope = (weighted - ((n - 1) / 2) * sum) / ((n * (n * n - 1)) / 12);
    return sum / n + slope * ((n - 1) / 2);
  });
  return { momentum, squeeze };
}

/** SuperGuppy's averages: the traders' and the investors' */
export const GUPPY_FAST: readonly number[] = Array.from({ length: 11 }, (_, i) => 3 + 2 * i);
export const GUPPY_SLOW: readonly number[] = Array.from({ length: 16 }, (_, i) => 25 + 3 * i);
export type GuppyTrend = 'up' | 'down' | 'none';

/**
 * JustUncleL's SuperGuppy. A group is in order when each average is above the next slower one (up) or below it (down). The slow
 * group's colour is its own order, the fast group's takes both groups.
 */
export function superGuppy(closes: number[]) {
  const fast = GUPPY_FAST.map((p) => ema(closes, p));
  const slow = GUPPY_SLOW.map((p) => ema(closes, p));
  const order = (lines: Series[], i: number): GuppyTrend => {
    let [up, down] = [true, true];
    for (let k = 1; k < lines.length; k++) {
      const [a, b] = [lines[k - 1][i], lines[k][i]];
      // While the slowest is still unknown, those there are decide
      if (a === null || b === null) break;
      up &&= a > b;
      down &&= a < b;
    }
    return lines[1][i] === null ? 'none' : up ? 'up' : down ? 'down' : 'none';
  };
  const slowTrend = closes.map((_, i) => (slow[slow.length - 1][i] === null ? 'none' : order(slow, i)));
  const fastTrend = closes.map((_, i): GuppyTrend => { const own = order(fast, i); return own === slowTrend[i] ? own : 'none'; });
  return { fast, slow, fastTrend, slowTrend };
}

/** The 21-period exponential average and the 20-period plain one, where both are */
export function betweenAverages(closes: number[]): { index: number; ema: number; sma: number }[] {
  const [fast, plain] = [ema(closes, 21), sma(closes, 20)];
  return fast.flatMap((value, index) => (value === null || plain[index] === null ? [] : [{ index, ema: value, sma: plain[index]! }]));
}

export type Period = 'day' | 'week' | 'month';
/** 0 = the week of Monday 5 January 1970, as in server/candles.ts */
const weekNumber = (time: number) => Math.floor((time + DAY / 2 - 4 * DAY) / (7 * DAY));
const behind = new Map<number, number>();
/** Since 1970. A day of eToro's ends at 17:00 in New York, and then the next begins (measured on SPX, gold, bitcoin and USD/PLN). */
function tradingDay(time: number) {
  const day = Math.floor(time / DAY);
  // As in sessions.ts: 17:00 UTC is 12:00 or 13:00 there
  if (!behind.has(day)) behind.set(day, (17 * 60 - newYork((day * DAY + 17 * 3600) * 1000).minutes) * 60);
  return Math.floor((time - behind.get(day)! + 7 * 3600) / DAY);
}
const monthNumber = (time: number) => { const d = new Date(time * 1000); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };

/**
 * An average and deviation of days, weeks or months beside shorter bars, as they stood at each bar: the periods that had ended by then, and the bar's
 * close as that of the running one. So nothing is known earlier than it was, and on the newest bar it is what the longer chart shows.
 */
export function onHigher(bars: Candle[], higher: Candle[], to: Period, period: number): { average: Series; spread: Series } {
  // A longer bar can begin on the Sunday before its week; a week belongs to the month of its Thursday
  const keys = higher.map((c) => (to === 'day' ? Math.floor((c.time + DAY / 2) / DAY) : to === 'week' ? weekNumber(c.time + DAY) : monthNumber(c.time + DAY / 2)));
  const average: Series = [];
  const spread: Series = [];
  let ended = 0;
  for (const c of bars) {
    const now = to === 'day' ? tradingDay(c.time) : to === 'week' ? weekNumber(c.time) : monthNumber(c.time + 3.5 * DAY);
    while (ended < keys.length && keys[ended] < now) ended++;
    if (ended < period - 1) { average.push(null); spread.push(null); continue; }
    let sum = c.close;
    for (let i = ended - period + 1; i < ended; i++) sum += higher[i].close;
    const mean = sum / period;
    let squares = (c.close - mean) ** 2;
    for (let i = ended - period + 1; i < ended; i++) squares += (higher[i].close - mean) ** 2;
    average.push(mean);
    spread.push(Math.sqrt(squares / period));
  }
  return { average, spread };
}

/** The price as a multiple of its average */
export const disparity = (closes: number[], period: number): Series => sma(closes, period).map((m, i) => (m ? closes[i] / m : null));

/**
 * Yearly volatility in percent from the changes of the closes, on the scale of the VIX, with a mean change of 0 as in variance swaps. Of days the
 * last four weeks, about the month that the VIX looks ahead, by the calendar: so it's right also where trading at weekends has begun. Otherwise 21 bars.
 * Shorter bars need to know how many of them a year has: from the last whole weeks of `sample`, which can be of longer bars (minutes don't show a week).
 */
export function realizedVolatility(bars: Candle[], seconds: number, sample: { bars: Candle[]; seconds: number } = { bars, seconds }): Series {
  const squares = [0];
  for (let i = 1; i < bars.length; i++) {
    const change = bars[i].close > 0 && bars[i - 1].close > 0 ? Math.log(bars[i].close / bars[i - 1].close) : 0;
    squares.push(squares[i - 1] + change * change);
  }
  const yearly = (sum: number, years: number) => 100 * Math.sqrt(Math.max(0, sum) / years);
  if (seconds >= DAY && seconds < 7 * DAY) {
    let from = 0;
    return bars.map((c, i) => {
      while (bars[from].time <= c.time - FOUR_WEEKS) from++;
      // Less than two weeks of days says nothing, also after a break in trading
      return c.time - bars[0].time < FOUR_WEEKS || (i - from + 1) * seconds < 10 * DAY ? null : yearly(squares[i] - squares[from - 1], FOUR_WEEKS / YEAR);
    });
  }
  if (seconds >= DAY) return bars.map((c, i) => (i < BARS ? null : yearly(squares[i] - squares[i - BARS], (c.time - bars[i - BARS].time) / YEAR)));
  const list = sample.bars;
  const end = list.at(-1)?.time ?? 0;
  const weeks = Math.min(3, Math.floor((end + sample.seconds - (list[0]?.time ?? end)) / (7 * DAY)));
  // Nothing known: five days around the clock
  const perWeek = weeks ? (list.filter((c) => c.time > end - weeks * 7 * DAY).length * sample.seconds) / seconds / weeks : (5 * DAY) / seconds;
  return bars.map((_, i) => (i < BARS ? null : yearly(squares[i] - squares[i - BARS], BARS / (perWeek * (YEAR / (7 * DAY))))));
}

/**
 * Standard deviations above the average for yellow. On days of SPX 2007-2026 that is about 20: 21 of 25 selloffs with extreme fear get a mark
 * (with 1 it was 11, with 0.5 19), with a fifth of all days yellow. The other four moved too little for any useful limit.
 */
export const RAISED = 0.3;

/**
 * From `from` to `to`, both included, where the value was more than `deviations` standard deviations above its average of all bars given,
 * but not more than `upTo`
 */
export function unusuallyHigh(values: Series, deviations = 2, upTo = Infinity): { limit: number | null; stretches: { from: number; to: number }[] } {
  const known = values.filter((v): v is number => v !== null);
  if (known.length < 30) return { limit: null, stretches: [] };
  const mean = known.reduce((a, b) => a + b, 0) / known.length;
  const spread = Math.sqrt(known.reduce((a, b) => a + (b - mean) ** 2, 0) / known.length);
  const limit = mean + deviations * spread;
  const most = upTo === Infinity ? Infinity : mean + upTo * spread;
  const stretches: { from: number; to: number }[] = [];
  values.forEach((v, i) => {
    if (v === null || v <= limit || v > most) return;
    const last = stretches.at(-1);
    if (last?.to === i - 1) last.to = i;
    else stretches.push({ from: i, to: i });
  });
  return { limit, stretches };
}
