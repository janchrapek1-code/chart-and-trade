import { asFeature } from './requestLog';
import { dayNumber, periodKey, PERIOD_KEYS } from '../shared/watchlist';
import { hasStopped } from '../shared/external';
import { SESSION_OPEN, newYork, sessionBegun } from '../shared/sessions';
import type { Candle, ChangePeriod, Instrument, PeriodStart } from '../shared/types';
import { BrokerError, type Closing } from './broker';
import type { Store } from './store';

const DAY = 86_400;
/** Enough for the close before the year */
const DAYS_WANTED = 400;
/** Of eToro's 120 requests a minute so many stay for what the user does */
export const RESERVE = 50;
/** So long after the open a US share's bar of the day can just be late. Later it has no trades, as while it is halted. */
const LATE_MINUTES = 30;
/**
 * A price this far from the kept ones can be a split, the only thing that changes eToro's finished bars (its closes aren't
 * adjusted for dividends: measured 2026-12-16 on 8 US shares and funds). A real move that far costs a request now and then.
 */
const SPLIT = 1.2;
/** So many days after such a jump they are read again: eToro can adjust older bars later */
const UNSETTLED_DAYS = 10;
const jumped = (a: number, b: number) => a > 0 && b > 0 && Math.max(a / b, b / a) > SPLIT;

/** Period, close before it, first price */
type Start = [key: number, before: number | null, open: number];
/** mark = for when they were loaded. Of each period the newest two, as Last can still be of the one before. */
export interface Starts { mark: string; newest: number; starts: Record<ChangePeriod, Start[]>; /** A jump like a split's is among the newest bars */ unsettled?: true }

/** The US session that began last, as days since 1970 */
export function lastSession(now: number): number {
  let day = dayNumber(newYork(now).day);
  for (let i = 0; i < 15 && !sessionBegun(day, now); i++) day--;
  return day;
}

/** us = bars without a session yet (overnight, holidays) don't count */
export function startsOf(bars: Candle[], us: boolean, now: number): Omit<Starts, 'mark'> | null {
  const list = us ? bars.filter((c) => sessionBegun(Math.floor(c.time / DAY), now)) : bars;
  if (!list.length) return null;
  const days = list.map((c) => Math.floor(c.time / DAY));
  const starts = Object.fromEntries(PERIOD_KEYS.map((p) => {
    const keys = days.map((d) => periodKey(d, p));
    const found: Start[] = [];
    for (let i = list.length - 1; i >= 0 && found.length < 2; i--) {
      if (i && keys[i - 1] === keys[i]) continue;
      found.push([keys[i], i ? list[i - 1].close : null, list[i].open]);
    }
    return [p, found];
  })) as Starts['starts'];
  const recent = list.slice(-UNSETTLED_DAYS);
  const unsettled = recent.some((c, n) => n > 0 && jumped(recent[n - 1].close, c.close));
  return { newest: days.at(-1)!, starts, ...(unsettled && { unsettled }) };
}

/**
 * Where the day, week, month and year of the watchlist's change began. eToro has closes of weeks and months in one request, but no
 * opening prices and nothing of the year, so each ticker's daily bars are read (the chart's, so that the colours are the same):
 * one ticker after another, only while enough requests are left. They are kept (also over restarts) and read again only if the
 * period that is shown has begun since: a day's each day, a week's once a week, a year's once a year (the user's wish, 2026-12-16).
 */
export class Periods {
  private known: Map<string, Starts>;
  private queue = new Map<string, Instrument>();
  private retry = new Map<string, number>();
  /** Of the last quote: the day that the periods must have, and the price */
  private quoted = new Map<string, { day: number; price?: number; stopped: boolean }>();
  private running = false;
  private stopped = false;

  constructor(private store: Store, private deps: {
    bars: (i: Instrument, count: number) => Promise<Candle[]>;
    closing: (i: Instrument) => Closing | undefined;
    outside: (symbol: string) => boolean;
    spare: () => number;
    /** Gets the daily bars that were read, for the watchlist's columns */
    days?: (i: Instrument, bars: Candle[]) => void;
    now?: () => number;
    pauseMs?: number;
  }) {
    this.known = store.barStarts();
  }
  private now = () => this.deps.now?.() ?? Date.now();

  private mark(i: Instrument): string {
    const now = this.now();
    if (this.deps.outside(i.symbol)) return `hour ${Math.floor(now / 3_600_000)}`;
    if (i.market === 'us') {
      const { day, minutes } = newYork(now);
      const session = lastSession(now);
      // In its first minutes eToro can still lack the session's opening price
      return `session ${session}${session === dayNumber(day) && minutes < SESSION_OPEN + 10 ? ' opening' : ''}`;
    }
    return `day ${Math.floor(now / 1000 / DAY)} ${this.deps.closing(i)?.date ?? ''}`;
  }

  /** Whether the bars must be read (again) for this period's close before and first price, which don't change while it runs */
  private lacks(i: Instrument, period: ChangePeriod): boolean {
    const known = this.known.get(i.symbol);
    if (!known) return true;
    if (known.mark === this.mark(i)) return false;
    const quote = this.quoted.get(i.symbol);
    // eToro still lists what has no new prices: no new bars either
    if (quote?.stopped) return false;
    // The day's are those of the newest bar. Read in a session's first minutes, the first price can still be another.
    if (period === 'D' || known.unsettled || known.mark.endsWith(' opening')) return true;
    // Outside prices come some seconds after a start: the period is judged by them
    if (!quote) return false;
    const key = periodKey(quote.day, period);
    if (!known.starts[period].some(([k]) => k === key)) return true;
    const close = known.starts.D[0]?.[1];
    return !!close && !!quote.price && jumped(close, quote.price);
  }

  /** The first in `list` are read first. period = the one that is shown. */
  want(list: Instrument[], period: ChangePeriod = 'D') {
    const now = this.now();
    const next = new Map<string, Instrument>();
    for (const i of list) if ((this.retry.get(i.symbol) ?? 0) <= now && this.lacks(i, period)) next.set(i.symbol, i);
    // Other lists' stay queued, not this one's that another period needed
    const asked = new Set(list.map((i) => i.symbol));
    for (const [symbol, i] of this.queue) if (!asked.has(symbol)) next.set(symbol, i);
    this.queue = next;
    if (this.queue.size && !this.running && !this.stopped) void asFeature('starts of periods (week, month, year)', () => this.run());
  }

  private async run() {
    this.running = true;
    while (this.queue.size && !this.stopped) {
      let wait = this.deps.pauseMs ?? 700;
      const enough = this.deps.spare() >= RESERVE;
      // Other sources have limits of their own
      const next = [...this.queue].find(([symbol]) => enough || this.deps.outside(symbol));
      if (!next) wait = 3000;
      else {
        this.queue.delete(next[0]);
        if (!(await this.load(next[1]))) wait = 20_000;
      }
      await new Promise((r) => setTimeout(r, wait).unref());
    }
    this.running = false;
  }

  /** false = eToro wants fewer requests */
  private async load(i: Instrument): Promise<boolean> {
    const [now, mark] = [this.now(), this.mark(i)];
    try {
      const bars = await this.deps.bars(i, DAYS_WANTED);
      this.deps.days?.(i, bars);
      const found = startsOf(bars, i.market === 'us', now);
      if (this.stopped) return true;
      if (!found) { this.retry.set(i.symbol, now + (this.quoted.get(i.symbol)?.stopped ? DAY * 1000 : 20 * 60_000)); return true; }
      // The bar of the day that is running can come some minutes late
      const closed = this.deps.outside(i.symbol) || i.market === 'us' ? undefined : this.deps.closing(i)?.date;
      const late = i.market === 'us' && !this.deps.outside(i.symbol) ? found.newest < lastSession(now) : !!closed && found.newest <= dayNumber(closed);
      this.retry.set(i.symbol, late ? now + this.lateWait(i, now) : 0);
      const saved = { ...found, mark: late ? '' : mark };
      this.known.set(i.symbol, saved);
      this.store.saveBarStarts(i.symbol, saved);
    } catch (e) {
      this.retry.set(i.symbol, now + 5 * 60_000);
      return !(e instanceof BrokerError && e.status === 429);
    }
    return true;
  }

  /** Until a missing bar is asked for again */
  private lateWait(i: Instrument, now: number): number {
    if (i.market !== 'us') return 20 * 60_000;
    const { day, minutes } = newYork(now);
    const opened = minutes - SESSION_OPEN;
    const justOpened = opened >= 0 && opened < LATE_MINUTES && lastSession(now) === dayNumber(day);
    return (justOpened ? 3 : 30) * 60_000;
  }

  /** previous = the close that the day's change is from; time and price = the quote's */
  of(i: Instrument, time: string, previous: number | null, now = this.now(), price?: number): Partial<Record<ChangePeriod, PeriodStart>> {
    const known = this.known.get(i.symbol);
    const outside = this.deps.outside(i.symbol);
    const closing = outside ? undefined : this.deps.closing(i);
    const quoted = dayNumber(time || new Date(now).toISOString());
    // The day of Last, which dayView() chooses
    let day: number;
    // The one that the kept periods must have: not of the newest kept bar, or a new period would never be read
    let current = quoted;
    if (outside) day = known?.newest ?? quoted;
    else if (i.market === 'us') day = current = lastSession(now);
    else {
      const closed = closing ? dayNumber(closing.date) : -Infinity;
      day = quoted <= closed ? closed : known && known.newest > closed && known.newest >= quoted - 2 ? known.newest : quoted;
      current = Math.max(quoted, closed);
    }
    this.quoted.set(i.symbol, { day: current, price, stopped: hasStopped(time, now) });
    const out: Partial<Record<ChangePeriod, PeriodStart>> = {};
    for (const p of PERIOD_KEYS) {
      const key = periodKey(day, p);
      const start = known?.starts[p].find(([k]) => k === key);
      const eToros = p === 'W' ? closing?.week : p === 'M' ? closing?.month : undefined;
      // eToro's close of the week or month, until the bars are here
      const before = p === 'D' ? previous : start?.[1] ?? (eToros && periodKey(dayNumber(eToros.date), p) < key ? eToros.price : null);
      out[p] = { before, open: start?.[2] ?? null, barBefore: start?.[1] ?? null };
    }
    return out;
  }

  /** After a split they are at the old price */
  forget(symbol: string) {
    this.known.delete(symbol);
    this.retry.delete(symbol);
    this.store.saveBarStarts(symbol, null);
  }
  stop() { this.stopped = true; this.queue.clear(); }
}
