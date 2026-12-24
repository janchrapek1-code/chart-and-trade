import { assetOf, sessionLabel, variantNames } from '../shared/assets';
import { CASH_INDICES, extendedAt, sessionBegun, sessionDays, sessionEnd, todaysBar } from '../shared/sessions';
import { INTERVALS, type BaseInterval, type Candle, type Instrument } from '../shared/types';
import type { Broker } from './broker';
import { join, weekOf } from './candles';
import { inFront } from './older';
import type { Store } from './store';

const DAY = 86_400;
/** An asset's listings are asked for again after a week, or at once when the clash check finds a new one */
const LISTINGS_KEPT = 7 * DAY * 1000;
const LISTINGS = 'variant-listings';
/** Beyond this the RTH bar is wrong, as NVDA's week before its split, which eToro didn't adjust. The session's close and that of the 24 hours differ by far less. */
const TOO_FAR = 1.4;
/** More bars than wanted: those without a session go, and the number must stay (loadCandles takes fewer for the start of the history) */
const SPARE = 8;
/** eToro numbers its coins from 100000. They have no variants, as far as its list of December 2026 goes. */
export const FIRST_COIN = 100_000;

/**
 * Days or weeks of the regular hours, where they are known and fit. Before them, and where they lack a day (eToro's do), the
 * 24/5 ones stay. Within them there are no days without a session (holidays, weekends) and none before its session has begun.
 * complete = `rth` begins when the listing does, rather than where the request's count ended.
 * today = today's bar with its extended hours, which take the place of today's day or join the running week.
 */
export function preferSession(all: Candle[], rth: Candle[], interval: 'OneDay' | 'OneWeek', complete: boolean, now: number, today: Candle | null = null): Candle[] {
  if (!all.length || !rth.length) return all;
  const key = interval === 'OneDay' ? (c: Candle) => Math.floor(c.time / DAY)
    // After some holidays eToro dates a week Sunday 0:00, which weekOf counts for the week before
    : (c: Candle) => weekOf(c.time + DAY);
  // The listing's first week is cut off
  const regular = new Map((complete && interval === 'OneWeek' ? rth.slice(1) : rth).map((c) => [key(c), c]));
  const around = new Set(all.map(key));
  const first = key(all[0]);
  // Some weeks come twice from eToro (2021): as they are, unless the regular hours have that week
  const rows = [...all.map((bar): { k: number; bar?: Candle } => ({ k: key(bar), bar })), ...[...regular.keys()].filter((k) => k >= first && !around.has(k)).map((k) => ({ k, bar: undefined }))]
    .sort((a, b) => a.k - b.k);
  const used = new Set<number>();
  const since = complete ? key(rth[0]) : -Infinity;
  const begun = (k: number) => {
    if (interval === 'OneDay') return sessionBegun(k, now);
    let day = k * 7 + 4;
    while (sessionEnd(day) === null && day < k * 7 + 8) day++;
    return sessionBegun(day, now);
  };
  const out: Candle[] = [];
  for (const { k, bar } of rows) {
    if (used.has(k) || (k >= since && !begun(k))) continue;
    const own = regular.get(k);
    const beside = bar?.close ?? out.at(-1)?.close;
    const fits = !!own && (!beside || Math.max(own.close / beside, beside / own.close) < TOO_FAR);
    // With the 24/5 one's time, so that drawings and formulas find the same bars
    if (own && fits) {
      out.push({ ...own, time: bar?.time ?? own.time });
      used.add(k);
    } else if (bar) out.push(bar);
  }
  if (today && out.length) {
    const k = key(today);
    const last = out.at(-1)!;
    const own = key(last) === k ? out.pop()! : undefined;
    const time = all.find((c) => key(c) === k)?.time ?? own?.time ?? today.time;
    out.push(interval === 'OneDay' || !own ? { ...today, time }
      : { ...own, time, high: Math.max(own.high, today.high), low: Math.min(own.low, today.low), close: today.close });
  }
  return out.length ? out : all;
}

/** 24/7 bars while they are as new as the 24/5 ones (several stopped in 2026), with older 24/5 ones in front */
export function preferAroundTheClock(all: Candle[], always: Candle[], interval: BaseInterval, count: number): Candle[] {
  if (!always.length) return all;
  if (!all.length) return always;
  // A quiet hour is no stop: some bars are missing without trades
  if (always.at(-1)!.time < all.at(-1)!.time - Math.max(3600, INTERVALS[interval].seconds)) return all;
  return count < 1000 ? always : inFront(always, all, interval);
}

/** An asset's other listings at eToro, and which bars of them a chart shows */
export class Variants {
  private found = new Map<number, { until: number; value: Promise<Instrument[]> }>();
  /** The same, saved: each lookup is a request, and after a restart each asset of a list needed one */
  private saved: Record<number, { until: number; list: Instrument[] }> = {};
  private kept = new Map<string, { until: number; value: Promise<Candle[]> }>();

  constructor(private broker: Broker, private bars: { candles(i: Instrument, interval: BaseInterval, count: number): Promise<Candle[]> }, private now = () => Date.now(), private store?: Pick<Store, 'setting' | 'saveSetting'>, private fetcher: typeof fetch = fetch) {
    try { this.saved = JSON.parse(store?.setting(LISTINGS) ?? '{}'); } catch { /* they are looked up again */ }
  }

  /** None if eToro can't be asked: the 24/5 one is always there */
  of(asset: Instrument): Promise<Instrument[]> {
    // Only US shares, commodities, currencies and indices have them
    if (asset.id <= 0 || asset.market === 'stock' || (asset.market !== 'us' && asset.id >= FIRST_COIN) || assetOf(asset.symbol) !== asset.symbol) return Promise.resolve([]);
    const known = this.found.get(asset.id);
    if (known && known.until > this.now()) return known.value;
    const kept = this.saved[asset.id];
    if (kept && kept.until > this.now()) return Promise.resolve(kept.list.filter((v) => assetOf(v.symbol) === asset.symbol.toUpperCase()));
    const entry = { until: this.now() + LISTINGS_KEPT, value: Promise.resolve<Instrument[]>([]) };
    entry.value = (async () => {
      try {
        const found = await this.broker.findMany(variantNames(asset.symbol));
        const list = found.filter((v) => sessionLabel(v.symbol) && assetOf(v.symbol) === asset.symbol.toUpperCase()).map(({ type: _, ...i }) => i);
        // Not if forget() came meanwhile
        if (this.store && this.found.get(asset.id) === entry) {
          this.saved[asset.id] = { until: entry.until, list };
          this.store.saveSetting(LISTINGS, JSON.stringify(this.saved));
        }
        return list;
      } catch {
        entry.until = this.now() + 60_000;
        return [];
      }
    })();
    this.found.set(asset.id, entry);
    return entry.value;
  }

  /** Which listing belongs to which asset has changed */
  forget() {
    this.found.clear();
    this.saved = {};
    this.store?.saveSetting(LISTINGS, '{}');
  }

  /** RTH doesn't change while the market is closed, and a 24/7 one that has stopped not at all: no need to ask every few seconds */
  private async own(variant: Instrument, interval: BaseInterval, count: number): Promise<Candle[]> {
    const key = `${variant.id}|${interval}|${count}`;
    const [now, known] = [this.now(), this.kept.get(key)];
    if (known && known.until > now) return known.value;
    for (const [k, e] of this.kept) if (e.until <= now) this.kept.delete(k);
    const entry = { until: now + 4000, value: Promise.resolve<Candle[]>([]) };
    this.kept.set(key, entry);
    entry.value = this.broker.candles(variant, interval, count).then((list) => {
      // Not too long, as the session can begin meanwhile
      if (sessionLabel(variant.symbol) === 'RTH') { if (extendedAt(now / 1000) !== null) entry.until = now + 30_000; }
      else if ((list.at(-1)?.time ?? 0) * 1000 < now - 7 * 3_600_000) entry.until = now + 120_000;
      return list;
    }, () => {
      entry.until = now + 20_000;
      return [];
    });
    return entry.value;
  }

  /** Kept for a while, as the page asks every few seconds */
  private cached(key: string, ms: number, load: () => Promise<Candle[]>): Promise<Candle[]> {
    const [now, known] = [this.now(), this.kept.get(key)];
    if (known && known.until > now) return known.value;
    const entry = { until: now + ms, value: load().catch(() => { entry.until = now + 60_000; return [] as Candle[]; }) };
    this.kept.set(key, entry);
    return entry.value;
  }

  /**
   * A US index's days of the regular session from eToro's own half hours (the user's wish, 2026-12-19: eToro's prices, not the cash
   * index's), as far back as those reach (about three weeks); before them its days around the clock stay
   */
  private async session(instrument: Instrument, interval: 'OneDay' | 'OneWeek'): Promise<Candle[]> {
    const halves = this.broker.halfHours;
    if (!halves) return [];
    const bars = await this.cached(`halves|${instrument.id}`, 60_000, () => halves.call(this.broker, instrument));
    const days = sessionDays(bars);
    return interval === 'OneDay' ? days : join(days, (c) => weekOf(c.time));
  }

  async candles(instrument: Instrument, interval: BaseInterval, count: number): Promise<Candle[]> {
    const daily = interval === 'OneDay' || interval === 'OneWeek';
    const cash = daily && instrument.id > 0 && Object.hasOwn(CASH_INDICES, instrument.symbol.toUpperCase());
    const variant = cash ? undefined : (await this.of(instrument)).find((v) => sessionLabel(v.symbol) === (daily ? 'RTH' : '24/7'));
    if (!variant && !cash) return this.bars.candles(instrument, interval, count);
    const asked = daily ? Math.min(1000, count + SPARE) : count;
    if (!daily) {
      const [all, own] = await Promise.all([this.bars.candles(instrument, interval, asked), this.own(variant!, interval, asked)]);
      return preferAroundTheClock(all, own, interval, count);
    }
    const [all, own, hours] = await Promise.all([
      this.bars.candles(instrument, interval, asked),
      cash ? this.session(instrument, interval) : this.own(variant!, interval, asked),
      this.cached(`hours|${instrument.id}`, 20_000, () => this.bars.candles(instrument, 'OneHour', 30)),
    ]);
    const bars = preferSession(all, own, interval, cash || own.length < asked * 0.9, this.now(), todaysBar(hours, this.now()));
    // With older ones in front there can be more than 1000
    return count < 1000 ? bars.slice(-count) : bars;
  }
}
