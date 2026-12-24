import { fearGreed, memberParts, type FearGreed, type FearGreedPoint, type Series } from '../shared/fearGreed';
import { isCoin } from '../shared/decimals';
import type { Instrument } from '../shared/types';
import type { Breadth } from './breadth';
import type { Fred, SettingStore } from './fred';

const HOUR = 3_600_000;
/** alternative.me's index is daily; CNN's moves during the day, the estimate with the prices of the hour */
const CRYPTO_FRESH = 3 * HOUR;
const STOCKS_FRESH = HOUR;
/** Free, no key; alternative.me asks to be named as the source */
const CRYPTO_URL = 'https://api.alternative.me/fng/?limit=0&format=json';
const YAHOO = 'https://query1.finance.yahoo.com/v8/finance/chart/';
/** From 2010: a year of ranks needs a year and a half of prices before it */
const FROM = 1262304000;

interface Needs {
  store: SettingStore;
  breadth: Breadth | null;
  fred: Fred | null;
  /** SPY's put/call ratio by day, as far as it has been collected */
  putCall?: () => Series;
  fetcher?: typeof fetch;
  now?: () => number;
}

/** The Fear & Greed indicator below the chart (the user's wish, 2026-12-19): alternative.me's for coins, an estimate of CNN's for the rest */
export class FearGreeds {
  private asked = new Map<string, Promise<unknown>>();
  constructor(private n: Needs) {}

  private get fetcher() { return this.n.fetcher ?? fetch; }
  private now() { return (this.n.now ?? Date.now)(); }

  async of(i: Instrument): Promise<FearGreed> {
    if (isCoin(i.symbol, i)) return { kind: 'crypto', points: await this.cached('fng-crypto', CRYPTO_FRESH, () => this.crypto()) };
    if (!this.n.breadth) return { kind: 'none', reason: 'No Fear & Greed in the simulator' };
    return { kind: 'stocks', points: await this.cached('fng-stocks', STOCKS_FRESH, () => this.stocks()) };
  }

  /** Saved for `fresh` ms; one reading at a time; an old one is better than none when the source fails */
  private async cached<T>(key: string, fresh: number, read: () => Promise<T>): Promise<T> {
    let saved: { at: number; points: T } | null = null;
    try { saved = JSON.parse(this.n.store.setting(key) ?? 'null'); } catch { /* read again */ }
    if (saved && this.now() - saved.at < fresh) return saved.points;
    let running = this.asked.get(key) as Promise<T> | undefined;
    if (!running) {
      running = read().then((points) => {
        this.n.store.saveSetting(key, JSON.stringify({ at: this.now(), points }));
        return points;
      }).finally(() => this.asked.delete(key));
      this.asked.set(key, running);
    }
    try { return await running; } catch (e) { if (saved) return saved.points; throw e; }
  }

  private async json(url: string): Promise<any> {
    const res = await this.fetcher(url, { headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  private async crypto(): Promise<Series> {
    const data = (await this.json(CRYPTO_URL).catch((e: Error) => { throw new Error(`alternative.me could not be read (${e.message})`); }))?.data ?? [];
    const points: Series = data.map((d: { timestamp: string; value: string }) => [Number(d.timestamp), Number(d.value)] as [number, number])
      .filter(([t, v]: [number, number]) => Number.isFinite(t) && Number.isFinite(v)).sort((a: [number, number], b: [number, number]) => a[0] - b[0]);
    if (!points.length) throw new Error('alternative.me sent no figures');
    return points;
  }

  /** Daily closes, adjusted for dividends where Yahoo has them (funds) */
  private async yahoo(symbol: string): Promise<Series> {
    const data = await this.json(`${YAHOO}${encodeURIComponent(symbol)}?period1=${FROM}&period2=${Math.floor(this.now() / 1000)}&interval=1d`)
      .catch((e: Error) => { throw new Error(`Yahoo's ${symbol} could not be read (${e.message})`); });
    const r = data?.chart?.result?.[0];
    const closes: (number | null)[] = r?.indicators?.adjclose?.[0]?.adjclose ?? r?.indicators?.quote?.[0]?.close ?? [];
    return (r?.timestamp ?? []).flatMap((t: number, k: number) => ((closes[k] ?? 0) > 0 ? [[t, closes[k]!] as [number, number]] : []));
  }

  private async stocks(): Promise<FearGreedPoint[]> {
    const [spx, vix, stocks, bonds, members, junk] = await Promise.all([
      this.yahoo('^GSPC'), this.yahoo('^VIX'), this.yahoo('SPY'), this.yahoo('TLT'),
      this.n.breadth!.memberCloses().catch(() => []),
      this.junk().catch(() => [] as Series),
    ]);
    const { strength, breadth } = memberParts(members);
    const points = fearGreed({ spx, vix, stocks, bonds, junk, strength, breadth, putCall: this.n.putCall?.() });
    if (!points.length) throw new Error('Too few prices for Fear & Greed');
    const round = (v: number) => Math.round(v * 10) / 10;
    return points.map((p) => ({ time: p.time, score: round(p.score), parts: Object.fromEntries(Object.entries(p.parts).map(([k, v]) => [k, round(v!)])) }));
  }

  /** High yield over investment grade, both ICE BofA option-adjusted spreads at FRED (which has only their last three years) */
  private async junk(): Promise<Series> {
    if (!this.n.fred) return [];
    const [high, grade] = await Promise.all([this.n.fred.points('BAMLH0A0HYM2'), this.n.fred.points('BAMLC0A0CM')]);
    const g = new Map(grade.map((p) => [p.time, p.value]));
    return high.flatMap((p) => (g.has(p.time) ? [[p.time, p.value - g.get(p.time)!] as [number, number]] : []));
  }
}
