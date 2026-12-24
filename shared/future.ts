import { barAt, dayGroup } from './bars';
import { newYork, sessionEnd } from './sessions';
import { INTERVALS, type Candle, type Interval } from './types';

// When the bars after the newest one will begin, for the date label there. The chart library only knows the times of bars.

const DAY = 86_400;
const WEEK = 7 * DAY;
/** Less than this of short bars doesn't show the trading week */
const SPAN = 8 * DAY;
/** Trading weeks that are compared */
const WEEKS = 3;
const MAX_AHEAD = 5000;
/** Longer than any break in trading, then it gives up */
const MAX_CLOSED = 14 * DAY;

/** Whether a week must be known from hourly bars, as 1000 bars of minutes are only some hours */
export const needsHours = (candles: Candle[], interval: Interval) =>
  INTERVALS[interval].seconds < 3600 && candles.length > 0 && candles[candles.length - 1].time - candles[0].time < SPAN;

/**
 * The n-th bar after the newest (1 = the next). Figures of weeks and months follow their own rhythm, everything else the
 * times at which it traded in the last three weeks. us = a US share, which also has the exchange's holidays.
 */
export function futureTimes(candles: Candle[], interval: Interval, { us = false, hours = [] }: { us?: boolean; hours?: Candle[] } = {}): (n: number) => number | null {
  const last = candles.at(-1)?.time;
  if (last === undefined) return () => null;
  const seconds = INTERVALS[interval].seconds;
  const recent = candles.slice(-12);
  const gaps = recent.slice(1).map((c, i) => c.time - recent[i].time).sort((a, b) => a - b);
  const gap = Math.max(gaps[Math.floor(gaps.length / 2)] ?? 0, seconds);
  // Weeks, months and longer, also figures published that often on shorter bars
  if (gap >= 26 * DAY) {
    const months = Math.max(1, Math.round(gap / (30.44 * DAY)));
    const d = new Date(last * 1000);
    return (n) => {
      const first = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n * months, 1, d.getUTCHours(), d.getUTCMinutes()));
      const days = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
      return first.setUTCDate(Math.min(d.getUTCDate(), days)) / 1000;
    };
  }
  if (gap >= 6 * DAY) return (n) => last + n * Math.max(1, Math.round(gap / WEEK)) * WEEK;

  const short = seconds < DAY;
  const [seen, length] = hours.length && needsHours(candles, interval) ? [hours, 3600] : [candles, seconds];
  const newest = seen[seen.length - 1].time;
  // Not just midnight, which some markets' Friday reaches
  const weekends = seen.slice(-1000).some((c) => {
    if (c.time < newest - 3 * WEEK) return false;
    const d = new Date(c.time * 1000);
    return d.getUTCDay() % 6 === 0 && (!short || (d.getUTCHours() >= 6 && d.getUTCHours() < 20));
  });
  const holiday = (time: number) => {
    if (weekends) return false;
    if (us) {
      if (!short) return sessionEnd(Math.floor(time / DAY)) === null;
      // A trading day of US shares begins at 20:00 the evening before in New York, which can be within a bar
      const closed = (at: number) => sessionEnd(Date.parse(newYork((at + 4 * 3600) * 1000).day) / 1000 / DAY) === null;
      return closed(time) && closed(time + seconds - 60);
    }
    const d = new Date(time * 1000);
    return ['0-1', '11-25'].includes(`${d.getUTCMonth()}-${d.getUTCDate()}`);
  };
  const trades = (time: number) => {
    let [yes, known] = [0, 0];
    for (let k = Math.max(1, Math.ceil((time - newest) / WEEK)); known < WEEKS; k++) {
      let then = time - k * WEEK;
      // Hours keep their local time when summer time begins or ends
      if (short) then += (new Date(then * 1000).getTimezoneOffset() - new Date(time * 1000).getTimezoneOffset()) * 60;
      if (then > newest) continue;
      if (then < seen[0].time) break;
      known++;
      const bar = seen[barAt(seen, then)].time;
      if (then - bar < length) yes++;
    }
    // Nothing known: weekdays
    return known ? yes * 2 >= known : weekends || new Date(time * 1000).getUTCDay() % 6 !== 0;
  };

  const found: number[] = [];
  let [time, group] = [last, dayGroup(last, weekends)];
  return (n) => {
    if (n < 1 || n > MAX_AHEAD) return null;
    while (found.length < n) {
      const before = time;
      for (;;) {
        time += short ? seconds : DAY;
        if (time - before > MAX_CLOSED) {
          time = before;
          return null;
        }
        if (interval === 'TwoDays') {
          if (holiday(time)) continue;
          // Pairs of days, as the service joins them
          if (!weekends && new Date(time * 1000).getUTCDay() % 6 === 0) continue;
          const next = dayGroup(time, weekends);
          if (next === group) continue;
          group = next;
        } else if (!trades(time) || holiday(time)) continue;
        found.push(time);
        break;
      }
    }
    return found[n - 1];
  };
}
