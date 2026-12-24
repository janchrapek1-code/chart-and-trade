import type { Candle } from '../shared/types';

const DAY = 86400;
const CODES = 'FGHJKMNQUVXZ';

/** The fed funds future of this month and when the month began. It ends with the month, at 100 less the month's average rate. */
export function frontFunds(now: number): { yahoo: string; start: number } {
  const d = new Date(now);
  return { yahoo: `ZQ${CODES[d.getUTCMonth()]}${String(d.getUTCFullYear()).slice(2)}.CBT`, start: Date.UTC(d.getUTCFullYear(), d.getUTCMonth()) / 1000 };
}

/**
 * Yahoo's joined future has each month's own future in finished days, but its newest prices and shorter bars can be those of a later one.
 * So this month is taken from its own future, and older short bars must be near that day's close (days = joined).
 */
export function fundsBars(joined: Candle[], own: Candle[], start: number, days?: Candle[]): Candle[] {
  const closes = days && new Map(days.map((d) => [Math.floor(d.time / DAY), d.close]));
  const right = (b: Candle) => !closes || Math.abs((closes.get(Math.floor(b.time / DAY)) ?? NaN) - b.close) < 0.06;
  return [...joined.filter((b) => b.time < start && right(b)), ...own.filter((b) => b.time >= start)];
}
