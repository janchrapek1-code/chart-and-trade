import { newYork } from '../shared/sessions';
import type { Instrument, MarketKind } from '../shared/types';
import type { Broker, Closing } from './broker';
import type { Store } from './store';

export { newYork };
/** before = the close before `price`, if known */
export interface KnownClosing extends Closing { before: number | null }
export interface DayView {
  last: number;
  /** The close that Last is compared with */
  previous: number | null;
  /** Percent between the last official close and the current price, outside regular US hours */
  ext: number | null;
}

/** The weekday before a date such as 2026-12-11 */
export function weekdayBefore(day: string) {
  const d = new Date(`${day}T00:00:00Z`);
  do d.setUTCDate(d.getUTCDate() - 1); while (d.getUTCDay() % 6 === 0);
  return d.toISOString().slice(0, 10);
}

/**
 * What a watchlist shows, as on TradingView. During the session Last is the current price, compared with the previous close.
 * After it, Last is the close of that session, compared with the one before, and for US shares Ext is the change since.
 * `c.official` becomes the new close soon after a session, `c.price` (dated `c.date`) only once the broker's day is over.
 */
export function dayView(kind: MarketKind, price: number, quoteTime: string, c: KnownClosing | undefined, now: number): DayView {
  if (!c) return { last: price, previous: null, ext: null };
  const running: DayView = { last: price, previous: c.price, ext: null };
  if (kind === 'us') {
    const { day, minutes, weekend } = newYork(now);
    const closedToday = c.date === day;
    if (!weekend && minutes >= 570 && minutes < 960 && !closedToday) return running;
    const published = c.official !== c.price && !closedToday;
    // After the close, but the broker doesn't have it yet
    if (!weekend && minutes >= 960 && !closedToday && !published) return running;
    const last = published ? c.official : c.price;
    return { last, previous: published ? c.price : c.before, ext: (price / last - 1) * 100 };
  }
  // No trade since that close. Some markets have no live prices at all, only closes.
  if (quoteTime.slice(0, 10) <= c.date) return { last: c.price, previous: c.before, ext: null };
  if (kind === 'stock' && c.official !== c.price) return { last: c.official, previous: c.price, ext: null };
  return running;
}

const REFRESH = 5 * 60_000;

/** The broker only tells each market's latest closes, so the ones before are remembered here */
export class Closings {
  private known: Map<number, KnownClosing>;
  /** Of weeks and months. Not saved: they come with every refresh. */
  private longer = new Map<number, Pick<Closing, 'week' | 'month'>>();
  private at = 0;
  private loading = false;
  private queue = new Map<number, Instrument>();
  private tried = new Map<number, number>();
  private filling = false;

  constructor(private broker: Broker, private store: Store, private pauseMs = 1500) {
    this.known = new Map(store.closings().map((c) => [c.id, c]));
  }

  get(i: Instrument) {
    const found = this.known.get(i.id);
    if (found && found.before === null) this.want(i);
    return found;
  }

  /** With the closes of the week and month, and without asking for anything */
  latest(i: Instrument): Closing | undefined {
    const found = this.known.get(i.id);
    return found && { ...found, ...this.longer.get(i.id) };
  }

  /** After a split the close before is at the old price: it is looked up again */
  forget(id: number) {
    const c = this.known.get(id);
    if (c) this.known.set(id, { ...c, before: null });
    this.longer.delete(id);
    this.tried.delete(id);
  }

  /** Looks for newer closes now and then; prices don't wait for it */
  async refresh() {
    if (this.loading || Date.now() - this.at < REFRESH) return;
    this.loading = true;
    try {
      const changed: KnownClosing[] = [];
      for (const { week, month, ...c } of await this.broker.closings()) {
        if (week || month) this.longer.set(c.id, { week, month });
        const old = this.known.get(c.id);
        if (old && old.date === c.date && old.price === c.price && old.official === c.official) continue;
        const before = !old ? null : old.date === c.date ? old.before : old.date === weekdayBefore(c.date) ? old.price : null;
        changed.push({ ...c, before });
      }
      changed.forEach((c) => this.known.set(c.id, c));
      if (changed.length) this.store.saveClosings(changed);
      this.at = Date.now();
    } catch {
      this.at = Date.now() - REFRESH + 30_000; // the prices report a missing connection; try again in half a minute
    } finally { this.loading = false; }
  }

  private want(i: Instrument) {
    if (Date.now() - (this.tried.get(i.id) ?? 0) < 3_600_000) return;
    this.queue.set(i.id, i);
    if (!this.filling) void this.fill();
  }
  /** One instrument at a time, slowly, because the broker limits the number of requests */
  private async fill() {
    this.filling = true;
    for (const i of this.queue.values()) {
      this.queue.delete(i.id);
      this.tried.set(i.id, Date.now());
      const c = this.known.get(i.id);
      const days = await this.broker.candles(i, 'OneDay', 6).catch(() => []);
      const before = c && days.filter((d) => new Date(d.time * 1000).toISOString().slice(0, 10) < c.date).at(-1)?.close;
      if (c && before && this.known.get(i.id) === c) {
        this.known.set(i.id, { ...c, before });
        this.store.saveClosings([{ ...c, before }]);
      }
      await new Promise((r) => setTimeout(r, this.pauseMs));
    }
    this.filling = false;
  }
}
