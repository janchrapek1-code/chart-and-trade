import { CAPS } from '../shared/external';
import { INTERVALS, type BaseInterval, type Candle } from '../shared/types';
import { BrokerError } from './broker';
import { join, weekOf } from './candles';
import type { Point, SettingStore } from './fred';

/** Stablecoins have years of their own here, before CoinMarketCap's */
const LLAMA = 'https://stablecoins.llama.fi/stablecoincharts/all';
const API = 'https://api.coinmarketcap.com/data-api';
const DAY = 86400;
const SIZES = { '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': DAY } as const;
type Size = keyof typeof SIZES;
/** Each bar is made of the values within it: of the finer ones as far back as they go, before that of the others */
const LAYERS: Record<Exclude<BaseInterval, 'OneWeek'>, Size[]> = { OneMinute: ['5m'], FiveMinutes: ['5m'], FifteenMinutes: ['5m', '15m'], OneHour: ['15m', '1h'], FourHours: ['1h', '4h'], OneDay: ['4h', '1d'] };
/** In the ten largest at some time since December 2023, as far as they might not be among the 25 largest now: DOGE, ADA, AVAX, DOT, TON, LINK, SHIB, MATIC, LTC, BCH, XLM, SUI */
const FORMER = [74, 2010, 5805, 6636, 11419, 1975, 5994, 3890, 2, 1831, 512, 20947];

/** Their share is of all crypto; those of the others are without stablecoins */
const STABLE = new Set(['USDT', 'USDC', 'DAI', 'USDS', 'USDE', 'PYUSD', 'RLUSD', 'USD1', 'USDG', 'USDD', 'TUSD', 'FDUSD', 'BUSD', 'USDY', 'GHO', 'FRAX']);
/** USDT and USDC, the only ones among the ten largest since December 2023 */
const LARGE_STABLE = new Set([825, 3408]);

interface World { time: number; total: number; btc: number; eth: number }
interface Coin { id: number; name: string; cap: number }
interface Live extends World { stable: number; coins: Map<string, Coin>; largest: Coin[] }
/** share = of what is left without stablecoins, Bitcoin and Ethereum, the part outside the ten largest */
interface Rest { time: number; share: number }

const LABELS: Record<string, string> = Object.fromEntries(Object.entries(CAPS).filter(([name]) => !name.includes('.')));
const split = (symbol: string) => { const [, name, share] = /^([A-Z0-9]+)(\.D)?\.CAP$/.exec(symbol.toUpperCase())!; return { name, share: !!share }; };

/** Between two known values a straight line; null before the first one */
export function between<T extends { time: number }>(list: T[], time: number, value: (t: T) => number): number | null {
  let [low, high] = [0, list.length];
  while (low < high) { const mid = (low + high) >> 1; if (list[mid].time <= time) low = mid + 1; else high = mid; }
  const [a, b] = [list[low - 1], list[low]];
  if (!a) return null;
  return b ? value(a) + ((value(b) - value(a)) * (time - a.time)) / (b.time - a.time) : value(a);
}

/** From one value to the next. Highs and lows between them aren't known. */
export const pointBars = (points: Point[], seconds: number): Candle[] => join(
  points.slice(1).map((b, i) => ({ time: points[i].time, open: points[i].value, high: Math.max(points[i].value, b.value), low: Math.min(points[i].value, b.value), close: b.value })),
  (c) => Math.floor(c.time / seconds), (_, k) => k * seconds,
);

/**
 * Market values of all coins without stablecoins and of single ones, like TradingView's CRYPTOCAP, in billions of dollars; with .D as a percentage of the total,
 * which has stablecoins only for their own share.
 * From CoinMarketCap's website, whose feed is undocumented.
 */
export class MarketCap {
  private cache = new Map<string, { until: number; value: Promise<any> }>();
  private queue: Promise<unknown> = Promise.resolve();
  private now_: Live | null = null;
  private rest: { day: number; list: Rest[] } | null = null;
  private starts = new Map<string, { day: number; value: number }>();
  private asked = new Map<string, number>();

  constructor(private fetcher: typeof fetch, private now: () => number, private store: SettingStore, private gap = 120) {}

  private get(path: string): Promise<any> {
    const run = this.queue.then(async () => {
      try {
        const res = await this.fetcher(`${API}/${path}`, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(15_000) });
        const data: any = await res.json();
        if (!data?.data || String(data.status?.error_code ?? '0') !== '0') throw new Error();
        return data.data;
      } catch { throw new BrokerError('CoinMarketCap could not be read.', 502); }
    });
    this.queue = run.catch(() => {}).then(() => new Promise((r) => setTimeout(r, this.gap)));
    return run;
  }

  private cached<T>(key: string, ms: number, load: () => Promise<T>): Promise<T> {
    const now = this.now();
    for (const [k, c] of this.cache) if (c.until < now) this.cache.delete(k);
    const known = this.cache.get(key);
    if (known) return known.value;
    const value = load();
    this.cache.set(key, { until: now + ms, value });
    value.catch(() => this.cache.delete(key));
    return value;
  }

  private today = () => Math.floor(this.now() / 1000 / DAY) * DAY;
  /** Finished values don't change, so the larger the steps, the less often they are asked for; at midnight all are */
  private history = <T>(key: string, size: Size, load: () => Promise<T>) => this.cached(`${key}|${size}|${this.today()}`, Math.min(SIZES[size] * 250, 3_600_000), load);

  private live(): Promise<Live> {
    return this.cached('live', 30_000, async () => {
      const all = await this.get('v3/global-metrics/quotes/latest');
      const list: any[] = (await this.get('v3/cryptocurrency/listing?start=1&limit=300&sortBy=market_cap&sortType=desc&convert=USD&cryptoType=all&tagType=all')).cryptoCurrencyList;
      const largest = list.map((c): Coin & { symbol: string } => ({ id: c.id, symbol: String(c.symbol).toUpperCase(), name: c.name, cap: Number(c.quotes[0].marketCap) })).sort((a, b) => b.cap - a.cap);
      const coins = new Map<string, Coin>();
      for (const c of largest) if (!coins.has(c.symbol)) coins.set(c.symbol, c);
      const total = Number(all.quotes[0].totalMarketCap);
      this.now_ = { time: Math.floor(this.now() / 1000), total, btc: total - Number(all.quotes[0].altcoinMarketCap), eth: (total * Number(all.ethDominance)) / 100, stable: Number(all.stablecoinMarketCap), coins, largest };
      return this.now_;
    });
  }

  private world(size: Size): Promise<World[]> {
    return this.history('world', size, async () => {
      const step = SIZES[size];
      const end = Math.floor(this.now() / 1000 / step) * step;
      const found: World[] = [];
      // 2200 at once at most; days back to 2015
      for (let part = size === '1d' ? 1 : 0; part >= 0; part--) {
        const data = await this.get(`v3/global-metrics/quotes/historical?format=chart_crypto_details&interval=${size}&timeStart=${end - (part + 1) * 2100 * step + step}&timeEnd=${end - part * 2100 * step}`);
        for (const q of data.quotes ?? []) {
          const total = Number(q.quote[0].totalMarketCap);
          if (total > 0) found.push({ time: Date.parse(q.timestamp) / 1000, total, btc: (total * q.btcDominance) / 100, eth: (total * q.ethDominance) / 100 });
        }
      }
      return found.sort((a, b) => a.time - b.time).filter((w, i, l) => w.time !== l[i - 1]?.time);
    });
  }

  private coin(id: number, size: Size): Promise<Point[]> {
    return this.history(`coin${id}`, size, async () => ((await this.get(`v3.3/cryptocurrency/detail/chart?id=${id}&interval=${size}&range=All`)).points ?? [])
      .map((p: any) => ({ time: Number(p.s), value: Number(p.v[2]) })).filter((p: Point) => p.value > 0 && p.time % SIZES[size] === 0));
  }

  /** Weeks since June 2022, days of the last year; before that from DefiLlama, since November 2017, when there were hardly any */
  private stable(): Promise<Point[]> {
    return this.cached(`stable|${this.today()}`, 3 * 3_600_000, async () => {
      const read = async (range: string): Promise<Point[]> => (await this.get(`v4/global-metrics/quotes/historical?range=${range}&convertId=2781`)).points.map((p: any) => ({ time: Number(p.timestamp), value: Number(p.stableValue) })).filter((p: Point) => p.value > 0);
      const [weeks, days] = [await read('all'), await read('1y')];
      const known = [...weeks.filter((p) => p.time < (days[0]?.time ?? Infinity)), ...days];
      return [...(await this.early().catch(() => [])).filter((p) => p.time < (known[0]?.time ?? 0)), ...known];
    });
  }

  private async early(): Promise<Point[]> {
    const res = await this.fetcher(LLAMA, { signal: AbortSignal.timeout(15_000) });
    const rows: any[] = await res.json();
    const found = rows.map((r) => ({ time: Number(r.date), value: Object.values(r.totalCirculatingUSD as Record<string, number>).reduce((a, v) => a + v, 0) })).filter((p) => p.value > 0);
    return found.length ? [{ time: 0, value: 0 }, ...found] : [];
  }

  /** Once a day, from the days of all coins that were among the ten largest: which these were changes with time */
  private async others(): Promise<Rest[]> {
    const day = this.today();
    if (!this.rest) {
      const saved = this.store.setting('cap-others-2');
      if (saved) this.rest = JSON.parse(saved);
    }
    if (this.rest?.day === day) return this.rest.list;
    return this.cached('others', 3_600_000, async () => {
      const { largest } = await this.live();
      const stable = await this.stable();
      const ids = [...new Set([...largest.slice(0, 25).map((c) => c.id), ...FORMER])].filter((id) => id !== 1 && id !== 1027);
      const caps: { id: number; days: Map<number, number> }[] = [];
      for (const id of ids) caps.push({ id, days: new Map((await this.coin(id, '1d')).map((p) => [p.time, p.value])) });
      const first = Math.min(...caps.flatMap((c) => [...c.days.keys()].slice(0, 1)));
      const list = (await this.world('1d')).filter((w) => w.time >= first).flatMap((w): Rest[] => {
        const at = caps.map((c) => ({ id: c.id, cap: c.days.get(w.time) ?? 0 }));
        const ten = tenWithoutStable(at);
        const alt = w.total - w.btc - w.eth - (between(stable, w.time, (p) => p.value) ?? Infinity);
        // A day that is still missing for some coins would count them to the others
        return at.filter((c) => c.cap).length >= ids.length / 2 && alt > ten ? [{ time: w.time, share: (alt - ten) / alt }] : [];
      });
      if (!list.length) throw new BrokerError('CoinMarketCap could not be read.', 502);
      this.rest = { day, list };
      this.store.saveSetting('cap-others-2', JSON.stringify(this.rest));
      return list;
    });
  }

  private liveValue(symbol: string, l: Live): number | null {
    const { name, share } = split(symbol);
    const all = l.total - l.stable;
    const value = Object.hasOwn(LABELS, name) ? all - without(name, l) - (name === 'OTHERS' ? tenWithoutStable(l.largest.filter((c) => c.id !== 1 && c.id !== 1027)) : 0)
      : name === 'BTC' ? l.btc : name === 'ETH' ? l.eth : l.coins.get(name)?.cap;
    return value ? tidy(share ? (value / (STABLE.has(name) ? l.total : all)) * 100 : value / 1e9) : null;
  }

  private async points(symbol: string, size: Size): Promise<Point[]> {
    const { name, share } = split(symbol);
    const world = await this.world(size);
    const stable = STABLE.has(name) || (!share && !Object.hasOwn(LABELS, name)) ? [] : await this.stable();
    const all = (w: World) => { const s = between(stable, w.time, (p) => p.value); return s === null ? null : w.total - s; };
    let value: (w: World) => number | null;
    if (Object.hasOwn(LABELS, name)) {
      const rest = name === 'OTHERS' ? await this.others() : null;
      value = (w) => {
        // Ethereum's value isn't known before October 2020
        if (!w.eth && without(name, { ...w, eth: 1 }) > w.btc) return null;
        const [sum, part] = [all(w), rest ? between(rest, w.time, (r) => r.share) : 1];
        return sum === null || part === null ? null : (sum - without(name, w)) * part;
      };
    } else if (name === 'BTC' || name === 'ETH') {
      value = (w) => (name === 'BTC' ? w.btc : w.eth);
    } else {
      const coin = (await this.live()).coins.get(name);
      if (!coin) return [];
      const own = await this.coin(coin.id, size);
      if (!share) return own.map((p) => ({ time: p.time, value: tidy(p.value / 1e9) }));
      const byTime = new Map(own.map((p) => [p.time, p.value]));
      value = (w) => byTime.get(w.time) ?? null;
    }
    return world.flatMap((w) => {
      const [v, whole] = [value(w), !share || STABLE.has(name) ? w.total : all(w)];
      return v && v > 0 && whole ? [{ time: w.time, value: tidy(share ? (v / whole) * 100 : v / 1e9) }] : [];
    });
  }

  async name(symbol: string): Promise<string | null> {
    const { name, share } = split(symbol);
    const label = LABELS[name] ?? (await this.live()).coins.get(name)?.name;
    return label ? (share ? `${LABELS[name] ? label : `${label} market cap`} (% of ${STABLE.has(name) ? 'all crypto' : 'crypto without stablecoins'})` : `${LABELS[name] ? label : `${label} market cap`} (billions of dollars)`) : null;
  }

  /** What is known, asking for newer values in the background. previous = at midnight UTC, when TradingView's days begin too. */
  latest(symbol: string): { value: number; time: number; previous: number | null } | null {
    void this.live().catch(() => {});
    const day = this.today();
    if (this.starts.get(symbol)?.day !== day && this.now() - (this.asked.get(symbol) ?? -Infinity) > 60_000) {
      this.asked.set(symbol, this.now());
      // The days of single coins come late, their hours don't
      void this.points(symbol, '1h').then((list) => { const p = list.find((x) => x.time === day); if (p) this.starts.set(symbol, { day, value: p.value }); }).catch(() => {});
    }
    const value = this.now_ && this.liveValue(symbol, this.now_);
    const start = this.starts.get(symbol);
    return value ? { value, time: this.now_!.time, previous: start?.day === day ? start.value : null } : null;
  }

  async bars(symbol: string, interval: BaseInterval): Promise<Candle[]> {
    if (interval === 'OneWeek') return join(await this.bars(symbol, 'OneDay'), (c) => weekOf(c.time), (_, week) => (week * 7 + 4) * DAY);
    const [fine, ...more] = LAYERS[interval];
    let points = await this.points(symbol, fine);
    for (const size of more) {
      const start = points[0]?.time ?? Infinity;
      points = [...(await this.points(symbol, size)).filter((p) => p.time < start), ...points];
    }
    const live = await this.live();
    const value = this.liveValue(symbol, live);
    if (value && live.time > (points.at(-1)?.time ?? Infinity)) points.push({ time: live.time, value });
    return pointBars(points, INTERVALS[interval].seconds);
  }
}

/** Bitcoin and Ethereum, as far as the total is without them */
const without = (name: string, w: World) => (name === 'TOTAL' || name === 'TOTALES' ? 0 : name === 'TOTAL2' ? w.btc : w.btc + w.eth);
/** Of the ten largest, those beside Bitcoin, Ethereum and stablecoins: these are taken off with all the others of their kind */
const tenWithoutStable = (coins: { id: number; cap: number }[]) => [...coins].sort((a, b) => b.cap - a.cap).slice(0, 8).filter((c) => !LARGE_STABLE.has(c.id)).reduce((a, c) => a + c.cap, 0);
const tidy = (n: number) => Number(n.toPrecision(8));
