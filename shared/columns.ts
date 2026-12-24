import type { Fundamentals } from './fundamentals';
// What the watchlist's own columns work out from closed bars: market cycle (MA), weekly trend (W), streaks, drawdown and targets.
import { crossAhead, ema, macd, rsi, shrinking, type Series } from './indicators';
import type { ListItem } from './types';
import { newYork, sessionEnd } from './sessions';
import { periodKey } from './watchlist';
import { isCurrencyPair } from './decimals';

const DAY = 86_400;

/** The columns that can be added to the watchlist, in their order there */
export const COLUMN_KEYS = ['risk', 'viewed', 'ma', 'trend', 'osc', 'streak', 'drawdown', 'target'] as const;
export type ColumnKey = (typeof COLUMN_KEYS)[number];

/** A bar of the column data: time in UTC seconds */
export interface ColumnBar { time: number; high: number; low: number; close: number }

/** What the service works out for one ticker. Prices are compared with the live one in the page. */
export interface ColumnData {
  /** Simple averages of closed weeks, null where there are too few */
  sma20: number | null; sma50: number | null; sma200: number | null;
  /** Weeks that the averages were taken from */
  weeks: number;
  /**
   * While a week is running: the sums of the newest 19, 49 and 199 closed weekly closes (null where there are fewer), to which
   * the page adds the live price as this week's close (the user's wish, 2026-12-17: the MA column counts the running week,
   * like the chart). null while no week is running (shares from Friday's close until Monday).
   */
  prior?: { 20: number | null; 50: number | null; 200: number | null } | null;
  /** The newest week whose low reached its 200-week average (within TOUCH_200): weeks before the newest (the running one, if any), and its time */
  touch200?: { ago: number; time: number } | null;
  /** Newest closed weeks in a row with the 20-week average under the 50-week */
  bearWeeks?: number;
  /** The newest 50 closed weekly closes, for the averages' projection (maCross()) */
  recent?: number[];
  trend: WeeklyTrend | null;
  streaks: Streak[];
  /** Highest price in the bars known (up to about 19 years of weeks), and when */
  ath: { price: number; time: number } | null;
  /** The ticker's close on the day that the S&P 500 made its all-time high: null if it isn't counted (see drawdownAllowed()) */
  sinceTop: { price: number; time: number } | null;
  /** Annual volatility in percent of the last year's closed days, and how many daily returns it is from */
  volatility: { percent: number; days: number } | null;
  /** The same of the last 182 days, which the risk estimate uses (it fits DEGIRO's categories best) */
  halfYear?: { percent: number; days: number } | null;
  /** Where the weekly RSI and MACD stand after the last closed week (the O column) */
  osc?: OscState | null;
}

/** macd = null with fewer weeks than it takes; prev = the last closed week's close */
export interface OscState {
  prev: number; gain: number; loss: number;
  macd: { fast: number; slow: number; signal: number; hist: number; before: number } | null;
}
export type MacdColor = 'up' | 'upBack' | 'down' | 'downBack';
const RSI_PERIOD = 14;

/** From closed weekly closes, oldest first; null with too few for an RSI */
export function oscState(closes: number[]): OscState | null {
  if (closes.length <= RSI_PERIOD) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i < closes.length; i++) {
    const change = closes[i] - closes[i - 1];
    const [up, down] = [Math.max(change, 0), Math.max(-change, 0)];
    if (i <= RSI_PERIOD) { gain += up / RSI_PERIOD; loss += down / RSI_PERIOD; }
    else { gain = (gain * (RSI_PERIOD - 1) + up) / RSI_PERIOD; loss = (loss * (RSI_PERIOD - 1) + down) / RSI_PERIOD; }
  }
  const m = macd(closes);
  const [signal, hist, before] = [m.signal.at(-1), m.histogram.at(-1), m.histogram.at(-2)];
  return {
    prev: closes.at(-1)!, gain, loss,
    macd: typeof signal === 'number' && typeof hist === 'number' && typeof before === 'number'
      ? { fast: ema(closes, 12).at(-1)!, slow: ema(closes, 26).at(-1)!, signal, hist, before } : null,
  };
}

/** The RSI and the MACD histogram's colour, with the running week at `price` as on the chart; null = no week is running */
export function oscNow(s: OscState, price: number | null): { rsi: number; color: MacdColor | null } {
  let { gain, loss } = s;
  if (price !== null) {
    const change = price - s.prev;
    gain = (gain * (RSI_PERIOD - 1) + Math.max(change, 0)) / RSI_PERIOD;
    loss = (loss * (RSI_PERIOD - 1) + Math.max(-change, 0)) / RSI_PERIOD;
  }
  const value = loss === 0 ? (gain === 0 ? 50 : 100) : 100 - 100 / (1 + gain / loss);
  if (!s.macd) return { rsi: value, color: null };
  let { hist, before } = s.macd;
  if (price !== null) {
    const fast = price * (2 / 13) + s.macd.fast * (1 - 2 / 13);
    const slow = price * (2 / 27) + s.macd.slow * (1 - 2 / 27);
    const line = fast - slow;
    [before, hist] = [hist, line - (line * 0.2 + s.macd.signal * 0.8)];
  }
  const back = shrinking([before, hist])[1];
  return { rsi: value, color: hist >= 0 ? (back ? 'upBack' : 'up') : back ? 'downBack' : 'down' };
}

/** Of the S&P 500, which the drawdown is from */
export interface SpxTop { time: number; price: number }

/** Usual split ratios, both ways: a share's close that changes by one of these from one bar to the next was split */
const SPLIT_RATIOS = [2, 3, 4, 5, 6, 8, 10, 12, 15, 20, 25, 30, 40, 50, 100];
const SPLIT_TOLERANCE = 0.025;
/**
 * Shares and funds with older bars at the price before a split, adjusted to the later one: eToro's weekly IGV bars weren't
 * adjusted for its 5:1 split of March 2024 (a volatility of 87 % instead of about 25 %). Only for shares and funds, as a coin
 * can halve in a week.
 */
export function splitAdjusted<T extends { high: number; low: number; close: number }>(bars: T[]): T[] {
  let factor = 1;
  const out = [...bars];
  for (let i = bars.length - 1; i > 0; i--) {
    const [now, before] = [bars[i].close, bars[i - 1].close];
    if (now > 0 && before > 0) {
      const ratio = before / now;
      const near = (r: number) => SPLIT_RATIOS.find((x) => Math.abs(r / x - 1) < SPLIT_TOLERANCE);
      const split = near(ratio);
      const reverse = split ? undefined : near(1 / ratio);
      if (split) factor /= split;
      else if (reverse) factor *= reverse;
      // The bar of the split can have the old price as its high (or low after a reverse split)
      if (split || reverse) {
        const level = [now, before * factor];
        const b = out[i];
        out[i] = { ...b, high: b.high > Math.max(...level) * 1.5 ? Math.max(...level) : b.high, low: b.low < Math.min(...level) / 1.5 ? Math.min(...level) : b.low };
      }
    }
    if (factor !== 1) out[i - 1] = { ...bars[i - 1], high: bars[i - 1].high * factor, low: bars[i - 1].low * factor, close: bars[i - 1].close * factor };
  }
  return out;
}

/** A week's close this many times off its last day's is at the price before a split */
const UNADJUSTED = 1.5;
/**
 * Weeks at the price before a split, set to the daily bars, which eToro adjusts: its weekly CODX wasn't adjusted for the 1:25
 * reverse split of 23 Nov 2026, and the week after it was missing, so splitAdjusted() saw a step of 8.8 times, no usual ratio
 * (the user saw a swing low there). Each week takes its last day's close; weeks older than the days the factor of the oldest one.
 */
export function adjustedToDays<T extends { time: number; high: number; low: number; close: number }>(weeks: T[], days: { time: number; close: number }[]): T[] {
  if (!days.length) return weeks;
  const factors = weeks.map((w) => {
    const day = days.filter((d) => d.time >= w.time && d.time < w.time + 7 * 86_400).at(-1);
    if (!day || !(w.close > 0)) return null;
    const r = day.close / w.close;
    return r > UNADJUSTED || r < 1 / UNADJUSTED ? r : 1;
  });
  // A week without days (older ones too) takes the factor of the next newer one that has them
  let next = 1;
  for (let n = factors.length - 1; n >= 0; n--) factors[n] = next = factors[n] ?? next;
  return weeks.map((w, n) => {
    const f = factors[n]!;
    return f === 1 ? w : { ...w, high: w.high * f, low: w.low * f, close: w.close * f };
  });
}

/** A bar this many times off both neighbours, in the same direction, is a slip of the data, not a move */
const SPIKE = 1.8;
/**
 * Without isolated bars at another price level: eToro's weekly NFLX bars had one unadjusted week (1,110) among adjusted
 * ones (110) after the split of November 2025, which made it look 1,857 % below its high.
 */
export function withoutSpikes<T extends { close: number }>(bars: T[]): T[] {
  const off = (a: number, b: number) => (a > 0 && b > 0 ? a / b : 1);
  return bars.filter((b, i) => {
    if (i === 0 || i === bars.length - 1) return true;
    const [before, after] = [off(b.close, bars[i - 1].close), off(b.close, bars[i + 1].close)];
    return !((before > SPIKE && after > SPIKE) || (before < 1 / SPIKE && after < 1 / SPIKE));
  });
}

/**
 * For the chart: a single bar at a split ratio off both neighbours is set to their level (eToro's weekly NVDA of 27 May 2024
 * was 10.93 between 106 and 121, adjusted twice for the 10:1 split, the user saw it); one at no usual ratio goes, like in
 * withoutSpikes(). Highs, lows and opens are moved with the close.
 */
export function repairedSlips<T extends { open: number; high: number; low: number; close: number }>(bars: T[]): T[] {
  const out: T[] = [];
  bars.forEach((b, i) => {
    if (i === 0 || i === bars.length - 1 || !(b.close > 0)) { out.push(b); return; }
    const [before, after] = [bars[i - 1].close / b.close, bars[i + 1].close / b.close];
    const low = before > SPIKE && after > SPIKE;
    if (!low && !(before < 1 / SPIKE && after < 1 / SPIKE)) { out.push(b); return; }
    const r = Math.sqrt(before * after);
    const ratio = SPLIT_RATIOS.find((x) => Math.abs((low ? r : 1 / r) / x - 1) < 0.15);
    if (!ratio) return;
    const f = low ? ratio : 1 / ratio;
    out.push({ ...b, open: b.open * f, high: b.high * f, low: b.low * f, close: b.close * f });
  });
  return out;
}

// ---------- Averages ----------

export function lastSma(values: number[], period: number): number | null {
  if (values.length < period) return null;
  let sum = 0;
  for (let i = values.length - period; i < values.length; i++) sum += values[i];
  return sum / period;
}

/** Sums of the newest closed closes that a running week's average needs besides its own */
export const priorSums = (closes: number[]): NonNullable<ColumnData['prior']> => {
  const sum = (n: number) => (closes.length < n - 1 ? null : closes.slice(closes.length - (n - 1)).reduce((a, b) => a + b, 0));
  return { 20: sum(20), 50: sum(50), 200: sum(200) };
};

/** The weekly averages with the running week, whose close is the live price; of closed weeks while none is running or without a price */
export function maAverages(d: Pick<ColumnData, 'sma20' | 'sma50' | 'sma200' | 'weeks' | 'prior'>, price: number | null): { sma20: number | null; sma50: number | null; sma200: number | null; weeks: number; running: boolean } {
  if (!d.prior || price === null) return { sma20: d.sma20, sma50: d.sma50, sma200: d.sma200, weeks: d.weeks, running: false };
  const with_ = (n: 20 | 50 | 200) => (d.prior![n] === null ? null : (d.prior![n]! + price) / n);
  return { sma20: with_(20), sma50: with_(50), sma200: with_(200), weeks: d.weeks + 1, running: true };
}

/** A week's low this close above its 200-week average still reached it (a bounce from it) */
export const TOUCH_200 = 0.02;

/**
 * Of closed weeks and, if a week is running, its bar so far (`running`, may be missing): the newest week whose low came
 * within TOUCH_200 of its own 200-week average or below, and how many newest closed weeks had the 20-week under the 50-week.
 */
export function touches200(closed: ColumnBar[], running: ColumnBar | null, weekRunning: boolean): { touch200: ColumnData['touch200']; bearWeeks: number } {
  const bars = running ? [...closed, running] : closed;
  const closes = bars.map((b) => b.close);
  let touch200: ColumnData['touch200'] = null;
  let sum = 0;
  for (let j = 0; j < bars.length; j++) {
    sum += closes[j] - (j >= 200 ? closes[j - 200] : 0);
    if (j >= 199 && bars[j].low <= (sum / 200) * (1 + TOUCH_200)) touch200 = { ago: bars.length - 1 - j + (weekRunning && !running ? 1 : 0), time: bars[j].time };
  }
  let bearWeeks = 0;
  for (let end = closed.length; end >= 50; end--) {
    const c = closed.slice(0, end).map((b) => b.close);
    const [a, b] = [lastSma(c, 20), lastSma(c, 50)];
    if (a === null || b === null || a >= b) break;
    bearWeeks++;
  }
  return { touch200, bearWeeks };
}

/**
 * A 20/50-week cross that the projection expects, as the chart's dots on the dotted part: from the weekly closes with the
 * running week at the price now while one runs (as maAverages()), the price staying there (the user's wish, 2026-12-19)
 */
export function maCross(d: Pick<ColumnData, 'recent' | 'prior'>, price: number | null): { up: boolean; bars: number } | null {
  if (!d.recent?.length) return null;
  const closes = d.prior && price !== null ? [...d.recent.slice(-49), price] : d.recent;
  return crossAhead(closes, 20, 50);
}

export type MaPhase = 'below200' | 'bounce200' | 'bear' | 'bull';
/**
 * Yellow under the 200-week average, and also with the 20-week under the 50-week once the price has reached the 200-week
 * average since that began (a bounce from it, or back above it: the user's wish, 2026-12-17); else red with the 20-week under
 * the 50-week, green above it. Pass maAverages() with the data's touch200 and bearWeeks.
 */
export function maPhase(d: Pick<ColumnData, 'sma20' | 'sma50' | 'sma200' | 'touch200' | 'bearWeeks'> & { running?: boolean }, price: number | null): MaPhase | null {
  if (price === null) return null;
  if (d.sma200 !== null && price < d.sma200) return 'below200';
  if (d.sma20 === null || d.sma50 === null) return null;
  if (d.sma20 < d.sma50) {
    // Weeks of this phase: the closed ones, and the running one, which may have begun it
    const phase = d.running ? (d.bearWeeks ?? 0) + 1 : (d.bearWeeks ?? 0);
    return d.touch200 && d.touch200.ago < phase ? 'bounce200' : 'bear';
  }
  return d.sma20 > d.sma50 ? 'bull' : null;
}

// ---------- Swings and divergences ----------

/** Bars before and after a swing high or low that it must beat. Also those of the RSI's divergence lines. */
export const PIVOT_LEFT = 5;
export const PIVOT_RIGHT = 2;
/**
 * How swings of the closes are found (W column, chart swing marks, RSI divergence lines), set by the user in the W column's
 * header (the user's wish, 2026-12-19; setting `swing-params`): left = bars before that it must beat, right = bars after,
 * tentative = a close in the newest `right` bars counts before it is confirmed.
 */
export interface SwingParams { left: number; right: number; tentative: boolean }
export const DEFAULT_SWINGS: SwingParams = { left: PIVOT_LEFT, right: PIVOT_RIGHT, tentative: true };
export const SWING_LIMITS = { left: { min: 1, max: 20 }, right: { min: 1, max: 10 } } as const;
let swings: SwingParams = DEFAULT_SWINGS;
/** The settings in use; set by the service from its setting and by the page from the service's state */
export const swingParams = (): SwingParams => swings;
/** Out-of-range or missing values become the defaults */
export function validSwings(p: Partial<SwingParams> | null | undefined): SwingParams {
  const n = (v: unknown, k: 'left' | 'right') => (Number.isInteger(v) && (v as number) >= SWING_LIMITS[k].min && (v as number) <= SWING_LIMITS[k].max ? (v as number) : DEFAULT_SWINGS[k]);
  return { left: n(p?.left, 'left'), right: n(p?.right, 'right'), tentative: typeof p?.tentative === 'boolean' ? p.tentative : DEFAULT_SWINGS.tentative };
}
export function setSwingParams(p: Partial<SwingParams> | null | undefined) { swings = validSwings(p); }
export const sameSwings = (a: SwingParams, b: SwingParams) => a.left === b.left && a.right === b.right && a.tentative === b.tentative;
/** Bars between two swings of a divergence */
export const DIVERGENCE_RANGE = { min: 3, max: 60 };
/** A divergence counts only if the RSI at its first swing was overbought (bearish) or oversold (bullish): the user's wish, 2026-12-18 */
export const RSI_LEVELS = { over: 70, under: 30 };

/** Swing highs and lows: higher (lower) than the PIVOT_LEFT bars before and at least as high (low) as the PIVOT_RIGHT bars after */
export function pivots(bars: Pick<ColumnBar, 'high' | 'low'>[], left = PIVOT_LEFT, right = PIVOT_RIGHT): { highs: number[]; lows: number[] } {
  const highs: number[] = [];
  const lows: number[] = [];
  for (let i = left; i < bars.length - right; i++) {
    let high = true;
    let low = true;
    for (let j = i - left; j <= i + right && (high || low); j++) {
      if (j === i) continue;
      const before = j < i;
      if (before ? bars[j].high >= bars[i].high : bars[j].high > bars[i].high) high = false;
      if (before ? bars[j].low <= bars[i].low : bars[j].low < bars[i].low) low = false;
    }
    if (high) highs.push(i);
    if (low) lows.push(i);
  }
  return { highs, lows };
}

/** rsiFrom: where the RSI's line begins, if not at from: the RSI's extreme of the fall (rise) to it (the user's wish, 2026-12-18) */
export interface Divergence { kind: 'bull' | 'bear'; from: number; to: number; rsiFrom?: number }
/**
 * Regular divergences between neighbouring swings of the closes, the same as the W column's (closeSwings(); the user's wish,
 * 2026-12-17): bullish where the price closed lower at a swing low but the RSI made a higher low, bearish where it closed
 * higher at a swing high but the RSI made a lower high. Only where the RSI at the first swing was oversold (bullish) or
 * overbought (bearish), RSI_LEVELS, over a run of lower RSI highs (higher RSI lows) from there that b closed beyond.
 */
export function divergences(bars: Pick<ColumnBar, 'close'>[], values: Series, found = swingIndices(bars)): Divergence[] {
  const out: Divergence[] = [];
  const crossed = (a: number, end: number, kind: Divergence['kind']) => rsiCrossed(values, a, end, kind);
  // b diverges from a: a lower close with a higher RSI (bull), a higher close with a lower RSI (bear)
  const beyond = (a: number, b: number, kind: Divergence['kind']) => {
    const [ra, rb] = [values[a], values[b]];
    if (ra == null || rb == null) return false;
    return kind === 'bull' ? bars[b].close < bars[a].close && rb > ra : bars[b].close > bars[a].close && rb < ra;
  };
  const pairs = (list: number[], kind: Divergence['kind']) => {
    const starts = new Map<number, number>();
    // A bearish one ends where the RSI becomes oversold, a bullish one where it becomes overbought (the user's wish,
    // 2026-12-18: SPX's high of February 2020 reached across the covid crash to November)
    for (let n = 1; n < list.length; n++) {
      const b = list[n];
      // It lasts while the RSI makes lower highs (higher lows for a bullish one: the user's wish, 2026-12-18, SPX's highs from
      // July 2024 to February 2025), so it may start at any swing of that run back from b, the nearest first, where the RSI was
      // overbought or oversold (AAPL: highs at RSI 73, 69.5 and 65), if b closed beyond every swing from there (GPW.WA: highs
      // of 106.50, 106.40 and 106.70; in a downtrend a lower high isn't a divergence from an older overbought one)
      let k = n;
      while (k > 0) {
        const [before, after] = [values[list[k - 1]], values[list[k]]];
        if (before == null || after == null || (kind === 'bull' ? before >= after : before <= after)) break;
        k--;
      }
      const past = (j: number) => (kind === 'bull' ? bars[b].close < bars[j].close : bars[b].close > bars[j].close);
      const from = list.slice(k, n).reverse().find((a) => {
        if (!list.slice(list.indexOf(a), n).every(past)) return false;
        const ra = values[a];
        if (ra == null || b - a < DIVERGENCE_RANGE.min || b - a > DIVERGENCE_RANGE.max) return false;
        // Oversold (overbought) anywhere in the fall (rise) to it, since the swing on the other side before it (the user's wish,
        // 2026-12-18: SPX's RSI was 29.5 in May 2022 and 30.8 at the low in June, both on the fall before October's low)
        const other = (kind === 'bull' ? found.highs : found.lows).filter((i) => i < a).at(-1) ?? a - 1;
        const leg = values.slice(other + 1, a + 1).filter((v): v is number => v != null);
        const extreme = kind === 'bull' ? Math.min(ra, ...leg) : Math.max(ra, ...leg);
        if (kind === 'bull' ? extreme > RSI_LEVELS.under : extreme < RSI_LEVELS.over) return false;
        if (extreme !== ra) starts.set(a, values.findIndex((v, i) => i > other && i <= a && v === extreme));
        if (crossed(a, b + 1, kind)) return false;
        return beyond(a, b, kind);
      });
      if (from !== undefined) out.push({ kind, from, to: b, ...(starts.has(from) ? { rsiFrom: starts.get(from) } : {}) });
    }
  };
  pairs(found.lows, 'bull');
  pairs(found.highs, 'bear');
  return out.sort((x, y) => x.to - y.to);
}

/** Whether the RSI after bar a and before `end` was oversold (bear) or overbought (bull), which ends a divergence */
export function rsiCrossed(values: Series, a: number, end: number, kind: Divergence['kind']): boolean {
  return values.slice(a + 1, end).some((v) => v != null && (kind === 'bull' ? v >= RSI_LEVELS.over : v <= RSI_LEVELS.under));
}

/**
 * bullDiv = RSI's bullish divergence in a downtrend, bearDiv = bearish one in an uptrend, downtrendBreakUp = a close above the last
 * swing high in a downtrend, uptrendBreakDown = a close below the last swing low in an uptrend, down = a lower low and a lower high,
 * up = a higher low and a higher high, lowerHigh = a lower high after an uptrend (a consolidation, still bullish), higherLow =
 * a higher low after a downtrend (still bearish).
 */
export type TrendKind = 'bullDiv' | 'bearDiv' | 'downtrendBreakUp' | 'uptrendBreakDown' | 'doubleBottom' | 'doubleTop' | 'bullFlag' | 'bearFlag' | 'lowerHigh' | 'higherLow' | 'down' | 'up';
/** time of the swings that it is from, in UTC seconds */
export interface WeeklyTrend { kind: TrendKind; base: 'down' | 'up'; swings: number[] }

/** The highs and lows of closeSwings() apart */
export function swingIndices(bars: Pick<ColumnBar, 'close'>[]): { highs: number[]; lows: number[] } {
  const all = closeSwings(bars);
  return { highs: all.filter((s) => s.kind === 'high').map((s) => s.index), lows: all.filter((s) => s.kind === 'low').map((s) => s.index) };
}

/** A swing of the closes: the bar's place, and whether it is a high or a low; tentative = not confirmed by later bars yet */
export interface SwingPoint { index: number; kind: 'high' | 'low'; tentative?: boolean }

/**
 * Swing highs and lows of the closes only (the user's rule, 2026-12-17: a doji whose wick reaches higher but whose close
 * doesn't is no swing high), always alternating: of several highs (lows) without a low (high) between, only the highest
 * (lowest) counts. In the newest PIVOT_RIGHT bars a close that beats the bars before it and all after it counts as a
 * tentative swing, but the newest of them only while it closes beyond the swing of its kind before (the user: "if there
 * is a new close below, count it"); one that it follows, like the high before such a low, counts with it.
 */
export function closeSwings(bars: Pick<ColumnBar, 'close'>[], tentative = swings.tentative, left = swings.left, right = swings.right): SwingPoint[] {
  const c = (i: number) => bars[i].close;
  const n = bars.length;
  const { highs, lows } = pivots(bars.map((b) => ({ high: b.close, low: b.close })), left, right);
  const found: SwingPoint[] = [...highs.map((index) => ({ index, kind: 'high' as const })), ...lows.map((index) => ({ index, kind: 'low' as const }))];
  if (tentative) {
    for (let i = Math.max(left, n - right); i < n; i++) {
      const before = bars.slice(i - left, i).map((b) => b.close);
      const after = bars.slice(i + 1).map((b) => b.close);
      if (before.every((x) => x < c(i)) && after.every((x) => x <= c(i))) found.push({ index: i, kind: 'high', tentative: true });
      else if (before.every((x) => x > c(i)) && after.every((x) => x >= c(i))) found.push({ index: i, kind: 'low', tentative: true });
    }
  }
  found.sort((a, b) => a.index - b.index);
  const out: SwingPoint[] = [];
  // Tentative swings that came as new ones, not as a further high (low) of the swing before
  const added = new Set<SwingPoint>();
  for (const s of found) {
    const last = out.at(-1);
    if (last?.kind !== s.kind) { out.push(s); if (s.tentative) added.add(s); continue; }
    if (s.kind === 'high' ? c(s.index) > c(last.index) : c(s.index) < c(last.index)) {
      out[out.length - 1] = s;
      if (added.has(last)) added.add(s);
    }
  }
  for (;;) {
    const last = out.at(-1);
    if (!last || !added.has(last)) break;
    const before = out.at(-3);
    if (before && (last.kind === 'high' ? c(last.index) > c(before.index) : c(last.index) < c(before.index))) break;
    out.pop();
  }
  return out;
}

/**
 * Of closed bars (weeks), oldest first, by the user's rule read literally, on the swings of the closes (closeSwings()):
 * down while the last 2 swing lows and the last 2 swing highs fall (the user's "2+ lower lows and 2+ lower highs" means 2 or
 * more lows and highs, each lower than the one before; it was misread as 3 until 2026-12-17), up while the last 2 rise; otherwise none. A new close beyond the last swing counts as a swing (tentative). Where that
 * one ends a trend of the confirmed swings, it shows as that trend's break: in a downtrend a close above its last swing high
 * is a break up (in an uptrend one below its last swing low a break down). An RSI divergence between the last two swings
 * comes first, as the user ordered them. Few signals are wanted: only clear ones (the user, 2026-12-16).
 */
/** keepBreaks = false: without the breaks of trends that newer swings have ended (as before 2026-12-17, for comparisons) */
/** known: the swings to use instead of those the bars show (swingsOf(): as they turned out later) */
export function weeklyTrend(bars: ColumnBar[], keepBreaks = true, known?: SwingPoint[]): WeeklyTrend | null {
  if (bars.length < swings.left + swings.right + 3) return null;
  const all = known ?? closeSwings(bars);
  // Divergences first, in any trend, as on the chart (the user's wish, 2026-12-18): of the last two highs and of the last two
  // lows, while the newer swing is still the extreme (no close beyond it since); of both, the newer
  const values = rsi(bars.map((b) => b.close), 14);
  const last = (kind: 'high' | 'low') => all.filter((s) => s.kind === kind).map((s) => s.index);
  const [highs, lows] = [last('high'), last('low')];
  // Only to the newest swing of its kind; the one before it may be where it starts (AAPL)
  const div = divergences(bars, values, { highs, lows })
    .filter((d) => d.to === (d.kind === 'bull' ? lows : highs).at(-1))
    .filter((d) => bars.slice(d.to + 1).every((x) => (d.kind === 'bull' ? x.close >= bars[d.to].close : x.close <= bars[d.to].close)))
    .filter((d) => !rsiCrossed(values, d.to, bars.length, d.kind))
    .at(-1);
  const trend = doubled(bars, all, swingTrend(bars, all, keepBreaks));
  // A close since the divergence's newer swing beyond the last swing on the other side before it breaks the trend that the
  // divergence was in, and the break comes first (SPXC: a close below the last low before its bearish divergence's high, the
  // user, 2026-12-18; the other way for a bullish one)
  if (div) {
    const bear = div.kind === 'bear';
    const guard = all.filter((s) => s.kind === (bear ? 'low' : 'high') && s.index < div.to).at(-1);
    const level = guard ? bars[guard.index].close : null;
    if (level !== null && breakAt(bars, div.to, level, bear) >= 0)
      return { kind: bear ? 'uptrendBreakDown' : 'downtrendBreakUp', base: bear ? 'up' : 'down', swings: [bars[guard!.index].time] };
  }
  // A broken uptrend comes before a bearish divergence (TSM, the user's wish, 2026-12-18), a broken downtrend before a bullish one
  if (div && !(div.kind === 'bear' ? trend?.kind === 'uptrendBreakDown' : trend?.kind === 'downtrendBreakUp')) return { kind: div.kind === 'bull' ? 'bullDiv' : 'bearDiv', base: div.kind === 'bull' ? 'down' : 'up', swings: [bars[div.from].time, bars[div.to].time] };
  return trend;
}

/**
 * A double bottom (the user's drawing, 2026-12-18, ETHBTC): after a downtrend's break (a close above its last swing high), a
 * swing low higher than the low before the break, with no close below it since. Until an uptrend forms (a higher high after
 * it) or a close goes below it. A double top the other way: a lower high after an uptrend's break.
 */
function doubled(bars: ColumnBar[], all: SwingPoint[], t: WeeklyTrend | null): WeeklyTrend | null {
  if (t?.kind !== 'downtrendBreakUp' && t?.kind !== 'uptrendBreakDown') return t;
  const bull = t.kind === 'downtrendBreakUp';
  const c = (i: number) => bars[i].close;
  const guard = bars.findIndex((b) => b.time === t.swings[0]);
  const at = guard < 0 ? -1 : breakAt(bars, guard, c(guard), !bull);
  const mine = counted(bars, all).filter((s) => s.kind === (bull ? 'low' : 'high'));
  const [first, second] = mine.slice(-2);
  if (at < 0 || !first || !second || first.index >= at || second.index <= at) return t;
  if (bull ? c(second.index) <= c(first.index) : c(second.index) >= c(first.index)) return t;
  if (bars.slice(second.index + 1).some((x) => (bull ? x.close < c(second.index) : x.close > c(second.index)))) return t;
  return { kind: bull ? 'doubleBottom' : 'doubleTop', base: bull ? 'down' : 'up', swings: [bars[first.index].time, bars[second.index].time] };
}

/** weeklyTrend() without the divergences */
function swingTrend(bars: ColumnBar[], all: SwingPoint[], keepBreaks: boolean): WeeklyTrend | null {
  const flag = flagOf(bars, all);
  if (flag) return flag;
  // Fakeouts count as no swing for trends (the user's wish, 2026-12-18: SPX's low of October 2020 made no downtrend)
  const real = counted(bars, all);
  // After a lower high, a close below the last low is a downtrend at once (the user, 2026-12-17), not a break
  const found = trendOf(bars, real) ?? (real.some((s) => s.tentative) ? trendOf(bars, real.filter((s) => !s.tentative)) : null);
  if (found || !keepBreaks) return found;
  // A break stays until a new trend forms, also once the low (high) that broke it is a swing of its own (TAN, the user
  // 2026-12-17): the trend of the swings before the newest one or two, if a close has broken it since
  for (let k = 1; k <= 2 && real.length - k >= 4; k++) {
    const list = real.slice(0, -k);
    const before = trendOf(bars, list);
    if (!before) continue;
    // The first swing after an uptrend a lower high, or after a downtrend a higher low (the user's wish, 2026-12-17): a
    // consolidation, which lasts until a break or a new trend, also through one swing on the other side
    const next = real[real.length - k];
    const last = list.filter((s) => s.kind === next.kind).at(-1)!.index;
    if (before.kind === 'up' && next.kind === 'high' && bars[next.index].close < bars[last].close) return { kind: 'lowerHigh', base: 'up', swings: [bars[last].time, bars[next.index].time] };
    if (before.kind === 'down' && next.kind === 'low' && bars[next.index].close > bars[last].close) return { kind: 'higherLow', base: 'down', swings: [bars[last].time, bars[next.index].time] };
    if (before.kind !== 'downtrendBreakUp' && before.kind !== 'uptrendBreakDown') return null;
    // Over once the price has closed beyond the trend's last swing on the other side too (a higher high after an uptrend's
    // break): then the swings are only mixed
    const up = before.kind === 'uptrendBreakDown';
    const guard = list.filter((s) => s.kind === (up ? 'low' : 'high')).at(-1)!.index;
    const other = list.filter((s) => s.kind === (up ? 'high' : 'low')).at(-1)!.index;
    const at = breakAt(bars, guard, bars[guard].close, up);
    return breakAt(bars, at, bars[other].close, !up) >= 0 ? null : before;
  }
  return null;
}

/**
 * A fakeout (the user's wish, 2026-12-18): the swing was the first close beyond the swing of its kind before, and the next
 * week closed back. Not when it closed beyond that one earlier and only fell back after a higher close (PKO.WA, June 2023).
 */
function isFakeout(bars: Pick<ColumnBar, 'close'>[], s: SwingPoint, before: SwingPoint | undefined): boolean {
  if (!before) return false;
  const level = bars[before.index].close;
  const past = (x: number) => (s.kind === 'high' ? x > level : x < level);
  const next = bars[s.index + 1];
  if (!next || !past(bars[s.index].close) || past(next.close)) return false;
  return !bars.slice(before.index + 1, s.index).some((b) => past(b.close));
}

/**
 * The first close after bar `after` below `level` (above it with below = false) that is no fakeout (the user's wish,
 * 2026-12-18): the first one counts only if the week after it closed beyond too, or while it is the newest; -1 if none
 */
function breakAt(bars: Pick<ColumnBar, 'close'>[], after: number, level: number, below: boolean): number {
  const past = (i: number) => (below ? bars[i].close < level : bars[i].close > level);
  const found: number[] = [];
  for (let i = after + 1; i < bars.length && found.length < 2; i++) if (past(i)) found.push(i);
  const [first, second] = found;
  if (first === undefined) return -1;
  return first === bars.length - 1 || past(first + 1) ? first : second ?? -1;
}

/** The swings without fakeouts (each judged against the swing of its kind before it, as on the chart) */
function counted(bars: Pick<ColumnBar, 'close'>[], all: SwingPoint[]): SwingPoint[] {
  return all.filter((s, n) => !isFakeout(bars, s, all.slice(0, n).filter((p) => p.kind === s.kind).at(-1)));
}

/**
 * A bull flag (the user's drawing, 2026-12-18): after an uptrend a lower high, then a lower low that was a fakeout (the next
 * week closed back above the swing low before). It lasts while further swings are lower highs and lower lows that are fakeouts
 * too (the user, 2026-12-18), and no close has gone below its last low or above its last high since. A bear flag the other way.
 * It comes before the downtrend that the lower lows would otherwise make.
 */
function flagOf(bars: ColumnBar[], all: SwingPoint[]): WeeklyTrend | null {
  const c = (i: number) => bars[i].close;
  // The newest flag that began with a lower high and a fakeout lower low and goes on to the newest swing
  for (let k = all.length - 4; k >= 2; k--) {
    const [top, low1, high2, low2] = all.slice(k, k + 4);
    const bull = low2.kind === 'low';
    const beyond = (a: number, b: number) => (bull ? c(a) < c(b) : c(a) > c(b));
    /** Closed back beyond the swing of its kind before, the week after */
    const fakeout = (s: SwingPoint, before: SwingPoint) => isFakeout(bars, s, before);
    if (!beyond(high2.index, top.index) || !beyond(low2.index, low1.index) || !fakeout(low2, low1)) continue;
    const before = trendOf(bars, counted(bars, all.slice(0, k + 2)));
    if (!before || before.base !== (bull ? 'up' : 'down') || !(before.kind === before.base || before.kind === (bull ? 'uptrendBreakDown' : 'downtrendBreakUp'))) continue;
    let [high, low] = [high2, low2];
    let going = true;
    for (const s of all.slice(k + 4)) {
      if (s.kind === high.kind) { if (!beyond(s.index, high.index)) { going = false; break; } high = s; }
      else { if (!beyond(s.index, low.index) || !fakeout(s, low)) { going = false; break; } low = s; }
    }
    if (!going) continue;
    const since = bars.slice(Math.max(high.index, low.index) + 1);
    if (since.some((x) => (bull ? x.close < c(low.index) || x.close > c(high.index) : x.close > c(low.index) || x.close < c(high.index)))) continue;
    return { kind: bull ? 'bullFlag' : 'bearFlag', base: bull ? 'up' : 'down', swings: [bars[top.index].time, bars[low.index].time] };
  }
  return null;
}

/** The trend of the swings, or its break by a close beyond the last swing on the other side */
function trendOf(bars: ColumnBar[], list: SwingPoint[]): WeeklyTrend | null {
  const c = (i: number) => bars[i].close;
  const lows = list.filter((s) => s.kind === 'low').map((s) => s.index);
  const highs = list.filter((s) => s.kind === 'high').map((s) => s.index);
  const falling = (l: number[]) => l.every((x, n) => n === 0 || c(x) < c(l[n - 1]));
  const rising = (l: number[]) => l.every((x, n) => n === 0 || c(x) > c(l[n - 1]));
  const [l2, h2] = [lows.slice(-2), highs.slice(-2)];
  if (l2.length < 2 || h2.length < 2) return null;
  let base: 'down' | 'up';
  if (falling(l2) && falling(h2)) base = 'down';
  else if (rising(l2) && rising(h2)) base = 'up';
  else return null;
  // An uptrend begins with a low: low, high, higher low, higher high; a downtrend with a high (the user's rule, 2026-12-18).
  // With a low as the newest swing of an uptrend, the low before its first high must be lower too (and the other way).
  const newest = list.at(-1)!.kind;
  if (base === 'up' && newest === 'low' && !(lows.length >= 3 && rising(lows.slice(-3)))) return null;
  if (base === 'down' && newest === 'high' && !(highs.length >= 3 && falling(highs.slice(-3)))) return null;
  const swings = [...l2, ...h2];
  const time = (l: number[]) => [...new Set(l)].sort((x, y) => x - y).map((i) => bars[i].time);
  const guard = base === 'down' ? h2[1] : l2[1];
  const broken = breakAt(bars, guard, c(guard), base === 'up') >= 0;
  if (broken) return { kind: base === 'down' ? 'downtrendBreakUp' : 'uptrendBreakDown', base, swings: time([guard]) };
  return { kind: base, base, swings: time(swings) };
}

/**
 * All swing highs and lows of the bars, for the chart: what weeklyTrend() is worked out from (prices are closes). trend = the
 * W column's state in the swing's own week (for a fakeout the week after), with that swing and those before it as
 * they turned out, which the chart colours it by.
 * fakeout = it was the first close beyond the swing of its kind before (that one's time and close), and the next week closed
 * back on the other side of it (the user's wish, 2026-12-18; isFakeout()).
 */
export interface Swing {
  time: number; price: number; kind: 'high' | 'low'; tentative?: boolean;
  trend?: TrendKind | null; fakeout?: { time: number; price: number };
}
export function swingsOf(bars: ColumnBar[]): Swing[] {
  const all = closeSwings(bars);
  return all.map((s, n) => {
    const close = bars[s.index].close;
    const before = all.slice(0, n).filter((p) => p.kind === s.kind).at(-1);
    const fake = isFakeout(bars, s, before);
    // The state in the swing's own week, for a fakeout in the week after, which showed it, with the swings as they turned out
    // (the user's wish, 2026-12-18: a higher low marked as one, though that week it wasn't clear yet that it was a low)
    const end = Math.min(s.index + (fake ? 1 : 0), bars.length - 1);
    const known = all.slice(0, n + 1).map((p) => ({ index: p.index, kind: p.kind }));
    const state = weeklyTrend(bars.slice(0, end + 1), true, known)?.kind ?? null;
    // A low isn't marked as a close above the last high, nor a high as one below the last low (the user, 2026-12-18:
    // misleading): grey instead
    const trend = state === (s.kind === 'low' ? 'downtrendBreakUp' : 'uptrendBreakDown') ? null : state;
    return {
      time: bars[s.index].time, price: close, kind: s.kind, ...(s.tentative ? { tentative: true } : {}), trend,
      ...(fake ? { fakeout: { time: bars[before!.index].time, price: bars[before!.index].close } } : {}),
    };
  });
}

// ---------- Gann swing line ----------

/** Closes in a row against the line that turn it (a 2-bar swing chart) */
export const GANN_BARS = 2;
/** A turn of the swing line: its bar, and whether it is a top or a bottom; the last one is the newest extreme, which can still move */
export interface GannPoint { index: number; kind: 'high' | 'low' }

/**
 * Gann's swing line on closes (the user's wish, 2026-12-17, compared with Jason Pizzino's on wicks): it goes up with each
 * higher close and turns down after GANN_BARS closes in a row, each lower than the one before (and the other way). Its tops
 * and bottoms are the highest and lowest closes of each leg. The last point is the extreme of the leg now, not confirmed.
 */
export function gannSwings(closes: number[], bars = GANN_BARS): GannPoint[] {
  if (closes.length < 2) return [];
  const out: GannPoint[] = [];
  let up: boolean | null = null;
  let ext = 0;
  for (let i = 1; i < closes.length; i++) {
    if (up === null) {
      if (closes[i] === closes[0]) continue;
      up = closes[i] > closes[0];
      out.push({ index: 0, kind: up ? 'low' : 'high' });
      ext = i;
      continue;
    }
    if (up ? closes[i] > closes[ext] : closes[i] < closes[ext]) { ext = i; continue; }
    let turned = i - bars >= ext;
    for (let k = 0; k < bars && turned; k++) if (up ? closes[i - k] >= closes[i - k - 1] : closes[i - k] <= closes[i - k - 1]) turned = false;
    if (!turned) continue;
    out.push({ index: ext, kind: up ? 'high' : 'low' });
    up = !up;
    // The new leg's extreme so far
    ext = ext + 1;
    for (let k = ext + 1; k <= i; k++) if (up ? closes[k] > closes[ext] : closes[k] < closes[ext]) ext = k;
  }
  if (up !== null) out.push({ index: ext, kind: up ? 'high' : 'low' });
  return out;
}

/**
 * Gann's trend from the swing line, for each bar: up from a close above the last confirmed top, down from one below the last
 * confirmed bottom, and so until the other happens; null before the first.
 */
export function gannTrend(closes: number[], points = gannSwings(closes)): ('up' | 'down' | null)[] {
  const out: ('up' | 'down' | null)[] = [];
  // Confirmed tops and bottoms: all but the newest extreme
  const known = points.slice(0, -1).map((p) => ({ ...p, at: closes[p.index] }));
  let trend: 'up' | 'down' | null = null;
  let top: number | null = null;
  let bottom: number | null = null;
  let next = 0;
  for (let i = 0; i < closes.length; i++) {
    // A top is known once the line has turned from it: GANN_BARS closes after the next leg begins at the latest
    while (next < known.length && confirmedAt(points, next, closes) <= i) {
      if (known[next].kind === 'high') top = known[next].at;
      else bottom = known[next].at;
      next++;
    }
    if (top !== null && closes[i] > top) trend = 'up';
    else if (bottom !== null && closes[i] < bottom) trend = 'down';
    out.push(trend);
  }
  return out;
}

/** The bar at which the line turned from point n (n + 1 exists): the first bar after it where GANN_BARS closes in a row went the other way */
function confirmedAt(points: GannPoint[], n: number, closes: number[]): number {
  const p = points[n];
  for (let i = p.index + GANN_BARS; i < closes.length; i++) {
    let ok = true;
    for (let k = 0; k < GANN_BARS && ok; k++) if (p.kind === 'high' ? closes[i - k] >= closes[i - k - 1] : closes[i - k] <= closes[i - k - 1]) ok = false;
    if (ok) return i;
  }
  return closes.length;
}

// ---------- Streaks ----------

export type StreakUnit = 'D' | 'W' | 'M';
/** length closes in a row up (dir 1) or down (-1), then `after` closes the other way (1 or 2), if any */
export interface Streak { unit: StreakUnit; dir: 1 | -1; length: number; after?: number }
/** The newest pattern worth telling: 3+ closes in a row, or 1–2 the other way directly after such a row. An unchanged close ends a row. */
export function streakOf(closes: number[], unit: StreakUnit): Streak | null {
  const runs: { dir: number; length: number }[] = [];
  for (let i = closes.length - 1; i > 0; i--) {
    const dir = Math.sign(closes[i] - closes[i - 1]);
    const run = runs.at(-1);
    if (run && run.dir === dir && dir !== 0) { run.length++; continue; }
    if (dir === 0 || runs.length === 2) break;
    runs.push({ dir, length: 1 });
  }
  // The older run is only complete if a close before it went the other way (or there were no more)
  const [now, before] = runs;
  if (!now) return null;
  if (now.length >= 3) return { unit, dir: now.dir as 1 | -1, length: now.length };
  if (before && before.length >= 3 && now.length <= 2) return { unit, dir: before.dir as 1 | -1, length: before.length, after: now.length };
  return null;
}
const UNIT_ORDER: Record<StreakUnit, number> = { M: 0, W: 1, D: 2 };
/** Longest first, the higher timeframe first if as long */
export const sortStreaks = (list: Streak[]) => [...list].sort((a, b) => b.length - a.length || UNIT_ORDER[a.unit] - UNIT_ORDER[b.unit]);
export const streakText = (s: Streak) => (s.after ? `${s.length}/${s.after}${s.unit}` : `${s.length}${s.unit}`);

/**
 * The newest closed day, week and month (keys of periodKey()). eToro's day ends at 17:00 in New York. A week or month of
 * shares is closed once no weekday is left in it; of what trades on weekends, once it has ended.
 */
export function lastClosed(now: number, weekends: boolean, ny: { day: string; minutes: number }): Record<StreakUnit, number> {
  const today = Math.floor(Date.parse(`${ny.day}T00:00:00Z`) / 1000 / DAY);
  const day = ny.minutes >= 17 * 60 ? today : today - 1;
  const weekday = (d: number) => (d + 4) % 7; // 0 = Sunday
  /** No more trading days after `day` in its period */
  const ended = (p: 'W' | 'M') => {
    for (let d = day + 1; periodKey(d, p) === periodKey(day, p); d++) if (weekends || (weekday(d) !== 0 && weekday(d) !== 6)) return false;
    return true;
  };
  return {
    D: day,
    W: periodKey(day, 'W') - (ended('W') ? 0 : 1),
    M: periodKey(day, 'M') - (ended('M') ? 0 : 1),
  };
}

/** eToro dates weeks on Monday, but some after a holiday on Sunday: a day later both are in the right week */
export const weekKey = (time: number) => periodKey(Math.floor(time / DAY) + 1, 'W');

/** Closes of closed periods, oldest first: days of `unit` are merged into weeks or months */
export function closesOf(bars: { time: number; close: number }[], unit: StreakUnit, last: number, weekly = false): number[] {
  const out: number[] = [];
  let key: number | null = null;
  for (const b of bars) {
    const k = weekly ? weekKey(b.time) : periodKey(Math.floor(b.time / DAY), unit);
    if (k > last) break;
    if (k === key) out[out.length - 1] = b.close;
    else out.push(b.close);
    key = k;
  }
  return out;
}

// ---------- Risk class ----------

/** Fewer daily returns than this (about half a year) give no yearly volatility */
export const RISK_MIN_DAYS = 120;
/** Days of the risk estimate's volatility, and the fewest daily returns for it */
export const HALF_YEAR = { days: 182, least: 100 } as const;

/**
 * Annual volatility of the last year's (or span's) closed days in percent: the standard deviation of daily log returns times
 * the root of the returns in a calendar year (trading days differ over the years, so not 252). days = the closed days' bars,
 * lastDay = the newest closed day's number (days since 1970).
 */
export function yearVolatility(days: { time: number; close: number }[], lastDay: number, span = 365, least: number = RISK_MIN_DAYS): { percent: number; days: number } | null {
  const closed = days.filter((d) => Math.floor(d.time / DAY) <= lastDay && d.close > 0);
  const last = closed.at(-1);
  if (!last) return null;
  const list = closed.filter((d) => d.time > last.time - span * DAY);
  const returns = list.slice(1).map((d, i) => Math.log(d.close / list[i].close));
  if (returns.length < least) return null;
  const mean = returns.reduce((a, b) => a + b, 0) / returns.length;
  const variance = returns.reduce((a, r) => a + (r - mean) ** 2, 0) / (returns.length - 1);
  const years = (last.time - list[0].time) / DAY / 365.25;
  return { percent: Math.sqrt(variance * (returns.length / years)) * 100, days: returns.length };
}

/** DEGIRO's own categories, which the user can set by hand in the R column (the user's wish, 2026-12-16) */
export const RISK_CATEGORIES = ['A', 'B', 'C', 'D'] as const;
export type RiskCategory = (typeof RISK_CATEGORIES)[number];
export interface SetCategory { category: RiskCategory; at: number }
/** A set category is shown like the estimate's level: A = 1 … D = 4 */
export const categoryLevel = (c: RiskCategory): 1 | 2 | 3 | 4 => (RISK_CATEGORIES.indexOf(c) + 1) as 1 | 2 | 3 | 4;
/** The categories after setting one (null takes it away, so the estimate shows again) */
export function withCategory(all: Record<string, SetCategory>, asset: string, category: RiskCategory | null, now: number): Record<string, SetCategory> {
  const next = { ...all };
  if (category) next[asset] = { category, at: now };
  else delete next[asset];
  return next;
}

export type CapSize = 'mega' | 'large' | 'mid' | 'small';
/** By the usual limits: $200 bn, $10 bn, $2 bn */
export const capSize = (billions: number): CapSize => (billions >= 200 ? 'mega' : billions >= 10 ? 'large' : billions >= 2 ? 'mid' : 'small');

/**
 * An estimate of DEGIRO's risk category on a scale of 1–4 (1 = its A … 4 = its D) from market cap, the volatility of the last
 * half year (HALF_YEAR) and a loss in the last fiscal year. Fitted to 33 DEGIRO categories of US shares from the user, each
 * measured as of its date (24 of December 2026, 9 from the notes since 2025: ZS D in July 2026 at 65 % yearly but 83 %
 * half-yearly, CLS C in January and D in December 2026). 32 match, Five9 (C) would be D; a window of 1, 3 or 12 months
 * missed 6, 2 and 2. Then SMCI, BE, CRDO and IONQ (D, December 2026) all came out D, and of 45 more current categories (the
 * user's closed positions) 32 exactly, all others one apart, D or not right for 41. Refits on all 81 gained 4 exact at most,
 * none for D, with NVDA on a limit, so these weights stayed. DEGIRO doesn't publish its method.
 */
export const RISK_SCORE = { cap: 0.2, volatility: 2, loss: 0.05, limits: [2.929, 3.157, 3.573] } as const;
export function riskEstimate(capBillions: number, volatilityPercent: number, profitable: boolean): { level: 1 | 2 | 3 | 4; score: number } {
  const score = -RISK_SCORE.cap * Math.log10(capBillions) + RISK_SCORE.volatility * Math.log10(volatilityPercent) + (profitable ? 0 : RISK_SCORE.loss);
  return { level: (1 + RISK_SCORE.limits.filter((l) => score >= l).length) as 1 | 2 | 3 | 4, score };
}

// ---------- Drawdown and targets ----------

/**
 * Shares, funds, coins, commodities and indices of any market (the user's wish, 2026-12-18), not currencies, and not those that
 * rise when markets fall or that decay: short or bear funds, VIX, natural gas. Also MA, W and the chart's swing marks.
 */
export function drawdownAllowed(i: { symbol?: string; name: string; market?: string } | undefined, coin: boolean): boolean {
  if (!i) return false;
  // eToro's "always" are currencies, coins, commodities and indices
  if (!coin && i.market !== 'us' && i.market !== 'stock' && (!i.symbol || isCurrencyPair(i.symbol))) return false;
  return !/\b(bear|short|vix|natural gas)\b/i.test(i.name);
}

/** In percent: from `from` to `price` */
export const percentFrom = (from: number, price: number) => ((price - from) / Math.abs(from)) * 100;

/** The target nearest to the price, in percent from it (above = positive) */
export function nearestTarget(targets: number[], price: number): { price: number; percent: number } | null {
  let best: number | null = null;
  for (const t of targets) if (t > 0 && (best === null || Math.abs(t - price) < Math.abs(best - price))) best = t;
  return best === null ? null : { price: best, percent: percentFrom(price, best) };
}

/** Of the newest day (in UTC seconds) at or before `time` */
export function closeAt(bars: { time: number; close: number }[], time: number): { time: number; price: number } | null {
  let found: { time: number; price: number } | null = null;
  for (const b of bars) {
    if (b.time > time) break;
    found = { time: b.time, price: b.close };
  }
  return found;
}

// ---------- When entries were added ----------

/** An entry of a list as its section's name and its own: section '' = before the first section */
export function addedKeys(items: ListItem[]): string[] {
  let section = '';
  return items.flatMap((i) => {
    if (i.section !== undefined) { section = i.section; return []; }
    return i.symbol || i.tv ? [addedKey(section, i)] : [];
  });
}
export const addedKey = (section: string, i: ListItem) => JSON.stringify([section, i.symbol ?? null, i.tv ?? null]);

// ---------- Earnings ----------

/** time in milliseconds. when = before the regular session, during it or after it (in New York), unknown for a date alone. */
export interface EarningsReport { time: number; when: 'before' | 'during' | 'after' | 'unknown' }
/** past = the newest first. next = the expected day (YYYY-MM-DD), confirmed by the company or estimated. */
export interface Earnings { past: EarningsReport[]; next: { day: string; confirmed: boolean } | null }

/** A figure of a company's XBRL data at the SEC (data.sec.gov companyconcept): start missing for amounts at a moment */
export interface Fact { start?: string; end: string; val: number; form: string; filed: string }
/**
 * A company's net income: of the last 12 months where its quarterly reports allow (months 12, ttm), otherwise of its last
 * fiscal year. from and to are days (UTC), filed the day of the newest filing that it is from.
 */
export interface Profit { net: number; from: string; to: string; ttm: boolean; filed: string; concept: string; currency: string }
/** Shares outstanding, all classes, as a company's latest 10-K or 10-Q states them (end = the day they are of) */
export interface Shares { count: number; end: string }

const REPORTS = /^(10-K|10-Q|20-F|40-F)/;
const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`);
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

/**
 * Net income of the last 12 months from one concept's figures: a fiscal year that ends with the newest figure, or else the year
 * to date plus the fiscal year before it minus the same part of that year (what the quarterly reports give), or else the
 * newest fiscal year (foreign companies report only yearly).
 */
export function trailingProfit(facts: Fact[]): Omit<Profit, 'concept' | 'currency'> | null {
  const spans = new Map<string, Fact & { start: string }>();
  for (const f of facts) {
    if (!f.start || !REPORTS.test(f.form) || !Number.isFinite(f.val)) continue;
    const key = `${f.start}/${f.end}`;
    const was = spans.get(key);
    // Amended figures win
    if (!was || f.filed > was.filed) spans.set(key, f as Fact & { start: string });
  }
  const list = [...spans.values()];
  if (!list.length) return null;
  const days = (f: { start: string; end: string }) => (dayMs(f.end) - dayMs(f.start)) / 86_400_000;
  const isYear = (f: { start: string; end: string }) => days(f) >= 350 && days(f) <= 380;
  const close = (a: number, b: number) => Math.abs(a - b) <= 10 * 86_400_000;
  const last = list.reduce((a, b) => (b.end > a.end ? b : a)).end;
  const ending = list.filter((f) => f.end === last);
  const year = ending.find(isYear);
  if (year) return { net: year.val, from: year.start, to: last, ttm: true, filed: year.filed };
  const sofar = ending.filter((f) => days(f) < 350).sort((a, b) => days(b) - days(a))[0];
  if (sofar) {
    const before = list.find((f) => isYear(f) && close(dayMs(f.end), dayMs(sofar.start) - 86_400_000));
    const same = list.find((f) => close(dayMs(f.end), dayMs(last) - 365 * 86_400_000) && Math.abs(days(f) - days(sofar)) <= 10);
    if (before && same) {
      const filed = [sofar.filed, before.filed, same.filed].sort().at(-1)!;
      return { net: sofar.val + before.val - same.val, from: isoDay(dayMs(same.end) + 86_400_000), to: last, ttm: true, filed };
    }
  }
  const newest = list.filter(isYear).sort((a, b) => a.end.localeCompare(b.end)).at(-1);
  return newest ? { net: newest.val, from: newest.start, to: newest.end, ttm: false, filed: newest.filed } : null;
}

/**
 * A company at the SEC, not a fund or trust: funds have no industry code (SPY is "other", ARKK "investment"), commodity
 * trusts like GLD and IBIT have 6221. Foreign companies (Cameco, 40-F) are "other" with an industry code.
 */
export const operatingCompany = (entityType: unknown, sic: unknown) => entityType !== 'investment' && String(sic ?? '') !== '' && String(sic) !== '6221';

export function sessionPart(time: number): EarningsReport['when'] {
  const ny = newYork(time);
  const end = sessionEnd(Math.floor(Date.parse(`${ny.day}T00:00:00Z`) / 86_400_000));
  if (end === null) return 'after';
  return ny.minutes < 9 * 60 + 30 ? 'before' : ny.minutes < end ? 'during' : 'after';
}

/** The close of the first regular US session after the report has come out, in milliseconds */
export function firstCloseAfter(r: EarningsReport): number {
  const ny = newYork(r.time);
  let day = Math.floor(Date.parse(`${ny.day}T00:00:00Z`) / 86_400_000);
  if (r.when === 'after') day++;
  for (let n = 0; n < 10 && sessionEnd(day) === null; n++) day++;
  // Minutes that New York is behind UTC on that day: 17:00 UTC is 12:00 or 13:00 there
  const behind = 17 * 60 - newYork(day * 86_400_000 + 17 * 3_600_000).minutes;
  return (day * 1440 + (sessionEnd(day) ?? 16 * 60) + behind) * 60_000;
}

// ---------- What the page gets ----------

export interface View { last?: number; previous?: number; undone?: number }
/**
 * Of the tickers of a list, by symbol. The parts for the viewed column (views by asset, added by addedKey(), drawings, orders,
 * opened = last position of the shown account (open ones the page has), alarms, all in milliseconds) come only while it shows.
 */
export interface ColumnsView {
  spxTop: SpxTop | null;
  /** Tickers whose bars (bars) or SEC and Zacks figures (earnings) haven't been read yet by the background work */
  pending?: { bars: string[]; earnings: string[] };
  data: Record<string, ColumnData>;
  earnings: Record<string, Earnings>;
  /** Of US shares: null = not a company (a fund or trust), missing = not known (yet) */
  profits?: Record<string, Profit | null>;
  /** Of US companies that file 10-K and 10-Q (not 20-F or 40-F, whose US shares can be ADRs of several shares) */
  shares?: Record<string, Shares>;
  /** Of US companies: for P/E, PEG, EV/Sales and the revenue's growth in hints */
  figures?: Record<string, Fundamentals>;
  /** DEGIRO's categories that the user set by hand, by asset (assetOf()), with the time they were set */
  categories?: Record<string, SetCategory>;
  targets: Record<string, number[]>;
  views?: { since: number; assets: Record<string, View> };
  added?: { since: number; entries: Record<string, number> };
  drawings?: Record<string, number>;
  orders?: Record<string, number>;
  opened?: Record<string, number>;
  alarms?: Record<string, number>;
}

// ---------- How recently a ticker was viewed ----------

const MS_DAY = 86_400_000;
/** Of the image the user chose: today to up to 12 months ago */
export const RECENCY = [
  { key: 'today', text: 'today', color: '#00897b' },
  { key: 'yesterday', text: 'yesterday', color: '#4caf50' },
  { key: 'two', text: '2 days ago', color: '#ffeb3b' },
  { key: 'week', text: 'earlier this week', color: '#ff9800' },
  { key: 'lastWeek', text: 'last week', color: '#e91e63' },
  { key: 'month', text: 'earlier this month', color: '#9c27b0' },
  { key: 'three', text: 'up to 3 months ago', color: '#673ab7' },
  { key: 'year', text: 'up to 12 months ago', color: '#2962ff' },
] as const;

const localDay = (t: number) => {
  const d = new Date(t);
  return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / MS_DAY);
};
/** Calendar days and weeks (from Monday) of the computer's time zone */
export function recency(time: number | undefined, now: number): (typeof RECENCY)[number] | null {
  if (!time) return null;
  const [day, today] = [localDay(time), localDay(now)];
  const back = today - day;
  const week = (d: number) => Math.floor((d + 3) / 7);
  const [then, at] = [new Date(time), new Date(now)];
  const months = (at.getFullYear() - then.getFullYear()) * 12 + at.getMonth() - then.getMonth() - (at.getDate() < then.getDate() ? 1 : 0);
  const pick = (key: (typeof RECENCY)[number]['key']) => RECENCY.find((r) => r.key === key)!;
  if (back <= 0) return pick('today');
  if (back === 1) return pick('yesterday');
  if (back === 2) return pick('two');
  if (week(day) === week(today)) return pick('week');
  if (week(day) === week(today) - 1) return pick('lastWeek');
  if (then.getFullYear() === at.getFullYear() && then.getMonth() === at.getMonth()) return pick('month');
  if (months < 3) return pick('three');
  if (months < 12) return pick('year');
  return null;
}

/** The newest report, and the close after it if that has passed and the ticker wasn't viewed since */
export function unseenEarnings(e: Earnings | undefined, viewed: number | undefined, now: number): number | null {
  const last = e?.past[0];
  if (!last) return null;
  const close = firstCloseAfter(last);
  // Only of recent reports: older ones are long known
  return close <= now && now - close < 100 * MS_DAY && (viewed ?? 0) < close ? close : null;
}

