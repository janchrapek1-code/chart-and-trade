import { INTERVALS, type BaseInterval, type Candle } from '../shared/types';
import { BrokerError } from './broker';
import { join, weekOf } from './candles';
import type { SettingStore } from './fred';

const DAY = 86400;
const SPARK = 'https://query1.finance.yahoo.com/v7/finance/spark';
/** The shares in the index today, with the day each joined. Kept up to date by volunteers from Wikipedia. */
const MEMBERS = 'https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv';
const SAVED = 'spx-members';
/** Stands for the share of rising shares among LENGTHS */
const RISING = 0;
const ALL = [20, 50, 100, 200];
const LENGTHS: Record<string, number> = { S5TW: 20, S5FI: 50, S5OH: 100, S5TH: 200, SPXUP: RISING };
/** Yahoo keeps the middle ones for 60 days, but refuses to give all 60 for shares with a new ticker */
const BARS = { OneMinute: ['1m', '5d'], FiveMinutes: ['5m', '1mo'], FifteenMinutes: ['15m', '1mo'], OneHour: ['1h', '2y'] } as const;
const lengthOf = (symbol: string) => LENGTHS[symbol.toUpperCase().replace(/\.YF$/, '')];

export interface Member { yahoo: string; since: number }
/** sums[i] = all closes before the one at i together */
export interface Closes { days: number[]; closes: number[]; sums: number[] }
export interface Price { time: number; price: number }
/** Percent above each average, by its length. RISING = how many of those that changed since the day before have risen, from 0 to 1. */
export interface Share { time: number; values: Record<number, number> }

/** Names can have commas within quotes */
export const readMembers = (csv: string): Member[] => {
  const cells = (line: string) => [...line.matchAll(/("(?:[^"]|"")*"|[^,]*)(?:,|$)/g)].map((m) => m[1]);
  const [head, ...rows] = csv.trim().split(/\r?\n/).map(cells);
  const [symbol, added] = [head.indexOf('Symbol'), head.indexOf('Date added')];
  if (symbol < 0 || added < 0) return [];
  return rows.filter((r) => /^[A-Z.]+$/.test(r[symbol])).map((r) => ({ yahoo: r[symbol].replace('.', '-'), since: Date.parse(r[added]) / 1000 || 0 }));
};

export function closesOf(prices: Price[]): Closes {
  const byDay = new Map(prices.map((p) => [Math.floor(p.time / DAY) * DAY, p.price]));
  const [days, closes] = [[...byDay.keys()], [...byDay.values()]];
  const sums = [0];
  for (const c of closes) sums.push(sums.at(-1)! + c);
  return { days, closes, sums };
}

/** Counts the shares above their averages at each time. The average has the closes of the days before and the price itself, as on TradingView. */
export class Counter {
  private counts = new Map<number, number[]>();
  private moves = new Map<number, { up: number; down: number }>();

  add(own: Closes, since: number, prices: Price[]) {
    let before = 0;
    for (const { time, price } of prices) {
      const day = Math.floor(time / DAY) * DAY;
      if (day < since) continue;
      while (own.days[before] < day) before++;
      // A split that the closes don't have yet
      const last = own.closes[before - 1];
      if (!last || price / last > 1.9 || price / last < 0.53) continue;
      let c = this.counts.get(time);
      if (!c) { c = ALL.map(() => 0).concat(ALL.map(() => 0)); this.counts.set(time, c); }
      const moved = this.moves.get(time) ?? { up: 0, down: 0 };
      this.moves.set(time, moved);
      if (price > last) moved.up++;
      if (price < last) moved.down++;
      ALL.forEach((n, i) => {
        if (before < n - 1) return;
        c[ALL.length + i]++;
        if (price > (own.sums[before] - own.sums[before - n + 1] + price) / n) c[i]++;
      });
    }
  }

  /** Without times at which only a few have a price */
  result(): Share[] {
    const usual = ALL.map(() => 0);
    let usualMoves = 0;
    return [...this.counts].sort((a, b) => a[0] - b[0]).flatMap(([time, c]) => {
      const values: Record<number, number> = {};
      ALL.forEach((n, i) => {
        const total = c[ALL.length + i];
        if (!total || total < usual[i] * 0.8) return;
        usual[i] = total;
        values[n] = Number(((100 * c[i]) / total).toFixed(2));
      });
      const { up, down } = this.moves.get(time)!;
      if (up + down && up + down >= usualMoves * 0.8) {
        usualMoves = up + down;
        values[RISING] = Number((up / usualMoves).toFixed(4));
      }
      return Object.keys(values).length ? [{ time, values }] : [];
    });
  }
}

/** Each bar begins where the last one ended: what the share was in between isn't known */
export function shareBars(shares: Share[], n: number): Candle[] {
  let before: number | undefined;
  return shares.flatMap(({ time, values }) => {
    const close = values[n];
    if (close === undefined) return [];
    const open = before ?? close;
    before = close;
    return [{ time, open, high: Math.max(open, close), low: Math.min(open, close), close }];
  });
}

/** How many percent of the S&P 500's shares are above their average of 20, 50, 100 or 200 days (S5TW, S5FI, S5OH, S5TH), and how many rise (SPXUP), from Yahoo's prices of all of them */
export class Breadth {
  private base: { day: number; members: Member[]; closes: Map<string, Closes>; shares: Share[] } | null = null;
  private loading: Promise<NonNullable<Breadth['base']>> | null = null;
  private live: { at: number; share: Share | null } = { at: -Infinity, share: null };
  private updating: Promise<void> | null = null;
  private short = new Map<string, { until: number; value: Promise<Share[]> }>();

  constructor(private fetcher: typeof fetch, private now: () => number, private store: SettingStore) {}

  private async read(url: string): Promise<Response> {
    let res: Response;
    try { res = await this.fetcher(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20_000) }); } catch { throw new BrokerError('The prices of the S&P 500 could not be read.', 502); }
    if (!res.ok) throw new BrokerError(`The prices of the S&P 500 could not be read (HTTP ${res.status}).`, 502);
    return res;
  }

  private async members(): Promise<Member[]> {
    const found = await this.read(MEMBERS).then((r) => r.text()).then(readMembers, () => []);
    if (found.length > 450) { this.store.saveSetting(SAVED, JSON.stringify(found)); return found; }
    const saved = this.store.setting(SAVED);
    if (!saved) throw new BrokerError('The list of the shares in the S&P 500 could not be read.', 502);
    return JSON.parse(saved);
  }

  /** 20 shares per request, a few requests at a time */
  private async spark(members: Member[], range: string, interval: string, use: (m: Member, response: any) => void) {
    const parts = Array.from({ length: Math.ceil(members.length / 20) }, (_, i) => members.slice(i * 20, i * 20 + 20));
    const run = async () => {
      for (let part = parts.shift(); part; part = parts.shift()) {
        const data: any = await (await this.read(`${SPARK}?symbols=${part.map((m) => m.yahoo).join(',')}&range=${range}&interval=${interval}`)).json();
        const found = new Map<string, any>((data?.spark?.result ?? []).map((r: any) => [r.symbol, r.response?.[0]]));
        for (const m of part) if (found.get(m.yahoo)) use(m, found.get(m.yahoo));
      }
    };
    await Promise.all([run(), run(), run(), run()]);
  }

  private prices = (response: any): Price[] => (response.timestamp ?? []).flatMap((time: number, i: number) => {
    const price = response.indicators?.quote?.[0]?.close?.[i];
    return price > 0 ? [{ time, price }] : [];
  });

  /** Ten years of closes, once a day: after a split all of them change */
  private async history() {
    const day = Math.floor(this.now() / 1000 / DAY);
    if (this.base?.day === day) return this.base;
    this.loading ??= (async () => {
      const members = await this.members();
      const closes = new Map<string, Closes>();
      const counter = new Counter();
      await this.spark(members, '10y', '1d', (m, r) => {
        const own = closesOf(this.prices(r));
        closes.set(m.yahoo, own);
        counter.add(own, m.since, own.days.map((time, i) => ({ time, price: own.closes[i] })));
      });
      this.short.clear();
      this.base = { day, members, closes, shares: counter.result() };
      return this.base;
    })().finally(() => { this.loading = null; });
    return this.loading;
  }

  private async update() {
    const { members, closes } = await this.history();
    const counter = new Counter();
    let newest = 0;
    const found: [Member, Price][] = [];
    await this.spark(members, '1d', '1d', (m, r) => {
      const [price, time] = [r.meta?.regularMarketPrice, r.meta?.regularMarketTime];
      if (price > 0 && time > 0) { found.push([m, { price, time }]); newest = Math.max(newest, time); }
    });
    const today = Math.floor(newest / DAY) * DAY;
    // Before its first trade of the day, a share counts with its last close
    for (const [m, p] of found) if (closes.has(m.yahoo) && p.time > newest - 7 * DAY) counter.add(closes.get(m.yahoo)!, m.since, [{ time: today, price: p.price }]);
    const [share] = counter.result();
    if (share) this.live.share = { ...share, time: newest };
  }

  /** New York trades between 13:30 and 21:00 UTC, in winter from 14:30. Yahoo is asked 26 times for this, so not more often than every three minutes. */
  private fresh() {
    const d = new Date(this.now());
    const minute = d.getUTCHours() * 60 + d.getUTCMinutes();
    return ![0, 6].includes(d.getUTCDay()) && minute >= 805 && minute <= 1290 ? 180_000 : 3_600_000;
  }

  private refresh(): Promise<void> {
    if (this.now() - this.live.at <= (this.live.share ? this.fresh() : 60_000)) return this.updating ?? Promise.resolve();
    this.live.at = this.now();
    this.updating ??= this.update().finally(() => { this.updating = null; });
    return this.updating;
  }

  /** Each member's daily closes of ten years and the day it joined, for Fear & Greed */
  async memberCloses(): Promise<{ days: number[]; closes: number[]; since: number }[]> {
    const { members, closes } = await this.history();
    return members.flatMap((m) => { const c = closes.get(m.yahoo); return c ? [{ days: c.days, closes: c.closes, since: m.since }] : []; });
  }

  /** What is known; newer prices are asked for in the background */
  latest(symbol: string): { value: number; previous: number | null; time: number } | null {
    void this.refresh().catch(() => {});
    const n = lengthOf(symbol);
    const { share } = this.live;
    if (!share || share.values[n] === undefined) return null;
    const today = Math.floor(share.time / DAY) * DAY;
    return { value: share.values[n], previous: this.base?.shares.findLast((s) => s.time < today && s.values[n] !== undefined)?.values[n] ?? null, time: share.time };
  }

  private async shortShares(interval: keyof typeof BARS): Promise<Share[]> {
    const { members, closes } = await this.history();
    const known = this.short.get(interval);
    if (known && known.until > this.now()) return known.value;
    const { seconds } = INTERVALS[interval];
    const [size, range] = BARS[interval];
    const value = (async () => {
      const counter = new Counter();
      const all: [Member, Map<number, number>][] = [];
      const times = new Set<number>();
      await this.spark(members, range, size, (m, r) => {
        const own = new Map(this.prices(r).map((p) => [Math.floor(p.time / seconds) * seconds, p.price]));
        for (const t of own.keys()) times.add(t);
        all.push([m, own]);
      });
      const sorted = [...times].sort((a, b) => a - b);
      for (const [m, own] of all) {
        // In a bar without trades, the price stays
        let price = 0;
        const prices = sorted.flatMap((time) => { price = own.get(time) ?? price; return price ? [{ time, price }] : []; });
        if (closes.has(m.yahoo)) counter.add(closes.get(m.yahoo)!, m.since, prices);
      }
      return counter.result();
    })();
    this.short.set(interval, { until: this.now() + Math.max(this.fresh(), 600_000), value });
    value.catch(() => this.short.delete(interval));
    return value;
  }

  async bars(symbol: string, interval: BaseInterval): Promise<Candle[]> {
    if (interval === 'OneWeek') return join(await this.bars(symbol, 'OneDay'), (c) => weekOf(c.time), (_, week) => (week * 7 + 4) * DAY);
    if (interval === 'FourHours') return join(await this.bars(symbol, 'OneHour'), (c) => Math.floor(c.time / INTERVALS.FourHours.seconds), (_, k) => k * INTERVALS.FourHours.seconds);
    const shares = interval === 'OneDay' ? (await this.history()).shares : await this.shortShares(interval);
    void this.refresh().catch(() => {});
    const { share } = this.live;
    const time = share ? Math.floor((share.time - (interval === 'OneDay' ? 0 : 1)) / INTERVALS[interval].seconds) * INTERVALS[interval].seconds : 0;
    // The newest bar has the newest prices
    return shareBars(share && time >= (shares.at(-1)?.time ?? 0) ? [...shares.filter((s) => s.time < time), { ...share, time }] : shares, lengthOf(symbol));
  }
}
