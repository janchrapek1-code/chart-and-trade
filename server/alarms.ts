import { futureTimes } from '../shared/future';
import { higherOf } from '../shared/indicatorList';
import { barIndex, barOf, drawingAt, indicatorValues, roundedLike, withPrice, type AlarmLine } from '../shared/lineAlarms';
import { INTERVALS, type Alarm, type BaseInterval, type Candle, type Instrument, type Interval, type Quote } from '../shared/types';
import { BrokerError } from './broker';
import type { Store } from './store';

/** For each alarm that waits, when it was last looked at. Not in backups: an imported alarm is watched from the import on. */
const KEY = 'alarms-looked';
/** Longer without a look: what happened in between is read from the bars, as after each start */
const AWAY_MS = 15_000;
const RETRY_MS = 30_000;
const SPANS = ['OneMinute', 'FiveMinutes', 'FifteenMinutes', 'OneHour', 'FourHours', 'OneDay'] as const;
/** eToro's day begins up to 3 hours before the date that it has */
const DAY_BEGINS_EARLIER = 3 * 3_600_000;

/** since = set or moved; at = last looked at. price and above: a mark of other ones is void, as after a split. sig = of a line alarm instead of the price: its line. */
interface Mark { price: number; above: boolean; since: number; at: number; sig?: string }
interface Bars { interval: Interval; list: Candle[] }
/** A line alarm's line now: its value, where it was at a bar (by the bar's start, seconds), and what makes it another line when changed */
export interface LineNow { value: number; levelAt: (time: number) => number | null; sig: string }
/** Bars of a line alarm are read again after this long, or sooner once a new bar should have begun */
const LINE_BARS_MS = 60_000;
const LONG_LINE_BARS_MS = 300_000;

/** An alarm that was made for a time in the past, as an order's when its fill is found later: what was since then counts too */
export function watchFrom(store: Store, alarm: Alarm, time: number) {
  const marks: Record<string, Mark> = JSON.parse(store.setting(KEY) ?? '{}');
  store.saveSetting(KEY, JSON.stringify({ ...marks, [alarm.id]: { price: alarm.price, above: alarm.above, since: time, at: time } }));
}

const beyond = (a: { price: number; above: boolean }, value: number) => (a.above ? value >= a.price : value <= a.price);

/** Where a line alarm's line is now and was at each bar, from the chart's bars of its interval and the bid (for indicators, as the newest close) */
export function lineNow(line: AlarmLine, bars: Candle[], higher: Candle[], bid: number, now: number, drawing?: { type: Parameters<typeof drawingAt>[0]; points: Parameters<typeof drawingAt>[1] }, us = false): LineNow | null {
  if (!bars.length) return null;
  if (line.indicator) {
    const live = indicatorValues(line.indicator, withPrice(bars, bid), line.interval, higher);
    const last = live.at(-1);
    if (last === null || last === undefined) return null;
    const value = roundedLike(last, bid);
    const past = indicatorValues(line.indicator, bars, line.interval, higher);
    const index = barIndex(bars, line.interval);
    return { value, levelAt: (time) => (barOf(index, time) >= bars.length - 1 ? value : past[barOf(index, time)] ?? null), sig: JSON.stringify(line.indicator) };
  }
  if (!drawing) return null;
  const index = barIndex(bars, line.interval, futureTimes(bars, line.interval, { us }));
  const at = (time: number) => drawingAt(drawing.type, drawing.points, line.log, index, barOf(index, time));
  const exact = at(now / 1000);
  const value = exact === null ? null : roundedLike(exact, bid);
  return value === null || !(value > 0) ? null : { value, levelAt: at, sig: JSON.stringify([drawing.type, drawing.points, line.log, line.interval]) };
}

/**
 * About when the price was first at the alarm after the last look. A bar that began before the alarm was set counts only with
 * its close, as its high and low may be older. closesOnly = of formulas, whose highs and lows are approximate.
 */
export function touchedAt(mark: Mark, bars: Bars, now: number, closesOnly = false, levelAt?: (time: number) => number | null): number | null {
  const length = INTERVALS[bars.interval].seconds * 1000;
  const early = bars.interval === 'OneDay' ? DAY_BEGINS_EARLIER : 0;
  for (const c of bars.list) {
    const start = c.time * 1000;
    if (start + length <= mark.at || start - early > now) continue;
    const extreme = mark.above ? c.high : c.low;
    // A low of 0 is missing data
    const whole = !closesOnly && start - early >= mark.since && (mark.above || extreme > 0);
    const level = levelAt ? levelAt(c.time) : mark.price;
    if (level !== null && beyond({ price: level, above: mark.above }, whole ? extreme : c.close)) return Math.min(now, Math.max(mark.at, start));
  }
  return null;
}

/**
 * Watches prices and marks an alarm once its price is reached. It compares with the bid price, which the chart shows too.
 * What was touched while it didn't watch (the app was off, the PC slept, no connection) is found in the bars afterwards.
 */
export class Alarms {
  private checking = false;
  private known = new Map<string, Instrument>();
  /** Alarms that were looked at since the start */
  private watched = new Set<string>();
  /** When to ask again for bars that couldn't be read */
  private retry = new Map<string, number>();
  /** The chart's bars of line alarms, by ticker and interval */
  private lineBars = new Map<string, { read: number; list: Candle[] }>();

  constructor(
    private store: Store, private find: (symbol: string) => Promise<Instrument>, private quotes: (extra: Instrument[]) => Promise<Quote[]>,
    private candles?: (instrument: Instrument, interval: BaseInterval, count: number) => Promise<Candle[]>,
    private now = () => Date.now(),
    /** The chart's bars, which line alarms are measured on */
    private chartBars?: (instrument: Instrument, interval: Interval, count: number) => Promise<Candle[]>,
  ) {}

  /** The chart's bars of an interval, read again once a new one should have begun or after a minute (five on days and longer) */
  private async barsOf(instrument: Instrument, interval: Interval, now: number): Promise<Candle[]> {
    const key = `${instrument.symbol}|${interval}`;
    const kept = this.lineBars.get(key);
    const step = INTERVALS[interval].seconds;
    const age = kept ? now - kept.read : Infinity;
    const due = !kept || age > (step >= 86_400 ? LONG_LINE_BARS_MS : LINE_BARS_MS) || (now / 1000 >= (kept.list.at(-1)?.time ?? 0) + step && age > 15_000);
    if (!due) return kept.list;
    try {
      const list = await this.chartBars!(instrument, interval, 1000);
      this.lineBars.set(key, { read: now, list });
      return list;
    } catch (e) {
      if (kept) return kept.list;
      throw e;
    }
  }

  /** A line alarm's line now. 'gone' = its drawing was deleted; null = it can't be worked out now (no bars, no price). */
  async lineOf(a: Pick<Alarm, 'symbol' | 'line'>, bid: number, now: number): Promise<LineNow | null | 'gone'> {
    const line = a.line;
    if (!line || !this.chartBars) return null;
    const drawing = line.drawing ? this.store.drawing(line.drawing) : undefined;
    if (line.drawing && !drawing) return 'gone';
    const instrument = await this.instrument(a.symbol);
    const bars = await this.barsOf(instrument, line.interval, now);
    const higher = line.indicator && (line.indicator.key === 'bbHigh' || line.indicator.key === 'smaHigh') && higherOf(line.interval)
      ? await this.barsOf(instrument, higherOf(line.interval)!.interval, now) : [];
    return lineNow(line, bars, higher, bid, now, drawing, instrument.market === 'us');
  }

  private async instrument(symbol: string) {
    const found = this.known.get(symbol) ?? await this.find(symbol);
    this.known.set(symbol, found);
    return found;
  }

  private marks(): Record<string, Mark> { return JSON.parse(this.store.setting(KEY) ?? '{}'); }

  /** Sets a new alarm, or moves one and makes it ready again. With a line its price is the line's now. */
  async save(id: string, symbol: string, price: number, line?: AlarmLine): Promise<Alarm> {
    const quote = (await this.quotes([await this.instrument(symbol)])).find((q) => q.symbol === symbol);
    if (!quote?.bid) throw new BrokerError(`No current price is available for ${symbol}, so the alarm could not be set.`, 502);
    const old = this.store.alarms().find((a) => a.id === id);
    const now = this.now();
    let sig: string | undefined;
    if (line) {
      const found = await this.lineOf({ symbol, line }, quote.bid, now).catch(() => null);
      if (found === 'gone') throw new BrokerError('That drawing no longer exists.', 404);
      if (!found) throw new BrokerError(`The line has no value for ${symbol} now, so the alarm could not be set.`, 502);
      price = found.value;
      sig = found.sig;
    }
    const alarm: Alarm = { id, symbol, price, above: price > quote.bid, created: old?.created ?? now, ...(line ? { line } : {}) };
    this.store.saveAlarm(alarm);
    this.store.saveSetting(KEY, JSON.stringify({ ...this.marks(), [id]: { price, above: alarm.above, since: now, at: now, ...(sig ? { sig } : {}) } }));
    this.watched.add(id);
    return alarm;
  }

  async check() {
    const waiting = this.store.alarms().filter((a) => !a.triggered);
    if (!waiting.length || this.checking) return;
    this.checking = true;
    try {
      // One ticker that can't be found doesn't stop the other alarms
      const found = await Promise.all([...new Set(waiting.map((a) => a.symbol))].map((s) => this.instrument(s).catch(() => null)));
      const instruments = found.filter((i) => i !== null);
      const bids = new Map((await this.quotes(instruments)).map((q) => [q.symbol, q.bid]));
      const now = this.now();
      const before = this.marks();
      // Lines: their value now is the alarm's price. A moved line is set anew, from the side the price is on now.
      const lines = new Map<string, LineNow>();
      for (const a of waiting) {
        const bid = bids.get(a.symbol);
        if (!a.line || !bid) continue;
        const found = await this.lineOf(a, bid, now).catch(() => null);
        if (found === 'gone') { this.store.deleteAlarm(a.id); continue; }
        if (!found) continue;
        lines.set(a.id, found);
        const mark = before[a.id];
        const moved = !!mark?.sig && mark.sig !== found.sig;
        if (found.value === a.price && !moved) continue;
        const above = moved ? found.value > bid : a.above;
        this.store.saveAlarm({ ...a, price: found.value, above });
        if (moved) before[a.id] = { price: found.value, above, since: now, at: now, sig: found.sig };
        else if (mark) before[a.id] = { ...mark, price: found.value };
        Object.assign(a, { price: found.value, above });
      }
      if (lines.size) this.store.saveSetting(KEY, JSON.stringify(before));
      const markOf = (a: Alarm, marks: Record<string, Mark>) => {
        const mark = marks[a.id];
        if (a.line) return mark && mark.above === a.above && (!mark.sig || mark.sig === lines.get(a.id)?.sig) ? mark : null;
        return mark?.price === a.price && mark.above === a.above ? mark : null;
      };

      // Those that weren't watched, with the bars since the oldest last look of their ticker
      const away = this.candles ? waiting.flatMap((a) => {
        const mark = markOf(a, before);
        return mark && bids.get(a.symbol) && (!a.line || lines.has(a.id)) && (!this.watched.has(a.id) || now - mark.at > AWAY_MS) ? [{ a, mark }] : [];
      }) : [];
      const missed = new Map<string, number>();
      const unread = new Set<string>();
      for (const symbol of new Set(away.map((x) => x.a.symbol))) {
        const own = away.filter((x) => x.a.symbol === symbol);
        try {
          if ((this.retry.get(symbol) ?? 0) > now) throw new Error('not yet');
          const instrument = instruments.find((i) => i.symbol === symbol) ?? await this.instrument(symbol);
          const flat = own.filter((x) => !x.a.line);
          const bars = flat.length ? await this.since(instrument, Math.min(...flat.map((x) => x.mark.at)), now) : null;
          this.retry.delete(symbol);
          for (const { a, mark } of own) {
            // A line by the chart's bars it was set on, where the line is at each
            const line = a.line && lines.get(a.id);
            const of = line ? { interval: a.line!.interval, list: (this.lineBars.get(`${instrument.symbol}|${a.line!.interval}`)?.list ?? []) } : bars!;
            // A formula has no instrument number
            const time = touchedAt(mark, of, now, instrument.id === 0, line ? line.levelAt : undefined);
            if (time !== null) missed.set(a.id, time);
          }
        } catch {
          if ((this.retry.get(symbol) ?? 0) <= now) this.retry.set(symbol, now + RETRY_MS);
          for (const { a } of own) unread.add(a.id);
        }
      }

      // Read again: an alarm may have been moved, set again or deleted in the meantime
      const marks = this.marks();
      const current = this.store.alarms().filter((a) => !a.triggered);
      for (const a of current) {
        const bid = bids.get(a.symbol);
        if (!bid || !waiting.some((w) => w.id === a.id && w.price === a.price && w.above === a.above)) continue;
        const mark = markOf(a, marks);
        if (mark?.since !== markOf(a, before)?.since) continue;
        const time = missed.get(a.id);
        if (time !== undefined || beyond(a, bid)) {
          this.store.saveAlarm({ ...a, triggered: now, missed: time });
          delete marks[a.id];
        } else if (!unread.has(a.id)) {
          const sig = lines.get(a.id)?.sig;
          marks[a.id] = { price: a.price, above: a.above, since: mark?.since ?? now, at: now, ...(sig ? { sig } : {}) };
          this.watched.add(a.id);
        }
      }
      const ids = new Set(current.map((a) => a.id));
      for (const id of Object.keys(marks)) if (!ids.has(id)) delete marks[id];
      this.store.saveSetting(KEY, JSON.stringify(marks));
    } catch { /* no connection: the page says so, and the next check comes soon */ } finally { this.checking = false; }
  }

  /** The shortest bars that reach back to `from`, or the longest there are */
  private async since(instrument: Instrument, from: number, now: number): Promise<Bars> {
    const seconds = (now - from) / 1000;
    let bars: Bars = { interval: 'OneDay', list: [] };
    for (const interval of SPANS) {
      const length = INTERVALS[interval].seconds;
      if (length * 900 <= seconds && interval !== 'OneDay') continue;
      let list: Candle[];
      // Some sources have only some of the sizes
      try { list = await this.candles!(instrument, interval, Math.min(1000, Math.ceil(seconds / length) + 2)); } catch (e) {
        if (interval === 'OneDay' && !bars.list.length) throw e;
        continue;
      }
      if (list.length) bars = { interval, list };
      if (list.length && list[0].time * 1000 <= from) break;
    }
    if (!bars.list.length) throw new Error('No bars');
    return bars;
  }
}
