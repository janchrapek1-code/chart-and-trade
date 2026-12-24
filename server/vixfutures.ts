import type { BaseInterval, Candle, Instrument } from '../shared/types';
import { BrokerError, type Broker } from './broker';
import { join, weekOf } from './candles';
import type { SettingStore } from './fred';

const DAY = 86400;
/** Official days of each future, free and without a key */
const CBOE = 'https://cdn.cboe.com/data/us/futures/market_statistics/historical_data/VX';
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const utc = (year: number, month: number, day: number) => Date.UTC(year, month, day) / 1000;
const iso = (time: number) => new Date(time * 1000).toISOString().slice(0, 10);

function goodFriday(y: number) {
  const [a, b, c] = [y % 19, Math.floor(y / 100), y % 100];
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const n = h + l - 7 * Math.floor((a + 11 * h + 22 * l) / 451) + 114;
  return utc(y, Math.floor(n / 31) - 1, (n % 31) + 1) - 2 * DAY;
}
const closed = (time: number) => time === goodFriday(new Date(time * 1000).getUTCFullYear()) || (time >= utc(2022, 0, 1) && iso(time).endsWith('-06-19'));

/** The day a future ends, 30 days before the third Friday of the next month; month = counted from the year 0. Checked against Cboe's files since 2013. */
export function vixExpiry(month: number): number {
  const first = utc(Math.floor((month + 1) / 12), (month + 1) % 12, 1);
  let friday = first + (((5 - new Date(first * 1000).getUTCDay() + 7) % 7) + 14) * DAY;
  if (closed(friday)) friday -= DAY;
  const end = friday - 30 * DAY;
  return closed(end) ? end - DAY : end;
}
/** eToro's contract ends the day before, about 10:00 UTC, and that of the month after next begins */
const change = (month: number) => vixExpiry(month) - DAY + 11 * 3600;
const monthOf = (time: number) => { const d = new Date(time * 1000); return d.getUTCFullYear() * 12 + d.getUTCMonth(); };
/** The month of the nearest future, at a time (eToro) or on a trading day (Cboe) */
export const nearest = (time: number, end: (month: number) => number = change) => { let m = monthOf(time); while (end(m) <= time) m++; return m; };
export const contractName = (month: number) => `VIX.${MONTHS[month % 12]}${String(Math.floor(month / 12)).slice(2)}`;

/** On days without trades only the settlement price is there */
export const cboeDays = (csv: string): Candle[] => csv.split(/\r?\n/).slice(1).flatMap((line) => {
  const [date, , open, high, low, close, settle, , volume] = line.split(',');
  const last = Number(volume) > 0 && Number(close) > 0 ? Number(close) : Number(settle);
  if (!/^\d{4}-\d\d-\d\d$/.test(date) || !(last > 0)) return [];
  const others = Number(volume) > 0 ? [open, high, low].map(Number).filter((n) => n > 0) : [];
  return [{ time: Date.parse(date) / 1000, open: others.length && Number(open) > 0 ? Number(open) : last, high: Math.max(last, ...others), low: Math.min(last, ...others), close: last, ...(Number(volume) > 0 ? { volume: Number(volume) } : {}) }];
});

/** next = the first month that isn't in it yet as the nearest one */
interface Saved { next: number; days: [Candle[], Candle[]] }
const SAVED = 'vix-futures';
const FIRST = 2013 * 12 + 5;

/** The nearest VIX future and the one after it, VX1 and VX2, from eToro's contracts of each month; days from Cboe. */
export class VixFutures {
  private found = new Map<number, Instrument>();
  private asked = -Infinity;
  private old = new Map<string, Candle[]>();
  private files = new Map<number, { until: number; value: Promise<Candle[]> }>();
  private finishing: Promise<Saved> | null = null;

  constructor(private fetcher: typeof fetch, private now: () => number, private store: SettingStore, private broker: Pick<Broker, 'findMany' | 'quotes' | 'candles'>) {}

  private place = (symbol: string) => (symbol.toUpperCase().startsWith('VX2') ? 1 : 0);
  private seconds = () => this.now() / 1000;

  private async contract(month: number): Promise<Instrument | undefined> {
    if (!this.found.has(month) && this.now() - this.asked > 60_000) {
      this.asked = this.now();
      const front = nearest(this.seconds());
      const months = Array.from({ length: 12 }, (_, i) => front - 9 + i);
      const list = await this.broker.findMany(months.map(contractName));
      for (const m of months) { const i = list.find((r) => r.symbol.toUpperCase() === contractName(m)); if (i) this.found.set(m, { id: i.id, symbol: i.symbol, name: i.name, market: i.market }); }
    }
    return this.found.get(month);
  }

  private file(month: number): Promise<Candle[]> {
    const known = this.files.get(month);
    if (known && known.until > this.now()) return known.value;
    const value = (async () => {
      let res: Response;
      try { res = await this.fetcher(`${CBOE}/VX_${iso(vixExpiry(month))}.csv`, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15_000) }); } catch { throw new BrokerError('Cboe could not be read.', 502); }
      if (res.status === 403 || res.status === 404) return [];
      if (!res.ok) throw new BrokerError(`Cboe could not be read (HTTP ${res.status}).`, 502);
      return cboeDays(await res.text());
    })();
    this.files.set(month, { until: this.now() + 1_800_000, value });
    value.catch(() => this.files.delete(month));
    return value;
  }

  /** The days in which this month's future was the nearest, of it or of the next one */
  private part = (days: Candle[], month: number) => days.filter((d) => d.time >= vixExpiry(month - 1) && d.time < vixExpiry(month));

  /** Days of futures that have ended don't change: each file is read once. At first these are about 160. */
  private finished(): Promise<Saved> {
    this.finishing ??= (async () => {
      const text = this.store.setting(SAVED);
      const saved: Saved = text ? JSON.parse(text) : { next: FIRST, days: [[], []] };
      const months: number[] = [];
      // Two days later Cboe has the last day too
      for (let m = saved.next; vixExpiry(m) + 2 * DAY < this.seconds(); m++) months.push(m);
      if (!months.length) return saved;
      const files = new Map<number, Candle[]>();
      const open = [...months, months.at(-1)! + 1];
      for (let i = 0; i < open.length; i += 5) await Promise.all(open.slice(i, i + 5).map(async (m) => { files.set(m, await this.file(m)); }));
      for (const m of months) for (const p of [0, 1]) saved.days[p].push(...this.part(files.get(m + p)!, m));
      saved.next = months.at(-1)! + 1;
      for (const m of months) this.files.delete(m);
      this.store.saveSetting(SAVED, JSON.stringify(saved));
      return saved;
    })().finally(() => { this.finishing = null; });
    return this.finishing;
  }

  /** Cboe's days, and eToro's for those that Cboe doesn't have yet */
  private async contractDays(month: number): Promise<Candle[]> {
    const official = await this.file(month);
    const instrument = await this.contract(month);
    const own = instrument ? await this.broker.candles(instrument, 'OneDay', 30) : [];
    return [...official, ...own.filter((d) => d.time > (official.at(-1)?.time ?? 0))];
  }

  private async days(place: number): Promise<Candle[]> {
    const { next, days } = await this.finished();
    const all = [...days[place]];
    const last = nearest(Math.floor(this.seconds() / DAY) * DAY, vixExpiry);
    for (let m = next; m <= last; m++) all.push(...this.part(await this.contractDays(m + place), m));
    return all;
  }

  async bars(symbol: string, interval: BaseInterval): Promise<Candle[]> {
    const place = this.place(symbol);
    if (interval === 'OneDay') return this.days(place);
    if (interval === 'OneWeek') return join(await this.days(place), (c) => weekOf(c.time), (_, week) => (week * 7 + 4) * DAY);
    let all: Candle[] = [];
    const front = nearest(this.seconds());
    for (let m = front; m > front - 8 && all.length < 1000; m--) {
      const month = m + place;
      const key = `${month}|${interval}`;
      const instrument = await this.contract(month);
      const bars = this.old.get(key) ?? (instrument ? await this.broker.candles(instrument, interval, 1000) : []);
      if (change(month) < this.seconds() - DAY && bars.length) this.old.set(key, bars);
      const own = bars.filter((b) => b.time >= change(m - 1) && b.time < change(m));
      // eToro keeps short bars only for some time
      if (!own.length && m < front) break;
      all = [...own, ...all];
    }
    return all;
  }

  /** previous = the same future's close of the day before, so the change to the next one isn't a price change */
  async quote(symbol: string): Promise<{ bid: number; ask: number; time: string; previous: number | null } | null> {
    const month = nearest(this.seconds()) + this.place(symbol);
    const instrument = await this.contract(month);
    const [q] = instrument ? await this.broker.quotes([instrument]) : [];
    const time = q ? Date.parse(/Z|[+-]\d\d:\d\d$/.test(q.time) ? q.time : `${q.time}Z`) : NaN;
    // Those that haven't begun have an invented price
    if (!q || !(this.now() - time < 7 * DAY * 1000)) return null;
    const today = Math.floor(time / 1000 / DAY) * DAY;
    const days = await this.file(month).catch(() => []);
    return { bid: q.bid, ask: q.ask, time: new Date(time).toISOString(), previous: days.findLast((d) => d.time < today)?.close ?? null };
  }
}
