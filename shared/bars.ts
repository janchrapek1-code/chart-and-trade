import { decimalsOf } from './geometry';
import { INTERVALS, type Candle, type Interval } from './types';

const DAY = 86_400;

/** Average candles: easier to see a trend, but their prices were never traded */
export function heikinAshi(candles: Candle[]): Candle[] {
  let [open, close] = [0, 0];
  return candles.map((c, i) => {
    const next = (c.open + c.high + c.low + c.close) / 4;
    open = i ? (open + close) / 2 : (c.open + c.close) / 2;
    close = next;
    return { ...c, open, close, high: Math.max(c.high, open, close), low: Math.min(c.low, open, close) };
  });
}

/** time = when the share began to trade without the dividend (start of that day, UTC seconds); factor = what prices before it are multiplied by */
export interface Dividend { time: number; factor: number }

/** Prices as if every dividend had been put back into the share, as on TradingView with ADJ. Bars that end after a dividend count as after it. */
export function withoutDividends(candles: Candle[], dividends: Dividend[], seconds: number): Candle[] {
  const list = [...dividends].sort((a, b) => b.time - a.time);
  if (!list.length) return candles;
  let [at, factor] = [0, 1];
  // As many decimals as the prices have themselves
  const f = 10 ** decimalsOf(candles.map((c) => c.close));
  const to = (n: number) => Math.round(n * factor * f) / f;
  const out = [...candles];
  for (let i = out.length - 1; i >= 0; i--) {
    const c = out[i];
    const end = c.time + seconds;
    while (at < list.length && end <= list[at].time) factor *= list[at++].factor;
    if (factor !== 1) out[i] = { ...c, open: to(c.open), high: to(c.high), low: to(c.low), close: to(c.close) };
  }
  return out;
}

/** The highest price up to and including each bar. older = longer bars that reach further back. */
export function peaks(candles: Candle[], older: Candle[] = [], olderSeconds = 7 * DAY): number[] {
  const first = candles[0]?.time ?? 0;
  let top = older.reduce((n, c) => (c.time + olderSeconds <= first ? Math.max(n, c.high) : n), -Infinity);
  return candles.map((c) => (top = Math.max(top, c.high)));
}

export const isWeekend = (time: number) => new Date(time * 1000).getUTCDay() % 6 === 0;

const DATE: Intl.DateTimeFormatOptions = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' };
/** Days and longer bars are named after their date in UTC, shorter ones after the local time */
const isDaily = (interval: Interval) => INTERVALS[interval].seconds >= DAY;

/** The day of the week and the date; of weeks, the first and the last date without their days of the week (the user's wish); of quarters, the first and the last month */
export function dateLabel(time: number, interval: Interval): string {
  const d = new Date(time * 1000);
  if (!isDaily(interval)) return `${d.toLocaleDateString('en-GB', DATE)}, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
  const utc = (t: number, o: Intl.DateTimeFormatOptions) => new Date(t * 1000).toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });
  if (interval === 'OneMonth') return utc(time, { month: 'long', year: 'numeric' });
  if (interval === 'TwelveMonths') return utc(time, { year: 'numeric' });
  if (interval === 'ThreeMonths') return `${utc(time, { month: 'short' })} – ${utc(time + 70 * DAY, { month: 'short', year: 'numeric' })}`;
  if (interval !== 'OneWeek' && interval !== 'TwoWeeks') return utc(time, DATE);
  // Some weeks begin late on Sunday in UTC
  const start = time + (d.getUTCDay() === 0 ? DAY : 0);
  const end = start + (interval === 'OneWeek' ? 4 : 11) * DAY;
  return `${utc(start, { day: 'numeric', month: 'short', ...(utc(start, { year: 'numeric' }) === utc(end, { year: 'numeric' }) ? {} : { year: 'numeric' }) })} – ${utc(end, { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

/** On the first Friday of a month the US jobs report comes out. Only for bars that aren't longer than a day. */
export function isFirstFriday(time: number, interval: Interval): boolean {
  if (INTERVALS[interval].seconds > DAY) return false;
  const d = new Date(time * 1000);
  const [weekday, day] = isDaily(interval) ? [d.getUTCDay(), d.getUTCDate()] : [d.getDay(), d.getDate()];
  return weekday === 5 && day <= 7;
}

/**
 * The closes of another ticker beside these bars, null where it has none. Its newest bar counts until the next one, also
 * over a weekend on which only the other is traded.
 */
export function closesBeside(bars: Candle[], other: Candle[], seconds: number): (number | null)[] {
  let j = -1;
  const until = Math.max(3 * seconds, 5 * DAY);
  return bars.map((b) => {
    // Weeks of different markets can start some hours apart
    while (j + 1 < other.length && other[j + 1].time <= b.time + (seconds >= DAY ? seconds / 2 : 0)) j++;
    return j >= 0 && b.time - other[j].time < until ? other[j].close : null;
  });
}

/** Which bar of two days a day is in. Without weekends, Friday and Monday are neighbours. */
export function dayGroup(time: number, weekends: boolean) {
  const weekday = (Math.floor(time / DAY) + 3) % 7; // 0 = Monday
  return Math.floor((weekends ? Math.floor(time / DAY) : Math.floor((time / DAY + 3) / 7) * 5 + Math.min(4, weekday)) / 2);
}

/** Where the bar of this time is, or the one before it: 0 if all are later */
export function barAt(candles: Candle[], time: number): number {
  let [lo, hi] = [0, candles.length - 1];
  while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (candles[mid].time <= time) lo = mid; else hi = mid - 1; }
  return Math.max(0, lo);
}
