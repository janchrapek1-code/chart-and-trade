import { asFeature } from './requestLog';
import { isLine } from '../shared/external';
import { isCoin } from '../shared/decimals';
import {
  closeAt, closesOf, priorSums, touches200, splitAdjusted, adjustedToDays, withoutSpikes, drawdownAllowed, lastClosed, lastSma, sortStreaks, streakOf, swingsOf, weekKey, weeklyTrend, oscState, yearVolatility, HALF_YEAR, type Swing,
  type ColumnData, type SpxTop, type Streak,
} from '../shared/columns';
import { newYork } from '../shared/sessions';
import { periodKey } from '../shared/watchlist';
import type { Candle, Instrument } from '../shared/types';
import { FORMULA_ID } from './market';
import { BrokerError } from './broker';
import { RESERVE } from './periods';
import type { Store } from './store';

/** About 19 years of weeks: enough for the 200-week average and nearly every all-time high */
const WEEKS_WANTED = 1000;
const DAYS_WANTED = 400;
/** Newer days from the watchlist's change (server/periods.ts) added to the kept ones */
const FEW = 12;
/** A close this far from the kept one of the same bar means a split: everything is read again */
const SPLIT = 1.2;
/** Of the S&P 500, which the drawdown counts from */
export const SPX = 'SPX500';

/** time, high, low, close */
type Kept = [number, number, number, number];
/**
 * Bars of the watchlist's columns, kept between restarts (not in backups). daysFor / weeksFor = the newest closed day and week
 * (keys of periodKey()) when they were read: once a newer one has closed, they are read again.
 */
export interface KeptBars {
  days: Kept[]; daysFor: number; weeks: Kept[]; weeksFor: number; ath: { price: number; time: number } | null;
  /** All weeks were read at once since weeks were kept with holes (until December 2026 only the newest few were read) */
  whole?: boolean;
}

const kept = (c: Candle): Kept => [c.time, c.high, c.low, c.close];
const asBar = ([time, high, low, close]: Kept) => ({ time, high, low, close });
/** Of all kept weeks (they reach as far back as were read), with the running one */
const highest = (list: Kept[]) => list.reduce<KeptBars['ath']>((best, w) => (!best || w[1] > best.price ? { price: w[1], time: w[0] } : best), null);
/** A week missing between kept ones: eToro's answer lacked it at one read (TAN's of 2 Nov 2026), or it has none */
const holed = (list: Kept[]) => list.some((w, i) => i > 0 && w[0] - list[i - 1][0] > 8 * 86_400);
const clean = (list: Kept[]) => withoutSpikes(list.map((k) => ({ k, close: k[3] }))).map((x) => x.k);
/** The newer bars replace the kept ones from their first on. null = the overlap differs as after a split. */
function merge(old: Kept[], fresh: Kept[]): Kept[] | null {
  if (!fresh.length) return old;
  const from = fresh[0][0];
  const before = new Map(old.map((k) => [k[0], k[3]]));
  for (const f of fresh) {
    const was = before.get(f[0]);
    if (was && f[3] > 0 && Math.max(was / f[3], f[3] / was) > SPLIT) return null;
  }
  return [...old.filter((k) => k[0] < from), ...fresh];
}

/**
 * Reads and keeps closed days and weeks of the watchlist's tickers for its columns (market cycle, weekly trend, streaks,
 * drawdown, all-time high), one ticker after another and only while enough of eToro's requests are left. The days that
 * server/periods.ts reads for the change are taken from there, so they cost nothing more.
 */
export class Columns {
  private queue = new Map<string, Instrument>();
  private retry = new Map<string, number>();
  private running = false;
  private stopped = false;
  private cache = new Map<string, KeptBars | null>();

  constructor(private store: Store, private deps: {
    bars: (i: Instrument, interval: 'OneDay' | 'OneWeek', count: number) => Promise<Candle[]>;
    outside: (symbol: string) => boolean;
    spare: () => number;
    find: (symbol: string) => Promise<Instrument>;
    now?: () => number;
    pauseMs?: number;
  }) {}
  private now = () => this.deps.now?.() ?? Date.now();

  private closed(i: Instrument) {
    const now = this.now();
    // Coins and what is outside eToro (Yahoo's indices are shares' days) are judged by the calendar as well
    return lastClosed(now, isCoin(i.symbol, i) || i.market === 'always', newYork(now));
  }
  /** A week has begun after the last closed one: not from a share's Friday close until Monday */
  private weekRunning(i: Instrument): boolean {
    const ny = newYork(this.now());
    const today = Math.floor(Date.parse(`${ny.day}T00:00:00Z`) / 86_400_000);
    return periodKey(today, 'W') > this.closed(i).W;
  }
  private get(symbol: string): KeptBars | null {
    if (!this.cache.has(symbol)) this.cache.set(symbol, this.store.columnBars(symbol));
    return this.cache.get(symbol)!;
  }
  private save(symbol: string, k: KeptBars | null) {
    this.cache.set(symbol, k);
    this.store.saveColumnBars(symbol, k);
  }

  /** What has no columns: formulas, economic figures and breadth (the user's wish, 2026-12-17) */
  static counted(i: Instrument) { return i.id !== FORMULA_ID && !isLine(i.symbol); }

  private lacks(i: Instrument): boolean {
    const k = this.get(i.symbol);
    if (!k) return true;
    const c = this.closed(i);
    return k.daysFor < c.D || k.weeksFor < c.W || (!k.whole && holed(k.weeks));
  }

  /** The first are read first. The S&P 500 always, as the drawdown counts from its high. */
  want(list: Instrument[]) {
    const now = this.now();
    const next = new Map<string, Instrument>();
    for (const i of list) if (Columns.counted(i) && (this.retry.get(i.symbol) ?? 0) <= now && this.lacks(i)) next.set(i.symbol, i);
    this.queue = next;
    if (!this.running && !this.stopped) void asFeature('watchlist columns', () => this.run());
  }

  private async run() {
    this.running = true;
    try {
      const spx = await this.deps.find(SPX).catch(() => null);
      if (spx && (this.retry.get(SPX) ?? 0) <= this.now() && this.lacks(spx) && !this.queue.has(SPX)) this.queue = new Map([[SPX, spx], ...this.queue]);
      while (this.queue.size && !this.stopped) {
        let wait = this.deps.pauseMs ?? 700;
        const enough = this.deps.spare() >= RESERVE;
        const next = [...this.queue].find(([symbol]) => enough || this.deps.outside(symbol));
        if (!next) wait = 3000;
        else {
          this.queue.delete(next[0]);
          if (!(await this.load(next[1]))) wait = 20_000;
        }
        await new Promise((r) => setTimeout(r, wait).unref());
      }
    } finally { this.running = false; }
  }

  /** Days read for the change of the watchlist (server/periods.ts): kept here too */
  takeDays(i: Instrument, bars: Candle[]) {
    if (!Columns.counted(i) || !bars.length) return;
    const old = this.get(i.symbol);
    const days = bars.map(kept);
    const merged = old ? merge(old.days, days.slice(-FEW * 3)) : null;
    const c = this.closed(i);
    // Not marked as read for weeks: only days came
    this.save(i.symbol, { days: (merged ?? days).slice(-DAYS_WANTED), daysFor: c.D, weeks: old?.weeks ?? [], weeksFor: old?.weeksFor ?? -1, ath: old?.ath ?? null });
  }

  /** false = eToro wants fewer requests */
  private async load(i: Instrument): Promise<boolean> {
    const now = this.now();
    try {
      const c = this.closed(i);
      let k = this.get(i.symbol) ?? { days: [], daysFor: -1, weeks: [], weeksFor: -1, ath: null };
      if (k.daysFor < c.D) {
        // All of them, for the reason given at the weeks
        const fresh = (await this.deps.bars(i, 'OneDay', DAYS_WANTED)).map(kept);
        const days = fresh.length ? fresh : k.days;
        k = { ...k, days: days.slice(-DAYS_WANTED), daysFor: c.D };
      }
      if (k.weeksFor < c.W || (!k.whole && holed(k.weeks))) {
        // All weeks every time, as they cost one request like a few: a week that eToro's answer lacked once comes back at the
        // next read instead of staying missing (only the newest 12 were read until December 2026)
        const fresh = (await this.deps.bars(i, 'OneWeek', WEEKS_WANTED)).map(kept);
        const weeks = fresh.length ? fresh : k.weeks;
        const top = (list: Kept[]) => list.reduce<KeptBars['ath']>((best, w) => (!best || w[1] > best.price ? { price: w[1], time: w[0] } : best), null);
        // The all-time high also of weeks no longer read, but not after a split (its prices are the old ones), and a kept high
        // within the weeks read, which may have been a slip of the data, gives way to theirs
        const split = !!fresh.length && !!k.weeks.length && !merge(k.weeks, fresh);
        const older = !split && k.ath && weeks.length && k.ath.time < weeks[0][0] ? [[k.ath.time, k.ath.price, 0, 0] as Kept] : [];
        k = { ...k, weeks: weeks.slice(-WEEKS_WANTED), weeksFor: c.W, ath: top([...clean(weeks), ...older]), whole: true };
      }
      this.save(i.symbol, k);
      this.retry.set(i.symbol, 0);
    } catch (e) {
      this.retry.set(i.symbol, now + 10 * 60_000);
      return !(e instanceof BrokerError && e.status === 429);
    }
    return true;
  }

  /** After a split the kept prices are the old ones */
  forget(symbol: string) {
    this.save(symbol, null);
    this.retry.delete(symbol);
  }

  /** Where the S&P 500 made its all-time high: the day if it is among the kept days, else the week */
  spxTop(): SpxTop | null {
    const k = this.get(SPX);
    const ath = k && (highest(clean(k.weeks)) ?? k.ath);
    if (!k || !ath) return null;
    const day = clean(k.days).reduce<Kept | null>((best, d) => (!best || d[1] > best[1] ? d : best), null);
    if (day && day[1] >= ath.price) return { time: day[0], price: day[1] };
    return { time: ath.time, price: ath.price };
  }

  /** The swing highs and lows of the closed weeks that the weekly trend is from; null while they aren't read */
  swings(i: Instrument): Swing[] | null {
    // Not for breadth, like the W column (the user's wish, 2026-12-17)
    if (!Columns.counted(i) || isLine(i.symbol) || !drawdownAllowed(i, isCoin(i.symbol, i))) return [];
    const k = this.get(i.symbol);
    if (!k?.weeks.length) return null;
    const share = i.market === 'us' || i.market === 'stock';
    const all = share ? splitAdjusted(adjustedToDays(clean(k.weeks).map(asBar), clean(k.days).map(asBar))) : clean(k.weeks).map(asBar);
    const c = this.closed(i);
    return swingsOf(all.filter((w) => weekKey(w.time) <= c.W));
  }

  /** Counted, but no bars read yet: the page shows "…" until they come */
  pending(i: Instrument): boolean { return Columns.counted(i) && !this.get(i.symbol); }

  data(i: Instrument, top: SpxTop | null): ColumnData | null {
    const k = this.get(i.symbol);
    if (!k || !Columns.counted(i)) return null;
    const c = this.closed(i);
    // Shares' bars before a split can be at the old price
    const share = i.market === 'us' || i.market === 'stock';
    const ready = (list: Kept[]) => (share ? splitAdjusted(clean(list).map(asBar)) : clean(list).map(asBar));
    // Weeks before a split that eToro left unadjusted are set to the days first, which it adjusts
    const allWeeks = share ? splitAdjusted(adjustedToDays(clean(k.weeks).map(asBar), clean(k.days).map(asBar))) : ready(k.weeks);
    const weeks = allWeeks.filter((w) => weekKey(w.time) <= c.W);
    const weekCloses = weeks.map((w) => w.close);
    const days = ready(k.days);
    const streaks: Streak[] = [
      streakOf(closesOf(days, 'D', c.D), 'D'),
      streakOf(weeks.length ? weekCloses : closesOf(days, 'W', c.W), 'W'),
      streakOf(closesOf(days, 'M', c.M), 'M'),
    ].filter((s) => s !== null);
    let sinceTop: ColumnData['sinceTop'] = null;
    if (top && drawdownAllowed(i, isCoin(i.symbol, i))) {
      const inDays = days.length && days[0].time <= top.time;
      sinceTop = inDays ? closeAt(days, top.time) : closeAt(allWeeks, top.time);
      // Listed after the top: from its first price
      const first = allWeeks[0] ?? days[0];
      if (!sinceTop && first) sinceTop = { time: first.time, price: first.close };
    }
    return {
      sma20: lastSma(weekCloses, 20), sma50: lastSma(weekCloses, 50), sma200: lastSma(weekCloses, 200), weeks: weekCloses.length, recent: weekCloses.slice(-50),
      prior: this.weekRunning(i) ? priorSums(weekCloses) : null,
      ...touches200(weeks, this.weekRunning(i) ? allWeeks.find((w) => weekKey(w.time) > c.W) ?? null : null, this.weekRunning(i)),
      osc: oscState(weekCloses), trend: weeklyTrend(weeks), streaks: sortStreaks(streaks), volatility: yearVolatility(days, c.D), halfYear: yearVolatility(days, c.D, HALF_YEAR.days, HALF_YEAR.least), ath: highest(allWeeks.map((w) => [w.time, w.high, w.low, w.close] as Kept)) ?? k.ath, sinceTop,
    };
  }

  stop() { this.stopped = true; this.queue.clear(); }
}
