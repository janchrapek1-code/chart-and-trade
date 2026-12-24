import { sessionEnd } from '../shared/sessions';
import type { Series } from '../shared/fearGreed';
import type { SettingStore } from './fred';

const DAY = 86_400;
const HOUR = 3_600_000;
const URL = 'https://www.alphavantage.co/query?function=HISTORICAL_PUT_CALL_RATIO&symbol=SPY';
/** Of the free key's 25 requests a day; the rest are for analysts' revenue forecasts */
export const PUT_CALL_A_DAY = 15;
/** About two years of trading days */
const KEEP = 504;

/**
 * SPY's daily put/call ratio from Alpha Vantage, for Fear & Greed. One request gives one day, so the days are collected
 * a few each day, the newest first, and kept for good: a finished day doesn't change. In backups, as they are slow to get.
 */
export class PutCalls {
  /** No requests before this time, after a failure or a refusal */
  private after = 0;
  /** Days whose answer had no figure; asked again after a restart */
  private skip = new Set<string>();
  private busy = false;

  constructor(private store: SettingStore, private key: string, private fetcher: typeof fetch = fetch, private now: () => number = Date.now) {}

  private saved(): Record<string, number> {
    try { return JSON.parse(this.store.setting('put-call-SPY') ?? '{}'); } catch { return {}; }
  }

  series(): Series {
    return Object.entries(this.saved()).map(([d, v]) => [Date.parse(d) / 1000, v] as [number, number]).sort((a, b) => a[0] - b[0]);
  }

  /** The newest finished trading day that isn't kept yet */
  private wanted(saved: Record<string, number>): string | null {
    let day = Math.floor(this.now() / 1000 / DAY) - 1;
    for (let found = 0; found < KEEP; day--) {
      if (sessionEnd(day) === null) continue;
      found++;
      const date = new Date(day * DAY * 1000).toISOString().slice(0, 10);
      if (saved[date] === undefined && !this.skip.has(date)) return date;
    }
    return null;
  }

  /** Reads one missing day, if today's requests aren't used up */
  async step(): Promise<void> {
    if (!this.key || this.busy || this.now() < this.after) return;
    const today = new Date(this.now()).toISOString().slice(0, 10);
    let asked: { day: string; n: number } | null = null;
    try { asked = JSON.parse(this.store.setting('put-call-asked') ?? 'null'); } catch { /* count from 0 */ }
    const n = asked?.day === today ? asked.n : 0;
    if (n >= PUT_CALL_A_DAY) return;
    const date = this.wanted(this.saved());
    if (!date) return;
    this.busy = true;
    try {
      this.store.saveSetting('put-call-asked', JSON.stringify({ day: today, n: n + 1 }));
      const res = await this.fetcher(`${URL}&date=${date}&apikey=${this.key}`, { headers: { 'user-agent': 'chart-and-trade' }, signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: any = await res.json();
      // Out of requests, or the key was refused
      if (data?.Information || data?.Note) { this.after = this.now() + HOUR; return; }
      const ratio = Number(data?.put_call_ratio_full_chain);
      if (data?.date === date && ratio > 0) this.store.saveSetting('put-call-SPY', JSON.stringify({ ...this.saved(), [date]: ratio }));
      else { this.skip.add(date); this.after = this.now() + HOUR; }
    } catch {
      // Never the address: it has the key
      this.after = this.now() + HOUR;
    } finally {
      this.busy = false;
    }
  }
}
