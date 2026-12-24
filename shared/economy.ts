// Periods shaded below economic charts (the user's wish, 2026-12-19): US recessions, the Fed's hiking and cutting cycles,
// and whether its balance sheet grew, stayed flat or shrank. Worked out by the service from FRED, drawn by the page.

const DAY = 86_400;

export type EconomyKind = 'recession' | 'hike' | 'cut' | 'rising' | 'flat' | 'falling';
/** from and to in seconds, to = where it no longer applies */
export interface EconomyPeriod { kind: EconomyKind; from: number; to: number; /** Only this half of the chart's height, so that two layers don't blend */ half?: 'upper' | 'lower' }
export type EconomyLayer = 'recessions' | 'rates' | 'balance';
export type EconomyPeriods = Record<EconomyLayer, EconomyPeriod[]>;

export const ECONOMY_LAYERS: { key: EconomyLayer; name: string; hint: string; on: boolean }[] = [
  { key: 'recessions', name: 'Recessions', hint: 'Recessions: US recessions as dated by the NBER (FRED USREC, by month).', on: true },
  { key: 'rates', name: 'Fed hikes and cuts', hint: 'Fed hikes and cuts: from the Fed\'s first rate hike of a cycle to its last (red), and the same for cuts (green). Pauses between cycles aren\'t shaded. With the balance sheet also on, the upper half. From the target rate (FRED DFEDTAR, DFEDTARU).', on: false },
  { key: 'balance', name: 'Fed balance sheet', hint: `Fed balance sheet: rising (green), flat (yellow) or falling (red), by its change over 13 weeks: flat within ±${0.5}%. Runs shorter than 4 weeks join the one before. With the hikes and cuts also on, the lower half. From FRED WALCL.`, on: false },
];

/** A point of a FRED series: time = midnight UTC of the day, week or month it is for */
interface Point { time: number; value: number }

/** Months with USREC 1 */
export function recessionsOf(points: Point[]): EconomyPeriod[] {
  const out: EconomyPeriod[] = [];
  points.forEach((p, i) => {
    const end = points[i + 1]?.time ?? p.time + 31 * DAY;
    if (p.value !== 1) return;
    const last = out.at(-1);
    if (last && last.to === p.time) last.to = end;
    else out.push({ kind: 'recession', from: p.time, to: end });
  });
  return out;
}

/** From the first change of the target rate in one direction to the last one before a change the other way */
export function rateCycles(points: Point[]): EconomyPeriod[] {
  const out: EconomyPeriod[] = [];
  for (let i = 1; i < points.length; i++) {
    const step = points[i].value - points[i - 1].value;
    if (Math.abs(step) < 1e-9) continue;
    const kind = step > 0 ? 'hike' : 'cut';
    const last = out.at(-1);
    // A day at least, so that a single change shows
    if (last?.kind === kind) last.to = points[i].time + DAY;
    else out.push({ kind, from: points[i].time, to: points[i].time + DAY });
  }
  return out;
}

/** Rising, flat or falling by the change over `weeks` points; runs shorter than `shortest` points join the one before */
export function balanceTrends(points: Point[], weeks = 13, flat = 0.005, shortest = 4): EconomyPeriod[] {
  const runs: { kind: EconomyKind; from: number; to: number; n: number }[] = [];
  for (let i = weeks; i < points.length; i++) {
    const change = points[i].value / points[i - weeks].value - 1;
    if (!Number.isFinite(change)) continue;
    const kind: EconomyKind = change > flat ? 'rising' : change < -flat ? 'falling' : 'flat';
    const to = points[i + 1]?.time ?? points[i].time + 7 * DAY;
    const last = runs.at(-1);
    if (last?.kind === kind) { last.to = to; last.n++; } else runs.push({ kind, from: points[i].time, to, n: 1 });
  }
  const out: typeof runs = [];
  for (const run of runs) {
    const last = out.at(-1);
    if (last && (run.n < shortest || last.kind === run.kind)) { last.to = run.to; last.n += run.n; } else out.push({ ...run });
  }
  return out.map(({ kind, from, to }) => ({ kind, from, to }));
}

/** The periods in bar places (−0.5 = the left edge of the first bar), for the chart's background */
export function shadesOf(periods: EconomyPeriod[], times: number[]): { kind: EconomyKind; from: number; to: number; half?: 'upper' | 'lower' }[] {
  if (!times.length) return [];
  /** The last bar that begins at or before t, −1 if none */
  const at = (t: number) => {
    let [lo, hi] = [0, times.length - 1];
    if (times[0] > t) return -1;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (times[mid] <= t) lo = mid; else hi = mid - 1;
    }
    return lo;
  };
  return periods.flatMap((p) => {
    if (p.to <= times[0]) return [];
    const first = Math.max(0, at(p.from));
    const last = at(p.to - 1);
    // After the newest bar, apart from the one it is in
    if (last < first || (first === times.length - 1 && p.from > times[first] + 62 * DAY)) return [];
    return [{ kind: p.kind, from: first - 0.5, to: last + 0.5, ...(p.half ? { half: p.half } : {}) }];
  });
}
