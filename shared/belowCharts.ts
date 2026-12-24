import type { Fact } from './columns';
import type { Candle, Split } from './types';
import type { Holding } from './valuationSeries';

// Charts below the price chart, in place of the indicators there (the user's wish, 2026-12-19)

export const BELOW_CHARTS = [
  { key: 'yoy', name: 'Year over year', hint: 'Year over year: the change since the same day a year before, in percent' },
  { key: 'seasonality', name: 'Seasonality', hint: 'Seasonality: each calendar year\'s change since the last close of the year before, by the day of the year. The current year is thick, the average of the full years dashed.' },
  { key: 'valuation', name: 'Valuation', hint: 'Valuation: P/E and growth measures of US shares, funds and indices from the reports at the SEC, the CBBI for Bitcoin' },
] as const;
export type BelowKey = (typeof BELOW_CHARTS)[number]['key'];
export const BELOW_KEY = 'etoro-trading-chart-below';
export const readBelow = (saved: unknown): BelowKey | null => (BELOW_CHARTS.some((c) => c.key === saved) ? (saved as BelowKey) : null);

const DAY = 86_400;
/** How far before a year ago a close may be and still count for it: a month, for monthly figures */
const YEAR_SLACK = 35 * DAY;
/** Seasonality: a year with a longer hole in its prices isn't shown */
const MAX_HOLE = 35 * DAY;

/** The same moment a year earlier (29 February: the 28th) */
function yearBefore(time: number): number {
  const d = new Date(time * 1000);
  const back = Date.UTC(d.getUTCFullYear() - 1, d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes());
  const shifted = new Date(back);
  return (shifted.getUTCMonth() !== d.getUTCMonth() ? back - 86_400_000 : back) / 1000;
}

/** Closes by time, from the bars shown and longer histories (days, weeks), the shown ones winning */
function closesOf(...lists: Candle[][]): { times: number[]; closes: number[] } {
  const byTime = new Map<number, number>();
  for (const list of [...lists].reverse()) for (const c of list) byTime.set(c.time, c.close);
  const times = [...byTime.keys()].sort((a, b) => a - b);
  return { times, closes: times.map((t) => byTime.get(t)!) };
}
/** The last index with a time at or before t, -1 = none */
function atOrBefore(times: number[], t: number): number {
  let [lo, hi] = [0, times.length - 1];
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= t) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found;
}

/** Weekly bars are dated at their start: their close is of the last day */
export const weekEnds = (weeks: Candle[]): Candle[] => weeks.map((w) => ({ ...w, time: w.time + 6 * DAY }));

/** Change of each bar's close since the close a year before, in percent; null where no close of then is known. The earlier histories win. */
export function yearOverYear(bars: Candle[], ...history: Candle[][]): (number | null)[] {
  const { times, closes } = closesOf(bars, ...history);
  return bars.map((b) => {
    const target = yearBefore(b.time);
    const i = atOrBefore(times, target);
    if (i < 0 || target - times[i] > YEAR_SLACK || closes[i] <= 0) return null;
    return (b.close / closes[i] - 1) * 100;
  });
}

/** day = days since 1 January in a leap year (so 1 March is always 60); value = percent since the last close of the year before */
export interface SeasonPoint { day: number; value: number }
export interface SeasonYear { year: number; points: SeasonPoint[] }
const leapDay = (time: number) => {
  const d = new Date(time * 1000);
  return Math.round((Date.UTC(2000, d.getUTCMonth(), d.getUTCDate()) - Date.UTC(2000, 0, 1)) / 86_400_000);
};

/**
 * Each calendar year from the last close of the year before, by day: from daily bars where they reach back to that close,
 * else from weekly ones (dated at their start, so placed at their last day). The average is of the full years, by day.
 */
export function seasonality(days: Candle[], weeks: Candle[], now = Date.now() / 1000): { years: SeasonYear[]; average: SeasonPoint[] } {
  const thisYear = new Date(now * 1000).getUTCFullYear();
  const yearOf = (t: number) => new Date(t * 1000).getUTCFullYear();
  // A week that begins in December and ends in January closes in the new year
  const weekly = weekEnds(weeks);
  const sources = [days, weekly].filter((l) => l.length);
  const first = Math.min(...sources.map((l) => yearOf(l[0].time)));
  const years: SeasonYear[] = [];
  for (let year = first; year <= thisYear; year++) {
    const start = Date.UTC(year, 0, 1) / 1000;
    const end = Date.UTC(year + 1, 0, 1) / 1000;
    for (const list of sources) {
      const before = list.filter((c) => c.time < start).at(-1);
      // A close of the last days of the year before, not of months earlier
      if (!before || start - before.time > 10 * DAY || before.close <= 0) continue;
      const inYear = list.filter((c) => c.time >= start && c.time < end);
      // Whole years only: from the first days of January and without a hole of over 5 weeks (eToro's early weeks of BTC have some)
      const times = [before.time, ...inYear.map((c) => c.time)];
      if (!inYear.length || inYear[0].time - start > 14 * DAY || times.some((x, i) => i > 0 && x - times[i - 1] > MAX_HOLE)) continue;
      years.push({ year, points: inYear.map((c) => ({ day: leapDay(c.time), value: (c.close / before.close - 1) * 100 })) });
      break;
    }
  }
  const full = years.filter((y) => y.year < thisYear);
  const average: SeasonPoint[] = [];
  if (full.length) {
    for (let day = 0; day < 366; day++) {
      const values = full.flatMap((y) => {
        const p = y.points.filter((x) => x.day <= day).at(-1);
        return p ? [p.value] : [];
      });
      if (values.length) average.push({ day, value: values.reduce((a, b) => a + b, 0) / values.length });
    }
  }
  return { years, average };
}

/** Earnings per share of the last 12 months: known = when it was first reported (ms), end = the last day of the period */
export interface EpsPoint { known: number; end: string; eps: number }
const REPORTS = /^10-[KQ]/;
const dayMs = (d: string) => Date.parse(`${d}T00:00:00Z`);

/**
 * Diluted (or basic) EPS of the last 12 months at each period end, from a company's XBRL figures at the SEC: the fiscal year
 * that ends then, else the year to date plus the year before minus the same part of it. A period's newest figure counts (later
 * filings restate older periods after a split), divided by the splits (time in seconds, as from Yahoo) after that filing; it is
 * known from its first filing.
 */
export function trailingEps(facts: Fact[], splits: Split[]): EpsPoint[] {
  const spans = new Map<string, { start: string; end: string; val: number; filed: string; first: string }>();
  for (const f of facts) {
    if (!f.start || !REPORTS.test(f.form) || !Number.isFinite(f.val)) continue;
    const key = `${f.start}/${f.end}`;
    const was = spans.get(key);
    const first = was && was.first < f.filed ? was.first : f.filed;
    if (!was || f.filed > was.filed) spans.set(key, { start: f.start, end: f.end, val: f.val, filed: f.filed, first });
    else was.first = first;
  }
  const adjusted = [...spans.values()].map((s) => {
    const factor = splits.filter((x) => x.time > dayMs(s.filed) / 1000 + DAY && x.ratio > 0).reduce((a, x) => a * x.ratio, 1);
    return { ...s, val: s.val / factor };
  });
  const days = (f: { start: string; end: string }) => (dayMs(f.end) - dayMs(f.start)) / 86_400_000;
  const isYear = (f: { start: string; end: string }) => days(f) >= 350 && days(f) <= 380;
  const near = (a: number, b: number) => Math.abs(a - b) <= 10 * 86_400_000;
  const out: EpsPoint[] = [];
  for (const end of [...new Set(adjusted.map((s) => s.end))].sort()) {
    const ending = adjusted.filter((s) => s.end === end);
    const year = ending.find(isYear);
    let point: EpsPoint | null = year ? { known: dayMs(year.first), end, eps: year.val } : null;
    if (!point) {
      const sofar = ending.filter((s) => days(s) < 350).sort((a, b) => days(b) - days(a))[0];
      const before = sofar && adjusted.find((s) => isYear(s) && near(dayMs(s.end), dayMs(sofar.start) - 86_400_000));
      const same = sofar && adjusted.find((s) => near(dayMs(s.end), dayMs(end) - 365 * 86_400_000) && Math.abs(days(s) - days(sofar)) <= 10);
      if (sofar && before && same) point = { known: Math.max(dayMs(sofar.first), dayMs(before.first), dayMs(same.first)), end, eps: sofar.val + before.val - same.val };
    }
    if (point) out.push(point);
  }
  return out.sort((a, b) => a.known - b.known);
}

/** P/E at each bar from the EPS known then; null before the first report and while earnings are negative */
export function priceEarnings(bars: Candle[], eps: EpsPoint[]): (number | null)[] {
  const known = eps.map((e) => e.known / 1000);
  return bars.map((b) => {
    const i = atOrBefore(known, b.time);
    if (i < 0) return null;
    const e = eps[i].eps;
    return e > 0 ? b.close / e : null;
  });
}
/** The EPS that the P/E at a bar is from */
export function epsAt(time: number, eps: EpsPoint[]): EpsPoint | null {
  const i = atOrBefore(eps.map((e) => e.known / 1000), time);
  return i < 0 ? null : eps[i];
}

/** Daily values (time in seconds) at each bar: the newest up to the bar's end */
export function dailyAt(bars: Candle[], points: [number, number][], seconds: number): (number | null)[] {
  const times = points.map((p) => p[0]);
  return bars.map((b) => {
    const i = atOrBefore(times, b.time + seconds - 1);
    return i < 0 || b.time + seconds - times[i] > 40 * DAY ? null : points[i][1];
  });
}

/** Bitcoin's daily on-chain figures (CoinMetrics' community data): time in seconds, MVRV, hash rate, issuance in USD, price, supply */
export interface ChainDay { time: number; mvrv: number | null; hash: number | null; issuance: number | null; price: number | null; supply: number | null }
/** A day of the on-chain composite: score 0–100 (the mean of the parts' scores) and the parts' own values */
export interface ChainPoint { time: number; score: number; nupl: number; mvrvZ: number; realized: number; puell: number; ribbon: number }
export const ON_CHAIN_PARTS = 'NUPL, MVRV-Z, price over the realized price, Puell multiple and hash ribbon';

/** 0 at low, 100 at high, linear between and held at the ends */
const scale = (value: number, low: number, high: number) => Math.min(100, Math.max(0, ((value - low) / (high - low)) * 100));
const ln = Math.log;

/**
 * A composite of on-chain indicators of Bitcoin (the user's wish, 2026-12-19, after the BBI of Logue on TradingView, without
 * CVDD, which needs coin days destroyed, not in the free data), each scored 0 (bottom zone) to 100 (overheated) between the
 * levels usually quoted for them, not fitted to the cycles:
 * - NUPL = 1 − realized cap / market cap: 0 (capitulation) to 0.75 (euphoria)
 * - MVRV-Z = (market cap − realized cap) / standard deviation of the market cap up to that day: 0 to 7
 * - price / realized price (= MVRV): 1 to 4, logarithmic
 * - Puell multiple = issuance in USD / its 365-day average: 0.5 to 4, logarithmic
 * - hash ribbon = 30-day / 60-day average of the hash rate: 0.95 to 1.10 (below 1 miners capitulate)
 * NUPL and price over realized price both follow from MVRV, so it counts twice, as in the BBI.
 */
export function onChain(days: ChainDay[]): ChainPoint[] {
  const out: ChainPoint[] = [];
  let [n, mean, m2] = [0, 0, 0];
  const issuance: number[] = [];
  const hashes: number[] = [];
  const average = (list: number[], k: number) => (list.length >= k ? list.slice(-k).reduce((a, b) => a + b, 0) / k : null);
  for (const d of [...days].sort((a, b) => a.time - b.time)) {
    if (d.hash !== null && d.hash > 0) hashes.push(d.hash);
    if (d.issuance !== null && d.issuance > 0) issuance.push(d.issuance);
    if (d.price === null || d.supply === null || d.mvrv === null || d.mvrv <= 0) continue;
    const cap = d.price * d.supply;
    // Welford: the standard deviation of all market caps so far, nothing from later days
    n++;
    const delta = cap - mean;
    mean += delta / n;
    m2 += delta * (cap - mean);
    const spread = n > 1 ? Math.sqrt(m2 / (n - 1)) : 0;
    const year = average(issuance, 365);
    const [fast, slow] = [average(hashes, 30), average(hashes, 60)];
    if (!spread || year === null || fast === null || slow === null || n < 365) continue;
    const realizedCap = cap / d.mvrv;
    const point = {
      nupl: 1 - 1 / d.mvrv, mvrvZ: (cap - realizedCap) / spread, realized: realizedCap / d.supply,
      puell: issuance[issuance.length - 1] / year, ribbon: fast / slow,
    };
    const scores = [scale(point.nupl, 0, 0.75), scale(point.mvrvZ, 0, 7), scale(ln(d.mvrv), 0, ln(4)), scale(ln(point.puell), ln(0.5), ln(4)), scale(point.ribbon, 0.95, 1.1)];
    out.push({ time: d.time, score: scores.reduce((a, b) => a + b, 0) / scores.length, ...point });
  }
  return out;
}

/** What the valuation chart has for a ticker. For Bitcoin the on-chain composite is missing while its source doesn't answer. */
export type Valuation =
  /** fund: the holdings that stand for a fund or an index, and how much of it they are */
  | { kind: 'figures'; holdings: Holding[]; fund?: { of: string; weight: number; count: number; builtIn?: boolean } }
  | { kind: 'cbbi'; points: [number, number][]; chain?: ChainPoint[]; chainNote?: string }
  | { kind: 'none'; reason: string };
