import { asFeature } from './requestLog';
import type { BaseInterval, Candle, Instrument } from '../shared/types';
import { BrokerError, type Broker } from './broker';
import { weekOf } from './candles';
import { newYork, weekdayBefore } from './closings';
import type { Store } from './store';
import { yahooOpens } from './yahoo';

const DAY = 86400;
const OPENING = 9 * 60 + 30;
const dateOf = (time: number) => new Date(time * 1000).toISOString().slice(0, 10);

const fits = (c: Candle, open: number) => open <= c.high * 1.01 && open >= c.low * 0.99;

/** Prices at which the US session opened (9:30 in New York), by date, from half-hour bars */
export function sessionOpens(halfHours: Candle[]): [string, number][] {
  return halfHours.flatMap((c): [string, number][] => {
    // 9:30 is 13:30 or 14:30 in UTC
    if (![13.5, 14.5].includes((c.time % DAY) / 3600)) return [];
    const { day, minutes, weekend } = newYork(c.time * 1000);
    return minutes === OPENING && !weekend ? [[day, c.open]] : [];
  });
}

/**
 * US shares trade around the clock at the broker, so its days begin where the day before ended. Here they begin with the
 * first price of the New York session, as on other charts. The broker's half-hour bars reach back only about a month,
 * so every opening price is kept, and all known instruments are asked for now and then.
 */
export class DayOpens {
  private tried = new Map<number, number>();
  private timer?: NodeJS.Timeout;

  constructor(private broker: Broker, private store: Store, private now = () => Date.now(), private yahoo = yahooOpens) {}

  async candles(instrument: Instrument, interval: BaseInterval, count: number): Promise<Candle[]> {
    const wanted = instrument.market === 'us' && this.broker.halfHours && (interval === 'OneDay' || interval === 'OneWeek');
    if (!wanted) return this.broker.candles(instrument, interval, count);
    const [candles] = await Promise.all([this.broker.candles(instrument, interval, count), this.update(instrument)]);
    const opens = this.store.dayOpens(instrument.id);
    return candles.map((c) => {
      const open = opens.get(interval === 'OneDay' ? dateOf(c.time) : dateOf((weekOf(c.time) * 7 + 4) * DAY));
      // Far outside the bar: there was a share split since
      if (open === undefined || !fits(c, open)) return c;
      return { ...c, open, high: Math.max(c.high, open), low: Math.min(c.low, open) };
    });
  }

  /** Asks the broker if the latest session is missing. A failure only means that the bars stay as the broker has them. */
  private async update(instrument: Instrument) {
    const { day, minutes, weekend } = newYork(this.now());
    const latest = !weekend && minutes >= OPENING ? day : weekdayBefore(day);
    if (this.now() - (this.tried.get(instrument.id) ?? 0) < 60_000 || this.store.dayOpens(instrument.id).has(latest)) return;
    await this.load(instrument);
  }

  private async load(instrument: Instrument) {
    this.tried.set(instrument.id, this.now());
    const bars = await this.broker.halfHours!(instrument).catch(() => []);
    this.store.saveDayOpens(instrument.id, sessionOpens(bars));
  }

  /** Adds older opening prices from Yahoo Finance, only when the user asks for it. Those from the broker stay. */
  async addOlder(instrument: Instrument): Promise<{ added: number }> {
    if (instrument.market !== 'us' || !this.broker.halfHours) throw new BrokerError('Older opening prices are only for US shares and funds on eToro.', 400);
    const [found, days] = await Promise.all([this.yahoo(instrument.symbol), this.broker.candles(instrument, 'OneDay', 1000)]);
    const bars = new Map(days.map((c) => [dateOf(c.time), c]));
    const shared = found.filter(([day]) => bars.has(day));
    const good = shared.filter(([day, open]) => fits(bars.get(day)!, open));
    // The same letters can mean another company there
    if (good.length < shared.length * 0.9 || !good.length) throw new BrokerError(`The prices of ${instrument.symbol} on Yahoo Finance don't match those on eToro, so nothing was added.`, 409);
    const added = this.store.saveDayOpens(instrument.id, good, true);
    return { added };
  }

  /** Every `everyMs`, asks for one instrument whose newest opening price is more than ten days old */
  collect(instruments: () => Instrument[], everyMs: number) {
    if (!this.broker.halfHours) return;
    this.timer = setInterval(() => {
      const old = dateOf(this.now() / 1000 - 10 * DAY);
      const newest = this.store.newestDayOpens();
      const next = instruments().find((i) => i.market === 'us' && (newest.get(i.id) ?? '') < old && this.now() - (this.tried.get(i.id) ?? 0) > DAY * 1000);
      if (next) void asFeature('opening prices of trading days', () => this.load(next));
    }, everyMs);
  }
  stop() { clearInterval(this.timer); }
}
