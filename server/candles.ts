import { dayGroup } from '../shared/bars';
import type { BaseInterval, Candle, Instrument, Interval } from '../shared/types';
import type { Broker } from './broker';

const DAY = 86400;
const MAX = 1000;
const MONTHS = { OneMonth: 1, ThreeMonths: 3, TwelveMonths: 12 };
const isBase = (i: Interval): i is BaseInterval => i !== 'TwoDays' && i !== 'TwoWeeks' && !(i in MONTHS);
/** 0 = the week of Monday 5 January 1970. The broker's weeks start on Monday, or late on Sunday in UTC. */
export const weekOf = (time: number) => Math.floor((time + DAY / 2 - 4 * DAY) / (7 * DAY));
/** The first day of the month, quarter or year */
const periodStart = (time: number, months: number) => {
  const d = new Date(time * 1000);
  return Date.UTC(d.getUTCFullYear(), Math.floor(d.getUTCMonth() / months) * months) / 1000;
};

/** Joins neighbouring candles with the same key into one. They must be sorted by time. */
export function join(candles: Candle[], key: (c: Candle) => number, time = (first: Candle, _key: number) => first.time): Candle[] {
  const out: Candle[] = [];
  let current: number | null = null;
  for (const c of candles) {
    const k = key(c);
    const last = out[out.length - 1];
    if (k !== current) {
      out.push({ ...c, time: time(c, k) });
      current = k;
      continue;
    }
    last.high = Math.max(last.high, c.high);
    last.low = Math.min(last.low, c.low);
    last.close = c.close;
    if (c.volume) last.volume = (last.volume ?? 0) + c.volume;
  }
  return out;
}

/** Quarters and years from months */
export const fromMonths = (months: Candle[], interval: 'ThreeMonths' | 'TwelveMonths') => join(months, (c) => periodStart(c.time, MONTHS[interval]), (_, start) => start);

/**
 * The broker has no candles of 2 days, 2 weeks and 1, 3 and 12 months, so they are put together from shorter ones.
 * The groups depend only on the date: the newest 10 candles are the same whether 10 or 1000 are asked for.
 */
export async function loadCandles(broker: Pick<Broker, 'candles'>, instrument: Instrument, interval: Interval, count: number): Promise<Candle[]> {
  if (isBase(interval)) return broker.candles(instrument, interval, count);

  const load = async (base: BaseInterval, wanted: number) => {
    const n = Math.min(MAX, wanted);
    const candles = await broker.candles(instrument, base, n);
    // The broker may leave out a few candles, so slightly too few doesn't mean that the history starts here
    return { candles, complete: candles.length < n * 0.9 };
  };
  /** The first group may lack candles from before the oldest one loaded */
  const whole = (groups: Candle[], complete: boolean) => (complete ? groups : groups.slice(1));

  if (interval === 'TwoWeeks') {
    const { candles, complete } = await load('OneWeek', count * 2 + 4);
    return whole(join(candles, (c) => Math.floor(weekOf(c.time) / 2)), complete).slice(-count);
  }
  if (interval === 'TwoDays') {
    const { candles, complete } = await load('OneDay', count * 2 + 14);
    const weekday = (c: Candle) => (Math.floor(c.time / DAY) + 3) % 7; // 0 = Monday
    const newest = candles[candles.length - 1]?.time ?? 0;
    const weekends = candles.some((c) => weekday(c) === 5 && c.time > newest - 14 * DAY);
    return whole(join(candles, (c) => dayGroup(c.time, weekends)), complete).slice(-count);
  }
  const size = MONTHS[interval as keyof typeof MONTHS];
  const days = await load('OneDay', (count + 1) * size * 31);
  const months = whole(join(days.candles, (c) => periodStart(c.time, size), (_, start) => start), days.complete);
  if (months.length >= count || days.complete || !months.length) return months.slice(-count);
  // Days reach back about four years. Before that, a week counts for the month, quarter or year its Thursday is in.
  const weeks = await load('OneWeek', MAX);
  const older = whole(join(weeks.candles, (c) => periodStart(c.time + 3.5 * DAY, size), (_, start) => start), weeks.complete).filter((m) => m.time < months[0].time);
  return [...older, ...months].slice(-count);
}
