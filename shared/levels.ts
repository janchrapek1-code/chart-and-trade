import type { Candle } from './types';

// Support and resistance found among the bars: of each kind only what is still relevant now.
// Diagonal (the user's rules of 2026-12-21): the two sides make a channel. The leading side follows the trend's start: falling
// from the highest high it is resistance, rising from the lowest low it is support. It is a chain of rays: from the start
// through the later swing high that leaves all bars below it, the next from where that one last touched, and so on. The other
// side is the same chain from the first major low (high) since that start. Its fan also has the rays that join each major record
// low (high) since then with the next one, where no bar has crossed them. On each side the chain's last ray is the line shown,
// the others of the fan. Those are the rays since the last top, of most use in a bear market. Each side's fan also has those of
// most use in a bull market: through any two major lows (highs) since the market's bottom that still hold, the 4 nearest the
// price. Both show in either market. Horizontal: only where the last two or more swing lows (highs) are on a similar level. Swings are of wicks (unlike the W column's, which are of closes).

export type LevelKind = 'support' | 'resistance';
export type LevelShape = 'horizontal' | 'diagonal';
export interface LevelEnd { index: number; price: number }
/** An earlier ray of a diagonal line's chain: from its start through the point where it last touched */
export interface FanLine { from: LevelEnd; to: LevelEnd }
/** ahead = the projection from the last touch to the newest bar; the part before it, from the start, is drawn solid */
export interface FoundLevel { kind: LevelKind; shape: LevelShape; from: LevelEnd; to: LevelEnd; touches: number; ahead: boolean; fan?: FanLine[] }

/** A swing is the farthest bar of so many on both sides. The newest swings need only NEWEST after them. */
const WING = 5;
/** Fans take swings of fewer bars: the lower highs of a fast fall (BTC, November 2026) are only 3 bars apart */
const FAN_WING = 3;
const NEWEST = 3;
/** How near a touch is, in typical bar heights, and how near tops (bottoms) are to count as one level */
const NEAR = 0.35;
const SAME_LEVEL = 0.5;
/** A close beyond a line by more than this many typical bar heights breaks it, and so does a wick by that many */
const BREAK = 0.1;
const WICK = 1;
/** The other side of the channel joins record lows (highs) that are swings of so many bars: not every new low on the way down */
const CHANNEL_WING = 10;
/**
 * Such rays shown on hover, the bars each side of a swing that they go through, and what still counts as a fakeout, not a
 * break: at most so many closes in a row beyond one. So soon after its second swing a ray hasn't proved itself yet: then
 * none may be further beyond it than so many typical bar heights
 */
const NEAREST_SHOWN = 4;
const MARKET_WING = 20;
const FAKEOUT = 3;
const FRESH = 40;
const FRESH_DEPTH = 0.6;
/** Rays since the market's bottom are one where they stay together for so many bars from the newest */
const SAME_AHEAD = 40;
/** A bull or bear market begins with a move of this much (log), or of this many yearly volatilities where that is more */
const MARKET_MOVE = 0.22;
const MARKET_VOLATILITY = 1.25;
/** A highest high (lowest low) among so many of the newest bars makes the trend up (down) */
const RECENT = 20;
/** The chain's and the other earlier rays shown with the drawn one */
const FAN_SHOWN = 3;

/**
 * The bar of the market's bottom: where the running bull market began, or in a bear market the one before it. A bull market
 * begins at the low before a big rise, a bear market at the high before a big fall. Big = more for a ticker that moves a lot.
 */
export function marketBottom(bars: Candle[], n: number): number | undefined {
  if (n < 2 || bars.slice(0, n).some((c) => !(c.close > 0))) return;
  const close = bars.slice(0, n).map((c) => Math.log(c.close));
  const moves = close.slice(1).map((v, i) => v - close[i]);
  const mean = moves.reduce((a, b) => a + b, 0) / moves.length;
  const years = (bars[n - 1].time - bars[0].time) / (365.25 * 86400);
  const yearly = Math.sqrt((moves.reduce((a, b) => a + (b - mean) ** 2, 0) / moves.length) * (moves.length / years));
  const big = Math.max(MARKET_MOVE, MARKET_VOLATILITY * yearly);
  let bull: boolean | undefined;
  let bottom: number | undefined;
  let [low, high] = [0, 0];
  for (let i = 1; i < n; i++) {
    if (close[i] < close[low]) low = i;
    if (close[i] > close[high]) high = i;
    if (bull !== true && close[i] - close[low] >= big) [bull, bottom, high] = [true, low, i];
    else if (bull !== false && close[high] - close[i] >= big) [bull, low] = [false, i];
  }
  // Without any big rise: the lowest close
  return bottom ?? close.indexOf(Math.min(...close));
}

/** Which side leads the channel, and the bar where its chain begins */
function trendStart(bars: Candle[], n: number): { leader: LevelKind; anchor: number } {
  let [high, low] = [0, 0];
  for (let i = 1; i < n; i++) {
    if (bars[i].high > bars[high].high) high = i;
    if (bars[i].low < bars[low].low) low = i;
  }
  const newHighs = high >= n - RECENT;
  if (!newHighs && (low >= n - RECENT || high > low)) return { leader: 'resistance', anchor: high };
  if (!newHighs) return { leader: 'support', anchor: low };
  // New highs: the lowest low is usually long ago, so from the bottom of the deepest fall
  let [peak, worst, bottom] = [0, 0, low];
  for (let i = 1; i < n; i++) {
    const fall = (bars[peak].high - bars[i].low) / Math.abs(bars[peak].high);
    if (fall > worst) [worst, bottom] = [fall, i];
    if (bars[i].high > bars[peak].high) peak = i;
  }
  return { leader: 'support', anchor: bottom };
}

/**
 * Of each kind the last ray of its side of the channel, with up to 3 before it as its fan, and a horizontal level of the last swings. Each is
 * its part up to the last touch and its projection to the newest bar. log = straight on a log scale. The newest bar is still
 * running, so it neither makes nor breaks one.
 */
export function findLevels(bars: Candle[], log: boolean): FoundLevel[] {
  const n = bars.length - 1;
  if (n < 2 * WING + NEWEST) return [];
  const useLog = log && bars.every((c) => c.low > 0 && c.close > 0);
  const to = useLog ? Math.log : (v: number) => v;
  const back = useLog ? Math.exp : (v: number) => v;
  const [high, low, close] = [bars.map((c) => to(c.high)), bars.map((c) => to(c.low)), bars.map((c) => to(c.close))];
  // A typical bar height of the last 50 bars
  const height: number[] = [];
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const own = (j: number) => Math.max(high[j], j ? close[j - 1] : high[j]) - Math.min(low[j], j ? close[j - 1] : low[j]);
    sum += own(i) - (i >= 50 ? own(i - 50) : 0);
    height.push(sum / Math.min(50, i + 1));
  }
  const unit = height[n - 1];
  if (!(unit > 0)) return [];

  const out: FoundLevel[] = [];
  const trend = trendStart(bars, n);
  const bottom = marketBottom(bars, n);
  for (const kind of ['resistance', 'support'] as const) {
    // Both are looked for as resistance: for support everything is upside down
    const sign = kind === 'resistance' ? 1 : -1;
    const edge = kind === 'resistance' ? high : low.map((v) => -v);
    const closed = close.map((v) => sign * v);
    const price = (v: number) => back(sign * v);
    const swingsOf = (wing: number) => {
      const list: number[] = [];
      for (let i = wing; i < n - NEWEST; i++) {
        let top = true;
        // Of equal ones the first counts
        for (let j = i - wing; top && j < i; j++) top = edge[j] < edge[i];
        for (let j = i + 1; top && j <= Math.min(n - 1, i + wing); j++) top = edge[j] <= edge[i];
        if (top) list.push(i);
      }
      return list;
    };
    const swings = swingsOf(WING);
    /** The first close beyond the level after bar `from`, up to the last closed bar, or -1 */
    const breakAfter = (from: number, at: (i: number) => number) => {
      for (let i = from + 1; i < n; i++) if (closed[i] > at(i) + BREAK * unit) return i;
      return -1;
    };
    const brokenAfter = (from: number, at: (i: number) => number) => breakAfter(from, at) >= 0;
    const push = (shape: LevelShape, first: number, last: number, at: (i: number) => number, touches: number, fan?: FanLine[]) => {
      if (last > first) out.push({ kind, shape, from: { index: first, price: price(at(first)) }, to: { index: last, price: price(at(last)) }, touches, ahead: false, fan });
      out.push({ kind, shape, from: { index: last, price: price(at(last)) }, to: { index: n, price: price(at(n)) }, touches, ahead: true, fan });
    };

    // Diagonal: the chain of rays
    const fanSwings = swingsOf(FAN_WING);
    interface Ray { start: number; last: number; at: (i: number) => number; touches: number }
    /** Whether no bar after a crossed the line that begins there. The wicks of the start's own top aside, which can be above a steep ray */
    const holds = (a: number, at: (i: number) => number) => {
      for (let i = a + 1; i < n; i++) {
        if (closed[i] > at(i) + BREAK * unit || (i > a + FAN_WING && edge[i] > at(i) + WICK * height[i])) return false;
      }
      return true;
    };
    const through = (a: number, b: number) => {
      const slope = (edge[b] - edge[a]) / (b - a);
      return (i: number) => edge[a] + slope * (i - a);
    };
    /** The ray from bar a through a later swing with all the others below it, if the chart doesn't cross it */
    const rayFrom = (a: number): Ray | undefined => {
      let [b, slope] = [-1, -Infinity];
      for (const s of fanSwings) {
        const k = (edge[s] - edge[a]) / (s - a);
        if (s > a && k >= slope) [b, slope] = [s, k];
      }
      if (b < 0) return;
      const at = through(a, b);
      if (!holds(a, at)) return;
      const touched = fanSwings.filter((s) => s > a && Math.abs(edge[s] - at(s)) <= NEAR * height[s]);
      return { start: a, last: Math.max(b, ...touched), at, touches: 1 + touched.length };
    };
    /** The first of the highest among these bars */
    const highest = (list: number[]) => list.reduce((best, i) => (edge[i] > edge[best] ? i : best), list[0]);
    /** Each ray from where the one before last touched; where none can be drawn, from the highest swing after */
    const chain = (anchor: number) => {
      const rays: Ray[] = [];
      for (let a = anchor; ;) {
        const ray = rayFrom(a);
        if (ray) {
          rays.push(ray);
          a = ray.last;
          continue;
        }
        const later = fanSwings.filter((s) => s > a);
        if (!later.length) return rays;
        a = highest(later);
      }
    };
    const records = swingsOf(CHANNEL_WING);
    /** The first major swing since `from`, and each later one that goes beyond all of those before it */
    const recordsSince = (from: number) => {
      const path: number[] = [];
      for (const s of records) if (s >= from && (!path.length || edge[s] > edge[path[path.length - 1]])) path.push(s);
      return path;
    };
    /** Each record joined with the next one, where the chart hasn't crossed that ray */
    const joined = (path: number[]) => path.slice(1).flatMap((b, p): Ray[] => {
      const at = through(path[p], b);
      return holds(path[p], at) ? [{ start: path[p], last: b, at, touches: 2 }] : [];
    });
    // The leading side's chain begins at the trend's start, the other one's at the first major swing after it
    let rays: Ray[];
    let others: Ray[] = [];
    if (kind === trend.leader) rays = chain(trend.anchor);
    else {
      const path = recordsSince(trend.anchor);
      rays = path.length ? chain(path[0]) : [];
      // Where there is none since the trend's start, further back: from the nearest earlier swing that gives one
      for (let r = records.length - 1; !rays.length && r >= 0; r--) if (records[r] < trend.anchor) rays = chain(records[r]);
      others = joined(path).filter((o) => !rays.some((c) => c.start === o.start && c.last === o.last));
    }
    /** Whether closes have been beyond the line by more than a fakeout since its start; b is its second swing */
    const broken = (a: number, b: number, at: (i: number) => number) => {
      let run = 0;
      for (let i = a + 1; i < n; i++) {
        run = closed[i] > at(i) + BREAK * unit ? run + 1 : 0;
        if (run > FAKEOUT || (i > b && i <= b + FRESH && closed[i] > at(i) + FRESH_DEPTH * height[i])) return true;
      }
      return false;
    };
    /** The rays through two major swings since the market's bottom that still hold, those nearest the price first */
    const nearest = (from: number) => {
      const major = swingsOf(MARKET_WING).filter((s) => s >= from - MARKET_WING);
      const now = sign * close[n];
      return major.flatMap((a, i) => major.slice(i + 1).flatMap((b): Ray[] => {
        const at = through(a, b);
        return broken(a, b, at) ? [] : [{ start: a, last: b, at, touches: 2 }];
      })).sort((x, y) => Math.abs(x.at(n) - now) - Math.abs(y.at(n) - now));
    };
    const drawn = rays.at(-1);
    if (drawn) {
      // Since the last top: the chain's own earlier rays first, then the newest of the other ones
      const shown = [...others.slice().reverse(), ...rays.slice(0, -1)].slice(-FAN_SHOWN);
      // And since the market's bottom. Lines that would look like one that is there already give their place to others: as near
      // as two tops of one level are, now and some bars ahead. Where they were before doesn't matter for what comes
      const near = (x: Ray, y: Ray, i: number) => Math.abs(x.at(i) - y.at(i)) <= SAME_LEVEL * unit;
      const same = (x: Ray, y: Ray) => near(x, y, n) && near(x, y, n + SAME_AHEAD);
      let more = 0;
      for (const r of bottom === undefined ? [] : nearest(bottom)) {
        if (more === NEAREST_SHOWN) break;
        if ([drawn, ...shown].some((o) => same(r, o))) continue;
        shown.push(r);
        more++;
      }
      const fan = shown.map((r): FanLine => ({ from: { index: r.start, price: price(r.at(r.start)) }, to: { index: r.last, price: price(r.at(r.last)) } }));
      push('diagonal', drawn.start, drawn.last, drawn.at, drawn.touches, fan);
    }

    // Horizontal: the last swings, back from the newest, while they are on a similar level; two at least
    if (swings.length >= 2) {
      const newest = swings[swings.length - 1];
      const run = [newest];
      for (let r = swings.length - 2; r >= 0 && Math.abs(edge[swings[r]] - edge[newest]) <= SAME_LEVEL * height[newest]; r--) run.unshift(swings[r]);
      if (run.length >= 2) {
        const level = Math.max(...run.map((s) => edge[s]));
        const at = () => level;
        if (!brokenAfter(newest, at)) push('horizontal', run[0], newest, at, run.length);
      }
    }
  }
  return out;
}
