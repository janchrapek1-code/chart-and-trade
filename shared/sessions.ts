// When US shares trade in regular hours (NYSE and Nasdaq), and what of the chart is outside them.

const clock = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' });
let clockCache: { minute: number; value: { day: string; minutes: number; weekend: boolean } } | null = null;
/** Date and minutes since midnight in New York */
export function newYork(now: number) {
  const minute = Math.floor(now / 60_000);
  if (clockCache?.minute !== minute) {
    const p = Object.fromEntries(clock.formatToParts(now).map((x) => [x.type, x.value]));
    clockCache = { minute, value: { day: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute), weekend: /^S/.test(p.weekday) } };
  }
  return clockCache.value;
}

const DAY = 86_400;
const [PRE, OPEN, CLOSE, EARLY_CLOSE, NIGHT] = [4 * 60, 9 * 60 + 30, 16 * 60, 13 * 60, 20 * 60];
export const SESSION_OPEN = OPEN;
/**
 * US indices, which eToro has only around the clock, by their cash index at Yahoo. Their days are eToro's prices of the regular
 * session (sessionDays()), the user's wish of 2026-12-19; Yahoo's cash indices are tickers of their own (SPX.YF etc.).
 */
export const CASH_INDICES: Record<string, string> = { SPX500: '^GSPC', NSDQ100: '^NDX', DJ30: '^DJI', RTY: '^RUT' };
/** Closed for a day of mourning */
const SPECIAL = ['2018-12-05', '2025-01-09'];

/** Easter Sunday, as days since 1970 (Butcher's method) */
function easter(y: number) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return Date.UTC(y, Math.floor(n / 31) - 1, (n % 31) + 1) / 1000 / DAY;
}

const years = new Map<number, { closed: Set<number>; early: Set<number> }>();
/** The exchanges' holidays and half days, as days since 1970 */
function calendar(year: number) {
  const known = years.get(year);
  if (known) return known;
  const date = (month: number, day: number) => Date.UTC(year, month - 1, day) / 1000 / DAY;
  const weekday = (d: number) => (d + 4) % 7; // 0 = Sunday
  const nth = (month: number, wanted: number, n: number) => date(month, 1) + ((wanted - weekday(date(month, 1)) + 7) % 7) + (n - 1) * 7;
  const observed = (d: number) => d + (weekday(d) === 0 ? 1 : weekday(d) === 6 ? -1 : 0);
  const [newYear, thanksgiving, independence, christmas] = [date(1, 1), nth(11, 4, 4), date(7, 4), date(12, 25)];
  const value = {
    closed: new Set([
      // On a Saturday it isn't observed
      weekday(newYear) === 6 ? newYear : observed(newYear), nth(1, 1, 3), nth(2, 1, 3), easter(year) - 2,
      date(5, 31) - ((weekday(date(5, 31)) + 6) % 7), ...(year >= 2022 ? [observed(date(6, 19))] : []), observed(independence), nth(9, 1, 1), thanksgiving, observed(christmas),
      ...SPECIAL.filter((d) => d.startsWith(`${year}-`)).map((d) => Date.parse(d) / 1000 / DAY),
    ]),
    early: new Set([
      thanksgiving + 1,
      ...(weekday(independence) >= 2 && weekday(independence) <= 5 ? [independence - 1] : []),
      ...(weekday(christmas) >= 2 && weekday(christmas) <= 5 ? [christmas - 1] : []),
    ]),
  };
  years.set(year, value);
  return value;
}

/** Minutes after midnight at which the session of that day (since 1970) ends. null = there is none. */
export function sessionEnd(day: number): number | null {
  if ([0, 6].includes((day + 4) % 7)) return null;
  const { closed, early } = calendar(new Date(day * DAY * 1000).getUTCFullYear());
  return closed.has(day) ? null : early.has(day) ? EARLY_CLOSE : CLOSE;
}

const offsets = new Map<number, number>();
/** Seconds that New York is behind UTC then. It changes on Sunday nights, when shares don't trade. */
function behind(time: number) {
  const day = Math.floor(time / DAY);
  // 17:00 UTC is 12:00 or 13:00 there
  if (!offsets.has(day)) offsets.set(day, (17 * 60 - newYork((day * DAY + 17 * 3600) * 1000).minutes) * 60);
  return offsets.get(day)!;
}

/** Outside regular hours: the day of the next session, since 1970, and whether a weekend is before it. null = regular hours. */
export function sessionBreak(now: number): { next: number; weekend: boolean } | null {
  const ny = newYork(now);
  const today = Date.parse(ny.day) / 1000 / DAY;
  const end = sessionEnd(today);
  if (end !== null && ny.minutes >= OPEN && ny.minutes < end) return null;
  let from = end !== null && ny.minutes >= end ? today : today - 1;
  while (sessionEnd(from) === null) from--;
  let next = from + 1;
  while (sessionEnd(next) === null) next++;
  let weekend = false;
  for (let day = from + 1; day < next; day++) if ((day + 4) % 7 === 6) weekend = true;
  return { next, weekend };
}

export type Extended = 'pre' | 'post' | 'night';
/** null = regular hours. night = overnight, weekends and holidays. */
export function extendedAt(time: number): Extended | null {
  const local = time - behind(time);
  const day = Math.floor(local / DAY);
  const minutes = Math.floor((local - day * DAY) / 60);
  const end = sessionEnd(day);
  if (end === null || minutes < PRE) return 'night';
  if (minutes < OPEN) return 'pre';
  if (minutes < end) return null;
  // On half days trading after hours ends at 17:00
  return minutes < (end === EARLY_CLOSE ? 17 * 60 : NIGHT) ? 'post' : 'night';
}

export interface Shade { kind: Extended; from: number; to: number }
/** The parts of the chart outside regular hours, in bars: bar i reaches from i - 0.5 to i + 0.5 */
export function extendedParts(times: number[], seconds: number): Shade[] {
  const out: Shade[] = [];
  // The boundaries are at half and whole hours
  const step = Math.min(seconds, 1800);
  times.forEach((time, i) => {
    for (let at = 0; at < seconds; at += step) {
      const kind = extendedAt(time + at);
      if (!kind) continue;
      const [from, to] = [i - 0.5 + at / seconds, i - 0.5 + (at + step) / seconds];
      const last = out.at(-1);
      if (last?.kind === kind && Math.abs(last.to - from) < 1e-6) last.to = to;
      else out.push({ kind, from, to });
    }
  });
  return out;
}

/** Whether a day's session has begun by then. A day without one never does. */
/**
 * Today's bar of the 24/5 hours (the user's wish, 2026-12-19: days and longer show the extended hours only of today), from New
 * York's midnight, on a trading day from the pre-market. Dated like the broker's days, midnight UTC of the date.
 */
export function todaysBar(hours: { time: number; open: number; high: number; low: number; close: number; volume?: number }[], now: number) {
  const day = Date.parse(newYork(now).day) / 1000 / DAY;
  const from = sessionEnd(day) === null ? 0 : PRE;
  const own = hours.filter((h) => {
    const local = h.time - behind(h.time);
    return Math.floor(local / DAY) === day && local - day * DAY >= from * 60;
  });
  if (!own.length) return null;
  return {
    time: day * DAY, open: own[0].open, high: Math.max(...own.map((h) => h.high)), low: Math.min(...own.map((h) => h.low)), close: own.at(-1)!.close,
    ...(own.some((h) => h.volume) ? { volume: own.reduce((s, h) => s + (h.volume ?? 0), 0) } : {}),
  };
}

/**
 * Days of the regular session (9:30 to 16:00 New York, 13:00 on half days, none on holidays) made of bars of half an hour or less
 * around the clock, dated like the broker's days (midnight UTC of the date). Only whole days: the first may have begun before the bars.
 */
export function sessionDays(bars: { time: number; open: number; high: number; low: number; close: number; volume?: number }[]) {
  const days = new Map<number, typeof bars>();
  for (const b of bars) {
    const local = b.time - behind(b.time);
    const day = Math.floor(local / DAY);
    const end = sessionEnd(day);
    const minute = (local - day * DAY) / 60;
    if (end === null || minute < OPEN || minute >= end) continue;
    days.set(day, [...days.get(day) ?? [], b]);
  }
  const out = [...days].map(([day, own]) => ({
    time: day * DAY, open: own[0].open, high: Math.max(...own.map((h) => h.high)), low: Math.min(...own.map((h) => h.low)), close: own.at(-1)!.close,
    ...(own.some((h) => h.volume) ? { volume: own.reduce((s, h) => s + (h.volume ?? 0), 0) } : {}),
  }));
  // The first day can lack its open
  if (!bars.length || !out.length) return out;
  const first = bars[0].time - behind(bars[0].time);
  const firstDay = Math.floor(first / DAY);
  return firstDay * DAY === out[0].time && (first - firstDay * DAY) / 60 > OPEN ? out.slice(1) : out;
}

export function sessionBegun(day: number, now: number) {
  if (sessionEnd(day) === null) return false;
  const ny = newYork(now);
  const today = Date.parse(ny.day) / 1000 / DAY;
  return day < today || (day === today && ny.minutes >= OPEN);
}
