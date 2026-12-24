// Fear & Greed: alternative.me's index for crypto, and for everything else an estimate of CNN's, which can't be read by apps

const DAY = 86400;
/** A year of trading days: each part is ranked among its values of that long */
export const RANK_DAYS = 252;
/** Fewer parts than this on a day: no value */
const MIN_PARTS = 4;
/** A part that has no figure on a day (FRED is a day behind, the shares' closes too) keeps its last one for this many days */
const KEEP_DAYS = 5;

export type Series = [number, number][];

export const FEAR_GREED_PARTS = {
  momentum: 'S&P 500 over its 125-day average',
  strength: 'S&P 500 shares at 52-week highs minus those at lows',
  breadth: 'McClellan summation of rising and falling S&P 500 shares',
  junk: 'Junk bond spread over investment grade (lower = greed)',
  volatility: 'VIX over its 50-day average (lower = greed)',
  safeHaven: 'Stocks minus Treasury bonds over 20 days',
  putCall: 'Put/call ratio of SPY options over 5 days (lower = greed)',
} as const;
export type FearGreedPart = keyof typeof FEAR_GREED_PARTS;

/** A day of the estimate: time in seconds (the day's start), score 0–100 and each part's own 0–100 */
export interface FearGreedPoint { time: number; score: number; parts: Partial<Record<FearGreedPart, number>> }

/** What the indicator shows for a ticker */
export type FearGreed =
  | { kind: 'crypto'; points: Series }
  | { kind: 'stocks'; points: FearGreedPoint[] }
  | { kind: 'none'; reason: string };

export const fearGreedName = (score: number) =>
  score < 25 ? 'Extreme fear' : score < 45 ? 'Fear' : score <= 55 ? 'Neutral' : score <= 75 ? 'Greed' : 'Extreme greed';

const dayOf = (time: number) => Math.floor(time / DAY) * DAY;
const byDay = (s: Series) => new Map(s.map(([t, v]) => [dayOf(t), v]));

function average(values: number[], n: number): (number | null)[] {
  let sum = 0;
  return values.map((v, i) => {
    sum += v - (i >= n ? values[i - n] : 0);
    return i >= n - 1 ? sum / n : null;
  });
}

/** Each value's place among the RANK_DAYS values up to it, 0–100: how many of them it is above. With `least`, from that many on. */
export function ranked(s: Series, days = RANK_DAYS, least = days): Series {
  const out: Series = [];
  for (let i = least - 1; i < s.length; i++) {
    const v = s[i][1];
    const from = Math.max(0, i - days + 1);
    let below = 0;
    let same = 0;
    for (let j = from; j <= i; j++) {
      if (s[j][1] < v) below++;
      else if (s[j][1] === v) same++;
    }
    out.push([s[i][0], ((below + (same - 1) / 2) / (i - from)) * 100]);
  }
  return out;
}

/** The price over its average of n days, minus 1 */
export function overAverage(s: Series, n: number): Series {
  const avg = average(s.map(([, v]) => v), n);
  return s.flatMap(([t, v], i) => (avg[i] ? [[t, v / avg[i]! - 1] as [number, number]] : []));
}

/** The put/call ratio's days are collected one request at a time, so it counts before a whole year of them is there */
export const PUT_CALL_LEAST = 60;

/** The average of n days, without those whose n days span a hole in the figures */
export function averageOf(s: Series, n: number): Series {
  const avg = average(s.map(([, v]) => v), n);
  return s.flatMap(([t], i) => (avg[i] !== null && t - s[i - n + 1][0] <= 2 * n * DAY ? [[t, avg[i]!] as [number, number]] : []));
}

/** Stocks' return over n days minus the bonds', on the days both have */
export function safeHaven(stocks: Series, bonds: Series, n = 20): Series {
  const b = byDay(bonds);
  const both = stocks.filter(([t]) => b.has(dayOf(t))).map(([t, v]) => [t, v, b.get(dayOf(t))!] as const);
  return both.slice(n).map(([t, s, o], i) => [t, s / both[i][1] - 1 - (o / both[i][2] - 1)]);
}

/** A member's closes by day (each day's start in seconds) and the day it joined */
export interface MemberCloses { days: number[]; closes: number[]; since: number }

/**
 * From the closes of the index's members: shares at a 52-week high minus those at a low, as a share of those counted
 * (strength), and the McClellan summation index of rising minus falling shares, ratio-adjusted (breadth). CNN takes the
 * NYSE's highs and lows and its up and down volume, which have no free source.
 */
export function memberParts(members: MemberCloses[]): { strength: Series; breadth: Series } {
  const highs = new Map<number, { net: number; count: number }>();
  const moves = new Map<number, { up: number; down: number }>();
  for (const m of members) {
    const { days, closes } = m;
    // Highest and lowest of the year before, by sliding windows of indices
    const maxQ: number[] = [];
    const minQ: number[] = [];
    for (let i = 0; i < closes.length; i++) {
      const day = days[i];
      if (i > 0 && day >= m.since) {
        const moved = moves.get(day) ?? { up: 0, down: 0 };
        if (closes[i] > closes[i - 1]) moved.up++;
        else if (closes[i] < closes[i - 1]) moved.down++;
        moves.set(day, moved);
      }
      while (maxQ.length && maxQ[0] < i - RANK_DAYS + 1) maxQ.shift();
      while (minQ.length && minQ[0] < i - RANK_DAYS + 1) minQ.shift();
      if (i >= RANK_DAYS - 1 && day >= m.since) {
        const h = highs.get(day) ?? { net: 0, count: 0 };
        h.count++;
        if (!maxQ.length || closes[i] >= closes[maxQ[0]]) h.net++;
        else if (!minQ.length || closes[i] <= closes[minQ[0]]) h.net--;
        highs.set(day, h);
      }
      while (maxQ.length && closes[maxQ.at(-1)!] <= closes[i]) maxQ.pop();
      maxQ.push(i);
      while (minQ.length && closes[minQ.at(-1)!] >= closes[i]) minQ.pop();
      minQ.push(i);
    }
  }
  const strength: Series = [...highs].filter(([, h]) => h.count >= 100).sort((a, b) => a[0] - b[0]).map(([d, h]) => [d, h.net / h.count]);
  let [fast, slow, sum] = [0, 0, 0];
  let first = true;
  const breadth: Series = [...moves].filter(([, m]) => m.up + m.down >= 100).sort((a, b) => a[0] - b[0]).map(([d, m]) => {
    const net = ((m.up - m.down) / (m.up + m.down)) * 1000;
    if (first) { [fast, slow, first] = [net, net, false]; }
    fast += 0.1 * (net - fast);
    slow += 0.05 * (net - slow);
    sum += fast - slow;
    return [d, sum];
  });
  return { strength, breadth };
}

export interface FearGreedInputs { spx: Series; vix: Series; stocks: Series; bonds: Series; junk: Series; strength: Series; breadth: Series; putCall?: Series }

/**
 * An estimate of CNN's Fear & Greed index by its published method: each part is ranked among its own values of the year
 * before (0 = the most fearful), and the index is their mean. For CNN's put/call ratio (Cboe's, which refuses apps) it
 * takes Alpha Vantage's of SPY options.
 */
export function fearGreed(i: FearGreedInputs): FearGreedPoint[] {
  const flip = (s: Series): Series => s.map(([t, v]) => [t, -v]);
  const parts: Record<FearGreedPart, Map<number, number>> = {
    momentum: byDay(ranked(overAverage(i.spx, 125))),
    strength: byDay(ranked(i.strength)),
    breadth: byDay(ranked(i.breadth)),
    junk: byDay(ranked(flip(i.junk))),
    volatility: byDay(ranked(flip(overAverage(i.vix, 50)))),
    safeHaven: byDay(ranked(safeHaven(i.stocks, i.bonds))),
    putCall: byDay(ranked(flip(averageOf(i.putCall ?? [], 5)), RANK_DAYS, PUT_CALL_LEAST)),
  };
  const keys = Object.keys(parts) as FearGreedPart[];
  const last: Partial<Record<FearGreedPart, { day: number; value: number }>> = {};
  const out: FearGreedPoint[] = [];
  for (const [t] of i.spx) {
    const day = dayOf(t);
    const now: Partial<Record<FearGreedPart, number>> = {};
    for (const k of keys) {
      const v = parts[k].get(day);
      if (v !== undefined) last[k] = { day, value: v };
      const kept = last[k];
      if (kept && day - kept.day <= KEEP_DAYS * DAY) now[k] = kept.value;
    }
    const values = Object.values(now);
    if (values.length >= MIN_PARTS) out.push({ time: day, score: values.reduce((a, b) => a + b, 0) / values.length, parts: now });
  }
  return out;
}
