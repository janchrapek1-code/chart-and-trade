import type { Candle } from '../shared/types';

const DAY = 86400;
/** Months of delivery in the names of futures */
const CODES = 'FGHJKMNQUVXZ';
const date = (year: number, month: number, day: number) => Date.UTC(year, month, day) / 1000;

/** On which the exchange is closed, as far as they can be in the last days of a month: Memorial Day and Thanksgiving */
function holiday(time: number) {
  const d = new Date(time * 1000);
  const [month, day, weekday] = [d.getUTCMonth(), d.getUTCDate(), d.getUTCDay()];
  return (month === 4 && weekday === 1 && day > 24) || (month === 10 && weekday === 4 && day > 21 && day < 29);
}

/** A gas future ends on the third last working day before its month of delivery */
export function expiry(year: number, month: number): number {
  let time = date(year, month + 1, 1);
  for (let left = 3; left;) {
    time -= DAY;
    if (![0, 6].includes(new Date(time * 1000).getUTCDay()) && !holiday(time)) left--;
  }
  return time;
}

/** The future that ends next: its name at Yahoo, its last day and that of the one before */
export function frontGas(now: number): { yahoo: string; start: number; end: number } {
  const today = Math.floor(now / 1000 / DAY) * DAY;
  const d = new Date(now);
  let [year, month] = [d.getUTCFullYear(), d.getUTCMonth()];
  if (expiry(year, month) < today) month++;
  const delivery = new Date(Date.UTC(year, month + 1, 1));
  return { yahoo: `NG${CODES[delivery.getUTCMonth()]}${String(delivery.getUTCFullYear()).slice(2)}.NYM`, start: expiry(year, month - 1), end: expiry(year, month) };
}

/** From the last day of one future to that of the next. gap = how much dearer the new one was. */
export interface Roll { start: number; end: number; gap: number }

/**
 * days = of the front future, as Yahoo joins them: the old one up to its last day. own = days of the present one.
 * Only where the new future was dearer: when the old one jumps before its end, as in January 2026 (7.46 and 3.73), the spot prices of brokers don't follow it.
 */
export function rolls(days: Candle[], own: Candle[], now: number): Roll[] {
  const front = frontGas(now);
  const found: Roll[] = [];
  for (let at = new Date((days[0]?.time ?? front.start) * 1000), y = at.getUTCFullYear(), m = at.getUTCMonth(); expiry(y, m) <= front.start; m++) {
    const start = expiry(y, m);
    const i = days.findIndex((d) => d.time > start);
    const [last, next] = [days[i - 1], days[i]];
    const same = start === front.start ? own.find((d) => d.time === last?.time)?.close : undefined;
    // Of the present future the price on the same day is known, of those before only the next day's first one
    const gap = last && next ? (same ?? next.open) - last.close : 0;
    found.push({ start, end: expiry(y, m + 1), gap: Math.max(0, gap) });
  }
  return found;
}

/** What the spot price is below the future on that day: all of the gap at first, nothing at its end */
export function below(list: Roll[], time: number): number {
  const day = Math.floor(time / DAY) * DAY;
  const roll = list.find((r) => day > r.start && day <= r.end);
  return roll ? (roll.gap * (roll.end - day)) / (roll.end - roll.start) : 0;
}

/** As the future is quoted */
export const exact = (n: number) => Number(n.toFixed(3));
const lower = (c: Candle, by: number): Candle => ({ ...c, open: exact(c.open - by), high: exact(c.high - by), low: exact(c.low - by), close: exact(c.close - by) });

export const spotDays = (days: Candle[], list: Roll[]) => days.map((d) => lower(d, below(list, d.time)));

/**
 * Hours and shorter. In the last days of a future Yahoo already has the next one in these, sometimes changing back and forth,
 * even within a bar. It shows as jumps about as large as the gap; gaps under 3 % are left, as prices move that much by themselves.
 */
export function spotHours(bars: Candle[], days: Candle[], list: Roll[]): Candle[] {
  let early = false;
  return bars.map((b, i) => {
    const roll = list.find((r) => b.time >= r.start - 8 * DAY && b.time < r.start + DAY && r.gap > b.close * 0.03);
    const by = below(list, b.time);
    if (!roll) { early = false; return lower(b, by); }
    const step = (move: number) => { if (Math.abs(move) > roll.gap / 2) early = move > 0; return by + (early ? roll.gap : 0); };
    // The bars may begin after the change
    const before = i ? bars[i - 1].close : days.find((d) => d.time === Math.floor(b.time / DAY) * DAY)?.close ?? b.open;
    const [atOpen, atClose] = [step(b.open - before), step(b.close - b.open)];
    if (atOpen === atClose) return lower(b, atOpen);
    // Highs and lows can be of either future
    const [open, close] = [exact(b.open - atOpen), exact(b.close - atClose)];
    return { ...b, open, close, high: Math.max(open, close), low: Math.min(open, close) };
  });
}
