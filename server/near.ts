import { assetOf, sessionLabel } from '../shared/assets';
import { shownTicker } from '../shared/names';
import { newYork, sessionBreak, sessionEnd } from '../shared/sessions';
import { dayNumber, periodKey } from '../shared/watchlist';
import type { Alarm, Candle, Instrument, LevelChances, MarketKind, NearLevel, NearLevels, PendingOrder, Position, Quote, Side, WaitingOrder } from '../shared/types';
import { RESERVE } from './periods';
import type { Store } from './store';
import { priceText } from '../shared/decimals';

const DAY = 86_400;
/**
 * From this chance on a level gets its frame. It keeps it until it is reached or moved, or until the price has moved away: below
 * the second one even with a whole day ahead. Time passing, a quiet or missing price and a restart don't take it away.
 */
export const NEAR = 0.25;
const STILL_NEAR = 0.2;
/** A frame looks this many trading days beyond today's, W%'s this many weeks beyond this one (the user's wish, 2026-12-16) */
const MORE_DAYS = 1;
const MORE_WEEKS = 1;
/** afterMoves(): how far the last days' move and a volatility that rises or falls count */
const STRONG_DAYS = 3;
const STRONG = 0.1;
const FRESH_DAYS = 15;
const FRESH = 0.56;
/** Direction() of the last days */
const RECENT_DAYS = 5;
const AGAINST_TREND = 0.05;
const AGAINST_PLACE = 0.04;
/** A price can be from the Thursday before a long weekend. An older one is a dead listing's: no new frame. */
const DEAD_MS = 6 * DAY * 1000;
const TOLD = 'near-told';
const FRAMED = 'near-framed';
const KEPT_DAYS = 30;
/** Days that the volatility is from, newer ones counting more */
const DAYS = 60;
const NEWER = 0.94;
/** Ranges overstate how far prices get from where they are: fitted to the user's tickers, see probability() */
const FITTED = 0.85;
/** A day's chance is mostly what the ticker's own days did: how many of them, how many for unscaled moves, and their weights */
const OWN_DAYS = 500;
const RAW_DAYS = 120;
const RAW_SHARE = 1 / 3;
const OWN_SHARE = 0.85;
const OWN_ENOUGH = 60;
/** Bars that couldn't be read are asked for again after this */
const RETRY_MS = 10 * 60_000;

/**
 * How much of a day's movement (its variance) is still ahead, by the hours since 17:00 in New York, where eToro's day begins.
 * Measured on hourly bars of December 2026. stock = mostly European shares, which open at 3:00 there. us: all of it until the
 * open, as with less the levels were reached 1 to 4 points more often than said.
 */
const AHEAD: Record<MarketKind, [number, number][]> = {
  us: [[0, 1], [16, 1], [17, 0.46], [18, 0.31], [19, 0.21], [20, 0.15], [21, 0.1], [22, 0.06], [23, 0.02], [24, 0.01]],
  stock: [[0, 1], [10, 1], [11, 0.35], [16, 0.15], [19, 0.02], [24, 0.01]],
  always: [[0, 1], [10, 0.65], [15, 0.45], [17, 0.28], [19, 0.11], [21, 0.06], [24, 0.01]],
};
export function ahead(kind: MarketKind, hours: number): number {
  const points = AHEAD[kind];
  const n = Math.min(points.length - 1, Math.max(1, points.findIndex(([h]) => h >= hours)));
  const [[a, x], [b, y]] = [points[n - 1], points[n]];
  return x + ((y - x) * (hours - a)) / (b - a);
}

/** eToro's trading day, as days since 1970, and the hours since it began */
export function tradingDay(now: number): { day: number; hours: number } {
  const { day, minutes } = newYork(now);
  return { day: dayNumber(day) + (minutes >= 17 * 60 ? 1 : 0), hours: ((minutes + 7 * 60) % 1440) / 60 };
}

/** A day's usual movement as a share of the price, from each day's range with the gap before it. null = too few days. */
export function volatility(bars: Candle[]): number | null {
  if (bars.length < 15) return null;
  let sum = 0;
  let weights = 0;
  let weight = 1;
  for (let i = bars.length - 1; i > 0 && i >= bars.length - DAYS; i--) {
    const high = Math.max(bars[i].high, bars[i - 1].close);
    const low = Math.min(bars[i].low, bars[i - 1].close);
    if (!(low > 0)) continue;
    // Parkinson's estimate: the range squared over 4 ln 2
    sum += weight * (Math.log(high / low) ** 2 / (4 * Math.LN2));
    weights += weight;
    weight *= NEWER;
  }
  return sum > 0 ? Math.sqrt(sum / weights) : null;
}

const onWeekend = (day: number) => [0, 6].includes((day + 4) % 7);
/** How many whole trading days there are after `day` until its week ends, or the one `weeks` later. Weeks begin on Monday, as W%'s. */
export function daysAfter(kind: MarketKind, weekends: boolean, day: number, weeks = 0): number {
  let count = 0;
  const last = day + 7 * weeks;
  for (let d = day + 1; d <= last || periodKey(d, 'W') === periodKey(last, 'W'); d++) {
    if (kind === 'us' ? sessionEnd(d) !== null : weekends || !onWeekend(d)) count++;
  }
  return count;
}

/** The complementary error function for x ≥ 0 (Abramowitz and Stegun 7.1.26) */
function erfc(x: number) {
  const t = 1 / (1 + 0.3275911 * x);
  return t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429)))) * Math.exp(-x * x);
}
/**
 * That a price without a trend touches the level before the day ends. Tested on hourly bars of 18 of the user's tickers (930,000
 * cases, 2026-12-15): where it said 55, 65 and 75 %, the level was reached in 54, 63 and 73 %; of those from 50 % on 71 %.
 */
export function probability(price: number, level: number, daily: number, share: number): number {
  return erfc(Math.abs(Math.log(level / price)) / (daily * FITTED * Math.sqrt(share)) / Math.SQRT2);
}

/** A past day's move each way and to its close, from the close before it, as logarithms, and the usual movement then */
export interface Moves { up: number; down: number; close: number; usual: number }
export function pastMoves(bars: Candle[]): Moves[] {
  const days: Moves[] = [];
  for (let j = Math.max(16, bars.length - OWN_DAYS); j < bars.length; j++) {
    const before = bars[j - 1].close;
    const usual = volatility(bars.slice(Math.max(0, j - DAYS - 10), j));
    if (!usual || !(before > 0) || !(bars[j].low > 0)) continue;
    days.push({ up: Math.log(bars[j].high / before), down: Math.log(before / bars[j].low), close: Math.log(bars[j].close / before), usual });
  }
  return days;
}
/**
 * That a level is touched before the day ends: mostly how often the ticker itself moved that far in that direction, scaled to the
 * volatility of now and, for a third, as it was in the last 120 days. probability() alone is right on average, but not for each
 * ticker: DFDV fell 4.5 % on 54 % of its days, where it said 41 %. Tested on up to 1,000 days and hours of the 47 assets held
 * (2026-12-16), chosen on the older half: before the US open 45, 55, 65 and 75 % were reached in 46, 55, 64 and 73 %.
 */
export function chanceToday(price: number, level: number, daily: number, share: number, days: Moves[], length = 1): number {
  const plain = probability(price, level, daily, share);
  if (!days.length || level === price) return plain;
  const way = level > price ? 'up' : 'down';
  const need = Math.abs(Math.log(level / price)) / Math.sqrt(share / length);
  const recent = days.slice(-RAW_DAYS);
  const scaled = days.filter((d) => d[way] >= (need * d.usual) / daily).length / days.length;
  const raw = recent.filter((d) => d[way] >= need).length / recent.length;
  const weight = OWN_SHARE * Math.min(1, days.length / OWN_ENOUGH);
  return weight * ((1 - RAW_SHARE) * scaled + RAW_SHARE * raw) + (1 - weight) * plain;
}

const windows = new WeakMap<Moves[], Map<number, Moves[]>>();
/** The past days in runs of `length`, from each day one */
function runsOf(days: Moves[], length: number): Moves[] {
  const known = windows.get(days) ?? new Map<number, Moves[]>();
  windows.set(days, known);
  let runs = known.get(length);
  if (runs) return runs;
  runs = [];
  for (let j = 0; j + length <= days.length; j++) {
    let [up, down, close] = [-Infinity, -Infinity, 0];
    for (let k = j; k < j + length; k++) {
      up = Math.max(up, close + days[k].up);
      down = Math.max(down, days[k].down - close);
      close += days[k].close;
    }
    runs.push({ up, down, close, usual: days[j].usual });
  }
  known.set(length, runs);
  return runs;
}
/**
 * That a level is touched within `share` days (what is ahead of today and whole days after it): how often the ticker's own runs of
 * that many days got that far. probability() alone said too little for longer times: on up to 1,000 days of the 47 assets held
 * (2026-12-16) its 25 % were reached in 30 to 32 % for 2 to 8 days, these in 26 %.
 */
export function chanceWithin(price: number, level: number, daily: number, share: number, days: Moves[]): number {
  const length = Math.max(1, Math.round(share));
  return chanceToday(price, level, daily, share, length > 1 ? runsOf(days, length) : days, length);
}

/** moved = the last three days' move in usual ones, whichever way. rising = the last three weeks' volatility against the usual. */
export interface Lively { moved: number; rising: number }
export function livelyOf(bars: Candle[], daily: number | null): Lively | null {
  if (!daily || bars.length <= FRESH_DAYS) return null;
  const [from, to] = [bars[bars.length - 1 - STRONG_DAYS].close, bars[bars.length - 1].close];
  const fresh = volatility(bars.slice(-FRESH_DAYS));
  if (!fresh || !(from > 0 && to > 0)) return null;
  return {
    moved: Math.min(2.5, Math.abs(Math.log(to / from)) / (daily * Math.sqrt(STRONG_DAYS))),
    rising: Math.max(-0.5, Math.min(0.5, Math.log(fresh / daily))),
  };
}
/**
 * After strong moves, as in a free fall, and with rising volatility levels are reached more often, whichever way the move went:
 * fitted on the older half of those days for 1, 2, 3, 5 and 8 days ahead, better on the newer half for each of them. After a free
 * fall of 1.5 usual moves 20 % became 22 %, and 25 % were reached.
 */
export function afterMoves(chance: number, share: number, lively: Lively | null): number {
  if (!lively || chance <= 0 || chance >= 1) return chance;
  const days = Math.max(1, share);
  const more = -0.066 + 0.045 * Math.log(days) + (STRONG / days ** 0.25) * lively.moved + (FRESH / Math.sqrt(days)) * lively.rising;
  return 1 / (1 + ((1 - chance) / chance) * Math.exp(-more));
}

/** The last days' slope a day, as a logarithm, and their range */
export interface Recent { slope: number; high: number; low: number }
export function recentMoves(bars: Candle[]): Recent | null {
  const last = bars.slice(-RECENT_DAYS);
  if (last.length < RECENT_DAYS || last.some((c) => !(c.low > 0 && c.close > 0))) return null;
  // Least squares over 5 days
  const slope = last.reduce((sum, c, j) => sum + ((j - 2) * Math.log(c.close)) / 10, 0);
  return { slope, high: Math.max(...last.map((c) => c.high)), low: Math.min(...last.map((c) => c.low)) };
}
/**
 * An order's chance with the recent direction. It works against it, as prices swing back: a level was reached slightly more often
 * after days that moved away from it and from the far end of their range (tested 2026-12-16 on 47 assets: better on both halves of
 * the days and of the hours). It moves a chance by 4 points at most.
 */
export function directed(chance: number, price: number, level: number, daily: number, recent: Recent | null): number {
  if (!recent || level === price || chance <= 0 || chance >= 1) return chance;
  const towards = level > price ? 1 : -1;
  const trend = Math.max(-2, Math.min(2, (towards * recent.slope) / daily));
  const place = towards * (2 * Math.max(0, Math.min(1, (price - recent.low) / (recent.high - recent.low || 1))) - 1);
  return 1 / (1 + ((1 - chance) / chance) * Math.exp(AGAINST_TREND * trend + AGAINST_PLACE * place));
}

const NAMES = ['stopLoss', 'takeProfit', 'trigger'] as const;
type Name = (typeof NAMES)[number];
/** What a ticker's daily bars say */
interface Daily { value: number | null; moves: Moves[]; recent: Recent | null; lively: Lively | null }
const UNKNOWN: Daily = { value: null, moves: [], recent: null, lively: null };
const percent = (chance: number) => (chance < 0.005 ? '<1 %' : `${Math.min(99, Math.round(chance * 100))} %`);
interface Account {
  key: string; label: string;
  positions?: () => Promise<Position[]>;
  orders?: () => Promise<PendingOrder[]>;
  /** The waiting list: all have frames, only the automatic ones are told of */
  waiting?: () => WaitingOrder[];
  alarms?: () => Alarm[];
}
/**
 * What has levels to watch. id = its key in the view. atBid = the price that is compared with them. below = the level is reached
 * from above; null = from either side. kind: alarms ring themselves and manual waiting orders are the user's to send, so they have frames only.
 */
/** A level that a notification tells of */
interface News { w: Watched; name: Name; level: NearLevel; price: number; alike: Watched[] }
interface Watched {
  id: string; kind: 'position' | 'order' | 'waiting' | 'manual' | 'alarm'; symbol: string; atBid: boolean;
  levels: { name: Name; price: number; below: boolean | null }[];
  side?: Side; amount?: number; created?: string;
}
function watchedOf(positions: Position[], orders: PendingOrder[], waiting: WaitingOrder[], alarms: Alarm[]): Watched[] {
  const out: Watched[] = [];
  for (const p of positions) {
    if (p.closing) continue;
    // A long position is closed at the bid, a short one at the ask
    const long = p.side === 'buy';
    const levels: Watched['levels'] = [];
    if (p.stopLoss) levels.push({ name: 'stopLoss', price: p.stopLoss, below: long });
    if (p.takeProfit) levels.push({ name: 'takeProfit', price: p.takeProfit, below: !long });
    if (levels.length) out.push({ id: p.positionId, kind: 'position', symbol: p.symbol, atBid: long, levels, side: p.side });
  }
  // A buy is filled at the ask, a short at the bid
  const toFill = (id: string, kind: 'order' | 'waiting' | 'manual', o: PendingOrder | WaitingOrder): Watched => ({
    id, kind, symbol: o.symbol, atBid: o.side !== 'buy', side: o.side, amount: o.amount, created: o.created,
    levels: [{ name: 'trigger', price: o.triggerRate, below: null }],
  });
  for (const o of orders) if (o.busy !== 'cancelling') out.push(toFill(`order:${o.orderId}`, 'order', o));
  for (const w of waiting) if (!w.sent) out.push(toFill(`waiting:${w.id}`, w.auto ? 'waiting' : 'manual', w));
  for (const a of alarms) {
    if (!a.triggered) out.push({ id: `alarm:${a.id}`, kind: 'alarm', symbol: a.symbol, atBid: true, levels: [{ name: 'trigger', price: a.price, below: !a.above }] });
  }
  return out;
}
/**
 * Of a ticker's levels of one kind on one side of the price only the nearest has a frame, and so only it is told: the next ones
 * follow from it (the user's wish, 2026-12-21). Levels at the same price are one. Alarms are all shown: each was asked for.
 */
function nearestOnly(watched: Watched[], view: Record<string, NearLevels>, prices: Map<string, number>) {
  const framed = watched.flatMap((w) => {
    const price = prices.get(w.id);
    if (w.kind === 'alarm' || price === undefined) return [];
    return w.levels.filter((l) => view[w.id]?.[l.name] || view[w.id]?.week?.[l.name])
      .map((l) => ({ id: w.id, name: l.name, level: l.price, far: Math.abs(l.price - price), group: [assetOf(w.symbol), w.kind, w.side, l.name, l.price > price].join('|') }));
  });
  const nearest = new Map<string, { level: number; far: number }>();
  for (const f of framed) if (!(nearest.get(f.group)?.far! <= f.far)) nearest.set(f.group, f);
  for (const { id, name, level, group } of framed) {
    if (level === nearest.get(group)!.level) continue;
    delete view[id][name];
    delete view[id].week?.[name];
    if (view[id].week && !Object.keys(view[id].week!).length) delete view[id].week;
    if (!Object.keys(view[id]).length) delete view[id];
  }
}

/** The user doesn't need to hear about an order on the day that it was made: by their calendar or eToro's day */
export function madeToday(created: string | undefined, now: number): boolean {
  const time = Date.parse(created ?? '');
  return !isNaN(time) && (new Date(time).toDateString() === new Date(now).toDateString() || tradingDay(time).day === tradingDay(now).day);
}

/**
 * Levels that may well be reached today or on the next trading day (stop losses, take profits, orders, waiting orders, alarms),
 * telling once a day of each except alarms and waiting orders that aren't automatic, and those that may this week or next (`week`, for W% and 1W),
 * without notifications. It never sends an order.
 */
export class NearLevelWatch {
  private views = new Map<string, Record<string, NearLevels>>();
  /** Of every level, for the tables. Not saved: they are worked out again after a start. */
  private chances = new Map<string, Record<string, LevelChances>>();
  // By symbol, as formulas all have the number 0 and outside tickers -1
  private daily = new Map<string, { day: number } & Daily>();
  private retry = new Map<string, number>();
  private checking = false;
  private again = false;
  /** Instruments that trade on weekends, by their daily bars */
  private weekends = new Set<string>();
  /** As saved, for after a restart */
  private framed: string;

  constructor(private store: Store, private deps: {
    accounts: () => Account[];
    find: (symbol: string) => Promise<Instrument>;
    quotes: (list: Instrument[]) => Promise<Quote[]>;
    candles: (i: Instrument, count: number) => Promise<Candle[]>;
    spare: () => number;
    now?: () => number;
  }) {
    this.framed = store.setting(FRAMED) ?? '{}';
    this.views = new Map(Object.entries(JSON.parse(this.framed)));
  }

  view(key: string): Record<string, NearLevels> { return this.views.get(key) ?? {}; }

  chancesOf(key: string): Record<string, LevelChances> { return this.chances.get(key) ?? {}; }

  async check() {
    if (this.checking) { this.again = true; return; }
    this.checking = true;
    try {
      do {
        this.again = false;
        for (const account of this.deps.accounts()) await this.look(account).catch(() => { /* no connection: at the next check */ });
      } while (this.again);
    } finally { this.checking = false; }
  }

  private async look(account: Account) {
    const watched = watchedOf(await account.positions?.() ?? [], await account.orders?.() ?? [], account.waiting?.() ?? [], account.alarms?.() ?? []);
    const found = new Map<string, Instrument>();
    for (const s of new Set(watched.map((w) => w.symbol))) {
      const i = await this.deps.find(s).catch(() => null);
      if (i) found.set(s, i);
    }
    const now = this.deps.now?.() ?? Date.now();
    const { day, hours } = tradingDay(now);
    const weekend = onWeekend(day);
    const closed = sessionBreak(now);
    // US positions that count for the next session: RTH's whenever it is closed, the others over a weekend.
    // RTH has no prices then, so its asset's is taken, the one that Ext is from.
    const assets = new Map<string, Instrument>();
    if (closed) {
      for (const [s, i] of found) {
        if (!closed.weekend && sessionLabel(i.symbol) !== 'RTH') continue;
        const asset = assetOf(i.symbol) === i.symbol ? i : await this.deps.find(assetOf(i.symbol)).catch(() => null);
        if (asset?.market === 'us') assets.set(s, asset);
      }
    }
    const asked = new Map([...found.values(), ...assets.values()].map((i) => [i.symbol, i]));
    const prices = new Map<string, number>();
    // The volatility first, as it can take a while: then the prices are new
    const daily = new Map<string, Daily>();
    for (const [s, i] of found) daily.set(s, await this.dailyOf(i, day, now));
    const quotes = new Map((found.size ? await this.deps.quotes([...asked.values()]) : []).map((q) => [q.symbol, q]));
    const last = this.view(account.key);
    const view: Record<string, NearLevels> = {};
    const chances: Record<string, LevelChances> = {};
    for (const w of watched) {
      const i = found.get(w.symbol);
      const { value: usual, moves, recent, lively } = daily.get(w.symbol) ?? UNKNOWN;
      const toFill = w.kind === 'order' || w.kind === 'waiting' || w.kind === 'manual';
      const asset = assets.get(w.symbol);
      const ofAsset = !!asset && !!i && sessionLabel(i.symbol) === 'RTH';
      const q = i && quotes.get(ofAsset ? asset.symbol : i.symbol);
      const age = q ? now - Date.parse(q.time) : Infinity;
      if (!i || !usual || !q || !(q.bid > 0) || !(age < DEAD_MS)) {
        // Nothing to judge by: the frames stay
        for (const { name, price: level } of w.levels) {
          const as = (before?: NearLevel) => {
            if (!before || before.price !== level) return null;
            const { next, ...rest } = before;
            return next && next > day ? before : rest;
          };
          const own = as(last[w.id]?.[name]);
          if (own) (view[w.id] ??= {})[name] = own;
          const ofWeek = as(last[w.id]?.week?.[name]);
          if (ofWeek) ((view[w.id] ??= {}).week ??= {})[name] = ofWeek;
        }
        continue;
      }
      const kind = asset || sessionLabel(i.symbol) === 'RTH' ? 'us' : i.market ?? 'always';
      const weekends = kind === 'always' && this.weekends.has(i.symbol);
      const later = asset ? (closed!.next > day ? closed!.next : null)
        // Others that are closed for the weekend: Monday
        : weekend && !weekends ? day + ((day + 4) % 7 === 6 ? 2 : 1) : null;
      const todays = ahead(kind, later ? 0 : hours);
      const aWholeDay = ahead(kind, 0);
      const soon = todays + MORE_DAYS;
      const twoWholeDays = aWholeDay + MORE_DAYS;
      // W%: until next week ends, while closed over a weekend until the week after the coming one does
      const weeks = todays + daysAfter(kind, weekends, later ?? day, MORE_WEEKS);
      const wholeWeeks = aWholeDay + (weekends ? 7 : 5) * (1 + MORE_WEEKS) - 1;
      const coming = later && periodKey(later, 'W') !== periodKey(day, 'W') ? later : null;
      // The asset's spread says nothing about RTH's, so its bid then
      const price = w.atBid || ofAsset ? q.bid : q.ask || q.bid;
      prices.set(w.id, price);
      for (const { name, price: level, below } of w.levels) {
        const passed = level === price || (below !== null && (below ? price < level : price > level));
        const within = (share: number) => {
          if (passed) return 1;
          const chance = afterMoves(chanceWithin(price, level, usual, share, moves), share, lively);
          return toFill ? directed(chance, price, level, usual, recent) : chance;
        };
        // More time is never less likely
        const inToday = within(todays);
        const inSoon = Math.max(inToday, within(soon));
        const inWeeks = Math.max(inSoon, within(weeks));
        const framed = (chance: () => number, whole: () => number, next: number | null, [from, still]: readonly number[], ...seen: (NearLevel | undefined)[]): NearLevel | null => {
          const before = seen.find((x) => x?.price === level);
          const base = { price: level, at: price, ...(next ? { next } : {}) };
          const now = chance();
          if (now >= (before ? still : from)) return { ...base, chance: now };
          if (!before) return null;
          // Less likely only as the time runs out, or the price hasn't moved at all
          const inAll = whole();
          return inAll >= still || before.at === price ? { ...base, chance: inAll, kept: true } : null;
        };
        (chances[w.id] ??= {})[name] = {
          price: level, today: inToday, day: inSoon, week: inWeeks, ...(later ? { next: true } : {}), ...(coming ? { coming: true } : {}),
        };
        const seen = last[w.id];
        const ofDay = framed(() => inSoon, () => within(twoWholeDays), later, [NEAR, STILL_NEAR], seen?.[name]);
        if (ofDay) {
          // Thicker from the same chance as a frame, until under the lower one: it would change each minute otherwise.
          // Never while the next trading day is the first that it can be reached in.
          const before = seen?.[name];
          const byToday = !later && inToday >= (before?.byToday && before.price === level ? STILL_NEAR : NEAR);
          (view[w.id] ??= {})[name] = { ...ofDay, ofToday: inToday, ...(byToday ? { byToday } : {}) };
        }
        // What has the day's frame has the week's
        const ofWeek = framed(() => inWeeks, () => within(wholeWeeks), coming, ofDay ? [0, 0] : [NEAR, STILL_NEAR], seen?.week?.[name], seen?.[name]);
        if (ofWeek) {
          // Thicker when this week alone is likely enough, as the day's for today. Never while the coming week is the first.
          const before = seen?.week?.[name];
          const inThisWeek = coming ? null : Math.max(inToday, within(todays + daysAfter(kind, weekends, later ?? day)));
          const thisWeek = inThisWeek !== null && inThisWeek >= (before?.thisWeek && before.price === level ? STILL_NEAR : NEAR);
          ((view[w.id] ??= {}).week ??= {})[name] = { ...ofWeek, ...(inThisWeek === null ? {} : { ofThisWeek: inThisWeek }), ...(thisWeek ? { thisWeek } : {}) };
        }
      }
    }
    nearestOnly(watched, view, prices);
    this.views.set(account.key, view);
    this.chances.set(account.key, chances);
    const framed = JSON.stringify(Object.fromEntries(this.views));
    if (framed !== this.framed) {
      this.store.saveSetting(FRAMED, framed);
      this.framed = framed;
    }
    this.tell(account, watched, view, prices, (symbol) => daily.get(symbol)?.value ?? 0, day, now);
  }

  /**
   * Once for each level, and once where several positions share one (the user's wish, 2026-12-19: before, once a trading
   * day); a moved level is a new one. A ticker's levels that are found at the same look share a notification (the user's
   * wish, 2026-12-16). What is no longer watched is forgotten.
   */
  private tell(account: Account, watched: Watched[], view: Record<string, NearLevels>, prices: Map<string, number>, usual: (symbol: string) => number, day: number, now: number) {
    const saved: { day?: number; once?: boolean; keys: string[] } = JSON.parse(this.store.setting(TOLD) ?? '{"once":true,"keys":[]}');
    // Kept from the days when it told once a day: without the level's price, and those for the next day with it in front
    const keys = new Set(saved.once ? saved.keys : saved.keys.map((k) => k.split('|').at(-1)!));
    const before = [...keys].sort().join('\n');
    // Those of the other account stay as they are
    const kept = new Set([...keys].filter((k) => !k.startsWith(`${account.key}:`)));
    const news = new Map<string, News[]>();
    for (const w of watched) {
      const asset = assetOf(w.symbol);
      for (const { name, price: at } of w.levels) {
        const own = `${account.key}:${w.id}:${name}:${at}`;
        const same = `${account.key}:${asset}:${w.side}:${name}:${at}`;
        const legacy = `${account.key}:${w.id}:${name}`;
        if (keys.has(legacy)) keys.add(own);
        for (const k of [own, same]) if (keys.has(k)) kept.add(k);
      }
    }
    // A level that was told covers the next ones of its kind, further from the price but within a day's usual move of it, also
    // once it is reached or gone (the user's wish, 2026-12-21): so it is remembered while there is such a level
    const toldNear = (w: Watched, name: Name, at: number) => {
      const start = `${account.key}:${assetOf(w.symbol)}:${w.side}:${name}:`;
      return [...keys].filter((k) => k.startsWith(start) && Math.abs(Number(k.slice(start.length)) / at - 1) <= usual(w.symbol));
    };
    for (const w of watched) {
      if (w.kind !== 'alarm') for (const { name, price: at } of w.levels) for (const k of toldNear(w, name, at)) kept.add(k);
    }
    for (const w of watched) {
      if (w.kind === 'alarm' || w.kind === 'manual' || (w.kind !== 'position' && madeToday(w.created, now))) continue;
      for (const { name } of w.levels) {
        const level = view[w.id]?.[name];
        // One that only stays is no news
        const price = prices.get(w.id);
        if (!level || level.kept || price === undefined) continue;
        const asset = assetOf(w.symbol);
        const own = `${account.key}:${w.id}:${name}:${level.price}`;
        const same = `${account.key}:${asset}:${w.side}:${name}:${level.price}`;
        // One that was moved is told again, as is one before all that were told
        const moved = [...keys].some((k) => k.startsWith(`${account.key}:${w.id}:${name}:`));
        const next = !moved && toldNear(w, name, level.price).some((k) => {
          const earlier = Number(k.slice(k.lastIndexOf(':') + 1));
          return level.price > price ? earlier <= level.price : earlier >= level.price;
        });
        const told = kept.has(own) || kept.has(same) || next;
        kept.add(own).add(same);
        if (told) continue;
        const alike = watched.filter((x) => x.kind === w.kind && assetOf(x.symbol) === asset && x.side === w.side && x.levels.some((l) => l.name === name && l.price === level.price));
        news.set(asset, [...news.get(asset) ?? [], { w, name, level, price, alike }]);
      }
    }
    for (const list of news.values()) {
      list.sort((a, b) => b.level.chance - a.level.chance);
      const { w, name, level } = list[0];
      const asset = assetOf(w.symbol);
      this.store.addCorporateEvent({
        id: `near:${account.key}:${w.id}:${name}:${level.price}`, symbol: asset, kind: 'near', time: now,
        ...(account.key === 'main' || account.key === 'real' ? { account: account.key } : {}),
        ...(w.kind === 'position' || w.kind === 'order' ? { of: { kind: w.kind, id: w.id } } : w.kind === 'waiting' || w.kind === 'manual' ? { of: { kind: 'waiting' as const, id: w.id } } : {}),
        levels: list.map((n) => ({ kind: n.w.kind === 'position' ? n.name : n.w.kind === 'order' ? 'trigger' as const : 'auto' as const, price: n.level.price })),
        text: `${account.label}${shownTicker(asset)} ${list.length > 1 ? saysSeveral(list) : saysOne(list[0])}.`,
      });
    }
    if (saved.once && [...kept].sort().join('\n') === before) return;
    this.store.saveSetting(TOLD, JSON.stringify({ once: true, keys: [...kept] }));
    if (saved.day !== day) this.store.pruneNear(now - KEPT_DAYS * DAY * 1000);
  }

  private async dailyOf(i: Instrument, day: number, now: number): Promise<Daily> {
    const known = this.daily.get(i.symbol);
    if (known?.day === day) return known;
    const before = known ?? UNKNOWN;
    // Later, at one of the next checks
    if (this.deps.spare() < RESERVE || (this.retry.get(i.symbol) ?? 0) > now) return before;
    try {
      const bars = await this.deps.candles(i, OWN_DAYS + DAYS + 10);
      const past = bars.filter((c) => Math.floor(c.time / DAY) < day);
      if (past.slice(-14).some((c) => onWeekend(Math.floor(c.time / DAY)))) this.weekends.add(i.symbol);
      else this.weekends.delete(i.symbol);
      const value = volatility(past);
      const loaded = { day, value, moves: pastMoves(past), recent: recentMoves(past), lively: livelyOf(past, value) };
      this.daily.set(i.symbol, loaded);
      return loaded;
    } catch {
      this.retry.set(i.symbol, now + RETRY_MS);
      return before;
    }
  }
}

const byWhen = (level: NearLevel) => (level.next ? 'within the next two trading days' : 'today or on the next trading day');

function saysOne({ w, name, level, price, alike }: News): string {
  const first = level.ofToday === undefined ? '' : ` (${percent(level.ofToday)} ${level.next ? 'on the first of them' : 'today'})`;
  return `${saysNear(w, name, level.price, alike)} (last price ${priceText(price)}): about ${percent(level.chance)} chance of reaching it ${byWhen(level)}${first}`;
}

/** The likeliest first. Their last prices can differ, as a buy is filled at the ask and a long position closed at the bid. */
function saysSeveral(list: News[]): string {
  const prices = list.map((n) => n.price);
  const [low, high] = [Math.min(...prices), Math.max(...prices)];
  const each = list.map(({ w, name, level, alike }) => {
    const what = w.kind === 'position'
      ? `${name === 'stopLoss' ? 'stop loss' : 'take profit'} ${priceText(level.price)}${alike.length > 1 ? ` of ${alike.length} positions` : ''}`
      : `${ordersOf(w, alike)} at ${priceText(level.price)}${w.kind === 'waiting' ? ' in the waiting list' : ''}`;
    const first = level.ofToday === undefined ? '' : `, ${level.next ? 'first day' : 'today'} ${percent(level.ofToday)}`;
    return `${what} (${percent(level.chance)}${first})`;
  });
  return `may reach ${list.length} levels ${byWhen(list[0].level)} (last price ${low === high ? priceText(low) : `${priceText(low)} to ${priceText(high)}`}): ${each.join('; ')}`;
}

function ordersOf(w: Watched, alike: Watched[]): string {
  const what = `${w.kind === 'waiting' ? 'automatic ' : ''}${w.side === 'buy' ? 'buy' : 'short'} order`;
  return alike.length > 1 ? `${alike.length} ${what}s` : `${what} of $${w.amount}`;
}

function saysNear(w: Watched, name: Name, price: number, alike: Watched[]): string {
  const several = alike.length > 1;
  if (w.kind === 'position') return `may reach its ${name === 'stopLoss' ? 'stop loss' : 'take profit'} ${priceText(price)}${several ? ` of ${alike.length} positions` : ''}`;
  const orders = `${several ? '' : 'the '}${ordersOf(w, alike)}`;
  return `may reach ${priceText(price)}, where ${orders}${w.kind === 'waiting' ? ' in the waiting list' : ''} would be filled`;
}
