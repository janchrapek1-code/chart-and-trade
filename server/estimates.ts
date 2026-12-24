import { expectedGrowth, yearEstimates, type Forecast, type YearEstimate } from '../shared/estimates';
import type { Store } from './store';

/** Estimates change slowly, and the free key allows 25 requests a day */
const FRESH = 7 * 86_400_000;
/** After the day's limit or a failure nothing is asked for this long */
const WAIT = 3_600_000;

/**
 * Analysts' revenue estimates from Alpha Vantage (the user's wish, 2026-12-21), with the user's free key. Asked only for the
 * ticker whose hint is open, kept a week in setting `estimates-…` (not in backups). The key is never logged or passed on.
 */
export class Estimates {
  private asked = new Map<string, Promise<Forecast>>();
  private waitUntil = 0;
  private waiting: 'limit' | 'unread' = 'unread';

  constructor(private store: Store, private key: string, private fetcher: typeof fetch = fetch, private now = () => Date.now()) {}

  private saved(symbol: string): { at: number; years: YearEstimate[] } | null {
    try { return JSON.parse(this.store.setting(`estimates-${symbol}`) ?? 'null'); } catch { return null; }
  }
  /** The estimates themselves; kept ones without earnings (from before 2026-12-21) are asked for again */
  async years(symbol: string, name: string): Promise<YearEstimate[] | null> {
    const s = this.saved(symbol);
    if (s?.years.length && !s.years.some((y) => y.eps !== undefined)) this.store.saveSetting(`estimates-${symbol}`, JSON.stringify({ at: 0, years: s.years }));
    await this.of(symbol, name);
    return this.saved(symbol)?.years ?? null;
  }
  private growth(years: YearEstimate[], reported?: YearEstimate): Forecast {
    return { growth: expectedGrowth(years, this.now(), reported) };
  }

  /** name = its ticker at Alpha Vantage; reported = the newest fiscal year's revenue at the SEC */
  of(symbol: string, name: string, reported?: YearEstimate): Promise<Forecast> {
    const s = this.saved(symbol);
    const kept: Forecast | undefined = s ? this.growth(s.years, reported) : undefined;
    if (s && this.now() - s.at < FRESH) return Promise.resolve(kept!);
    if (!this.key) return Promise.resolve(kept ?? { problem: 'no-key' });
    if (this.now() < this.waitUntil) return Promise.resolve(kept ?? { problem: this.waiting });
    let asked = this.asked.get(symbol);
    if (!asked) {
      asked = this.read(symbol, name, reported).catch((): Forecast => {
        this.waitUntil = this.now() + WAIT;
        return kept ?? { problem: this.waiting };
      }).finally(() => this.asked.delete(symbol));
      this.asked.set(symbol, asked);
    }
    return asked;
  }

  private async read(symbol: string, name: string, reported?: YearEstimate): Promise<Forecast> {
    this.waiting = 'unread';
    const res = await this.fetcher(`https://www.alphavantage.co/query?function=EARNINGS_ESTIMATES&symbol=${encodeURIComponent(name)}&apikey=${encodeURIComponent(this.key)}`,
      { headers: { 'user-agent': 'chart-and-trade', accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data: any = await res.json();
    // Its refusals come as a text in place of the figures
    const note = String(data?.Information ?? data?.Note ?? '');
    if (note) { if (/limit|per day|premium/i.test(note)) this.waiting = 'limit'; throw new Error('refused'); }
    const years = yearEstimates(Array.isArray(data?.estimates) ? data.estimates : []);
    this.store.saveSetting(`estimates-${symbol}`, JSON.stringify({ at: this.now(), years }));
    return this.growth(years, reported);
  }
}
