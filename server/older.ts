import type { Dividend } from '../shared/bars';
import { INTERVALS, type BaseInterval, type Candle, type Instrument } from '../shared/types';
import { BrokerError } from './broker';
import { join, weekOf } from './candles';
import { shareAtYahoo } from './corporate';
import type { Store } from './store';

const DAY = 86_400;
/** What the broker gives at once. Only when the page asks for all of it, older ones are put in front. */
const BROKER_MAX = 1000;
/** More would make the chart slow */
const MAX_BARS = 5000;
const dateOf = (time: number) => new Date(time * 1000).toISOString().slice(0, 10);
const median = (n: number[]) => [...n].sort((a, b) => a - b)[Math.floor(n.length / 2)];

/** Intervals that are downloaded, with how far back Yahoo has them. The others are made from these. */
const KEPT = {
  // "range=max" would give months instead of days
  OneDay: { name: '1d', range: () => `period1=-2208988800&period2=${Math.floor(Date.now() / 1000)}` },
  OneHour: { name: '1h', range: () => 'range=730d' },
  FifteenMinutes: { name: '15m', range: () => 'range=60d' },
  FiveMinutes: { name: '5m', range: () => 'range=60d' },
} as const;
export type KeptInterval = keyof typeof KEPT;
const BASE: Partial<Record<BaseInterval, KeptInterval>> = { FiveMinutes: 'FiveMinutes', FifteenMinutes: 'FifteenMinutes', OneHour: 'OneHour', FourHours: 'OneHour', OneDay: 'OneDay', OneWeek: 'OneDay' };

/** eToro's names of what isn't a share. Futures and indices stand for eToro's contracts on the same thing. */
const OTHERS: Record<string, string> = {
  SPX500: '^GSPC', NSDQ100: '^NDX', DJ30: '^DJI', RTY: '^RUT', GER40: '^GDAXI', UK100: '^FTSE', FRA40: '^FCHI', EUSTX50: '^STOXX50E', ESP35: '^IBEX', JPN225: '^N225', HKG50: '^HSI', AUS200: '^AXJO', USDOLLAR: 'DX-Y.NYB',
  GOLD: 'GC=F', SILVER: 'SI=F', OIL: 'CL=F', NATGAS: 'NG=F', COPPER: 'HG=F', PLATINUM: 'PL=F', PALLADIUM: 'PA=F',
};

/** What it may be called at Yahoo. The same letters can mean something else there, so the prices are compared. */
export function yahooNames(i: Instrument): string[] {
  const share = shareAtYahoo(i);
  if (share) return [share];
  const symbol = i.symbol.toUpperCase();
  if (Object.hasOwn(OTHERS, symbol)) return [OTHERS[symbol]];
  if (!/^[A-Z0-9]+$/.test(symbol)) return [];
  return [...(/^[A-Z]{6}$/.test(symbol) ? [`${symbol}=X`] : []), `${symbol}-USD`];
}

export async function chart(name: string, query: string, fetcher: typeof fetch): Promise<any> {
  let data: any;
  try {
    const res = await fetcher(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(name)}?${query}`, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(30_000) });
    data = await res.json();
  } catch { throw new BrokerError('Yahoo Finance could not be read.', 502); }
  if (data?.chart?.error?.code === 'Not Found') return null;
  const found = data?.chart?.result?.[0];
  if (!found) throw new BrokerError('Yahoo Finance could not be read.', 502);
  return found;
}

/** Days begin at midnight UTC, as at the broker. Yahoo's offset is today's, also for the other half of the year: hence the two hours. */
const dayStart = (t: number, offset: number) => Math.floor((t + offset + 2 * 3600) / DAY) * DAY;

export function barsOf(found: any, interval: KeptInterval): Candle[] {
  const q = found?.indicators?.quote?.[0];
  const { seconds } = INTERVALS[interval];
  const offset = Number(found?.meta?.gmtoffset ?? 0);
  const bars = new Map<number, Candle>();
  for (const [i, t] of (found?.timestamp ?? []).entries()) {
    const [open, high, low, close] = [q?.open?.[i], q?.high?.[i], q?.low?.[i], q?.close?.[i]].map((n) => (n > 0 ? Number(n.toPrecision(8)) : 0));
    if (!open || !high || !low || !close) continue;
    const time = interval === 'OneDay' ? dayStart(t, offset) : Math.floor(t / seconds) * seconds;
    bars.set(time, { time, open, high: Math.max(open, high, low, close), low: Math.min(open, high, low, close), close, ...(q.volume?.[i] > 0 ? { volume: q.volume[i] } : {}) });
  }
  return [...bars.values()].sort((a, b) => a.time - b.time);
}

/** The bars in another interval, beginning when the broker's begin */
function inInterval(bars: Candle[], interval: BaseInterval, first: number): Candle[] {
  if (interval === 'OneWeek') return join(bars, (c) => weekOf(c.time), (_, week) => (week * 7 + 4) * DAY);
  if (interval !== 'FourHours') return bars;
  const { seconds } = INTERVALS.FourHours;
  const start = first % seconds;
  return join(bars, (c) => Math.floor((c.time - start) / seconds), (_, n) => n * seconds + start);
}

/**
 * Puts older bars in front of the broker's. Where both have bars, they must be about the same, or differ by the same factor
 * (a split that only one of them counts): then the older ones are moved by it.
 */
export function inFront(broker: Candle[], older: Candle[], interval: BaseInterval): Candle[] {
  if (!broker.length || !older.length) return broker;
  const key = (t: number) => (interval === 'OneWeek' ? weekOf(t) : t);
  const closes = new Map(older.map((c) => [key(c.time), c.close]));
  // The first one may be cut off
  const ratios: number[] = [];
  for (let i = 1; i < broker.length && ratios.length < 5; i++) {
    const close = closes.get(key(broker[i].time));
    if (close) ratios.push(broker[i].close / close);
  }
  if (!ratios.length) return broker;
  const middle = median(ratios);
  if (ratios.some((r) => Math.abs(r / middle - 1) > 0.1)) return broker;
  const factor = Math.abs(middle - 1) < 0.03 ? 1 : middle;
  const to = (n: number) => (factor === 1 ? n : Number((n * factor).toPrecision(8)));
  const first = key(broker[0].time);
  const before = older.filter((c) => key(c.time) < first).map((c) => (factor === 1 ? c : { ...c, open: to(c.open), high: to(c.high), low: to(c.low), close: to(c.close) }));
  return [...before, ...broker].slice(-MAX_BARS);
}

interface Known { name: string; at: number }

/** Prices from before the broker's 1000 bars, from Yahoo Finance, only for what the user asks for. They are kept, and completed when they no longer reach the broker's. */
export class OlderPrices {
  private loading = new Set<number>();
  private known: Record<string, Known> | null = null;

  constructor(private store: Store, private bars: { candles(i: Instrument, interval: BaseInterval, count: number): Promise<Candle[]> }, private fetcher: typeof fetch = fetch, private now = () => Date.now()) {}

  private all(): Record<string, Known> { return (this.known ??= JSON.parse(this.store.setting('older-prices') ?? '{}')); }
  private remember(id: number, k: Known) {
    this.known = { ...this.all(), [id]: k };
    this.store.saveSetting('older-prices', JSON.stringify(this.known));
  }
  /** Those that have older prices */
  ids(): Set<number> { return new Set(Object.keys(this.all()).map(Number)); }

  async candles(instrument: Instrument, interval: BaseInterval, count: number): Promise<Candle[]> {
    const bars = await this.bars.candles(instrument, interval, count);
    const base = BASE[interval];
    const known = this.all()[instrument.id];
    if (!known || !base || count < BROKER_MAX || !bars.length) return bars;
    const older = this.store.olderCandles(instrument.id, base);
    // The app wasn't used for so long that bars are missing in between
    if ((older.at(-1)?.time ?? 0) < bars[0].time + 2 * INTERVALS[interval].seconds && this.now() - known.at > 6 * 3_600_000 && !this.loading.has(instrument.id)) {
      void this.download(instrument, known.name, [base]).catch(() => {});
    }
    return inFront(bars, inInterval(older, interval, bars[0].time), interval);
  }

  private async download(instrument: Instrument, name: string, intervals: KeptInterval[]) {
    this.loading.add(instrument.id);
    try {
      for (const i of intervals) {
        const bars = barsOf(await chart(name, `${KEPT[i].range()}&interval=${KEPT[i].name}`, this.fetcher), i);
        // All days come every time; of the others, those that Yahoo no longer has stay
        if (bars.length) this.store.saveOlderCandles(instrument.id, i, bars, i === 'OneDay');
      }
    } finally {
      this.loading.delete(instrument.id);
      this.remember(instrument.id, { name, at: this.now() });
    }
  }

  async add(instrument: Instrument): Promise<{ bars: number; from: string | null }> {
    if (instrument.id <= 0) throw new BrokerError('Older prices are only for what is on eToro.', 400);
    const broker = await this.bars.candles(instrument, 'OneDay', BROKER_MAX);
    // A year is enough to see whether it is the same thing
    const closes = new Map(broker.slice(-260).map((c) => [c.time, c.close]));
    let name: string | undefined;
    for (const candidate of yahooNames(instrument)) {
      const found = await chart(candidate, 'range=1y&interval=1d', this.fetcher);
      const ratios = (found ? barsOf(found, 'OneDay') : []).flatMap((c) => (closes.has(c.time) ? [closes.get(c.time)! / c.close] : []));
      if (ratios.length >= 5 && ratios.filter((r) => Math.abs(r - 1) < 0.03).length >= ratios.length * 0.9) { name = candidate; break; }
    }
    if (!name) throw new BrokerError(`Yahoo Finance has no prices that match those of ${instrument.symbol} on eToro, so nothing was added.`, 409);
    await this.download(instrument, name, Object.keys(KEPT) as KeptInterval[]);
    let [bars, oldest] = [0, Infinity];
    for (const i of Object.keys(BASE) as BaseInterval[]) {
      const own = i === 'OneDay' ? broker : await this.bars.candles(instrument, i, BROKER_MAX);
      const all = inFront(own, inInterval(this.store.olderCandles(instrument.id, BASE[i]!), i, own[0]?.time ?? 0), i);
      if (all.length <= own.length && all[0]?.time === own[0]?.time) continue;
      bars += all.filter((c) => c.time < own[0].time).length;
      oldest = Math.min(oldest, all[0].time);
    }
    return { bars, from: bars ? dateOf(oldest) : null };
  }
}

/** Dividends of shares and funds, kept for a day */
export class Dividends {
  private cache = new Map<string, { until: number; list: Promise<Dividend[]> }>();
  constructor(private fetcher: typeof fetch = fetch, private now = () => Date.now()) {}

  get(instrument: Instrument): Promise<Dividend[]> {
    const name = shareAtYahoo(instrument);
    if (!name) throw new BrokerError('Only shares and funds have dividends.', 400);
    const cached = this.cache.get(name);
    if (cached && cached.until > this.now()) return cached.list;
    const list = chart(name, `${KEPT.OneDay.range()}&interval=1d&events=div`, this.fetcher).then((found) => {
      if (!found) throw new BrokerError(`Yahoo Finance has no prices for ${instrument.symbol}.`, 404);
      return dividendsOf(found);
    });
    this.cache.set(name, { until: this.now() + DAY * 1000, list });
    list.catch(() => this.cache.delete(name));
    return list;
  }
}

export function dividendsOf(found: any): Dividend[] {
  const bars = barsOf(found, 'OneDay');
  const offset = Number(found?.meta?.gmtoffset ?? 0);
  return Object.values<any>(found?.events?.dividends ?? {}).flatMap((d): Dividend[] => {
    const time = dayStart(Number(d.date), offset);
    const before = bars.filter((c) => c.time < time).at(-1);
    const factor = before && d.amount > 0 ? 1 - d.amount / before.close : 0;
    return factor > 0 ? [{ time, factor }] : [];
  }).sort((a, b) => a.time - b.time);
}
