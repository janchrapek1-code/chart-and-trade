/**
 * Drawings store real times, while the chart positions bars by index. These convert between the two,
 * interpolating between bars and extrapolating past the ends, so a drawing survives an interval change.
 *
 * step = length of a bar, pace = average time from one bar to the next, with nights and weekends. The first day beyond
 * the ends is counted in full bars, as if the market stayed open, and the rest at the average pace.
 */
const DAY = 86400;
const toBars = (seconds: number, step: number, pace: number) =>
  Math.sign(seconds) * (Math.min(Math.abs(seconds), DAY) / step + Math.max(0, Math.abs(seconds) - DAY) / pace);
const toSeconds = (bars: number, step: number, pace: number) =>
  Math.sign(bars) * (Math.min(Math.abs(bars) * step, DAY) + Math.max(0, Math.abs(bars) - DAY / step) * pace);

/** When the n-th bar after the newest begins (1 = the next), or null where that isn't known: the date label's calendar (shared/future.ts) */
export type Ahead = (n: number) => number | null;
/**
 * pace as a number, or with the calendar of the bars ahead, which then places what lies after the newest bar where the date
 * label shows its date (the user's wish, 2026-12-19: a vertical line at 27 Dec stood at the label's 25 Dec)
 */
export type Pace = number | { average: number; ahead?: Ahead | null };
const averageOf = (pace: Pace) => (typeof pace === 'number' ? pace : pace.average);
const aheadOf = (pace: Pace) => (typeof pace === 'number' ? null : pace.ahead ?? null);
/** The bar number of a time after the newest bar by the calendar, between bars as a fraction, or null beyond what it knows */
function aheadIndex(last: number, newest: number, time: number, ahead: Ahead): number | null {
  // The first bar that begins at the time or after it, doubling and then halving
  let [lo, hi] = [0, 1];
  for (;;) {
    const t = ahead(hi);
    if (t === null) {
      // The calendar ends between lo and hi: its last bar, if the time is before that
      let [known, unknown] = [lo, hi];
      while (unknown - known > 1) {
        const mid = (known + unknown) >> 1;
        if (ahead(mid) === null) unknown = mid;
        else known = mid;
      }
      if (known === lo || ahead(known)! < time) return null;
      hi = known;
      break;
    }
    if (t >= time) break;
    lo = hi;
    hi *= 2;
  }
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (ahead(mid)! >= time) hi = mid;
    else lo = mid;
  }
  const from = lo === 0 ? newest : ahead(lo)!;
  const to = ahead(hi)!;
  return last + lo + (to > from ? (time - from) / (to - from) : 0);
}

export const averagePace = (times: number[], step: number) =>
  (times.length > 20 ? Math.max(step, (times[times.length - 1] - times[0]) / (times.length - 1)) : step);

export function timeToIndex(times: number[], time: number, step: number, paced: Pace = step): number {
  const last = times.length - 1;
  if (last < 0) return 0;
  const pace = averageOf(paced);
  if (time <= times[0]) return toBars(time - times[0], step, pace);
  if (time >= times[last]) {
    const ahead = aheadOf(paced);
    const index = ahead && time > times[last] ? aheadIndex(last, times[last], time, ahead) : null;
    return index ?? last + toBars(time - times[last], step, pace);
  }
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= time) lo = mid;
    else hi = mid;
  }
  return lo + (time - times[lo]) / (times[hi] - times[lo]);
}

export function indexToTime(times: number[], index: number, step: number, paced: Pace = step): number {
  const last = times.length - 1;
  if (last < 0) return 0;
  const pace = averageOf(paced);
  if (index <= 0) return Math.round(times[0] + toSeconds(index, step, pace));
  if (index >= last) {
    const ahead = aheadOf(paced);
    const n = Math.floor(index - last);
    const from = !ahead ? null : n === 0 ? times[last] : ahead(n);
    const to = ahead && from !== null ? ahead(n + 1) : null;
    if (from !== null && to !== null) return Math.round(from + (index - last - n) * (to - from));
    return Math.round(times[last] + toSeconds(index - last, step, pace));
  }
  const i = Math.floor(index);
  return Math.round(times[i] + (index - i) * (times[i + 1] - times[i]));
}

export function distanceToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const len = dx * dx + dy * dy;
  const t = len === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * A price one press of an arrow key up or down: to the next round price (a multiple of 1, 2 or 5 times a power of ten) that is at
 * least a pixel's worth, so that each press shows. fine = one smallest step of the price instead, fast = ten times as far.
 */
export function nudged(from: number, up: boolean, pixel: number, tick: number, how: { fine?: boolean; fast?: boolean } = {}): number {
  let step = tick;
  if (!how.fine && pixel > tick) {
    const power = 10 ** Math.floor(Math.log10(pixel));
    step = power * [1, 2, 5, 10].find((n) => n * power >= pixel * (1 - 1e-9))!;
  }
  if (how.fast) step *= 10;
  const at = from / step;
  const next = (up ? Math.floor(at + 1e-6) + 1 : Math.ceil(at - 1e-6) - 1) * step;
  if (from > 0 && next <= 0) return from;
  return Number(next.toFixed(Math.max(0, Math.round(-Math.log10(tick)))));
}

const TIP_GAP = 14;
/** Half of a ray with its text, and a little space */
const RAY_SPACE = 12;
/**
 * Where a tooltip goes: beside the mouse, on the side with more room, and not over the ray that begins there and goes to the right at
 * the height `ray` (null = not in view).
 */
export function placeTip(mouse: { x: number; y: number }, tip: { width: number; height: number }, chart: { width: number; height: number }, ray: number | null): { left: number; top: number } {
  const right = mouse.x + TIP_GAP;
  const left = right + tip.width <= chart.width ? right : Math.max(0, mouse.x - TIP_GAP - tip.width);
  const [below, above] = [mouse.y + TIP_GAP, mouse.y - TIP_GAP - tip.height];
  const sides = mouse.y > chart.height / 2 ? [above, below] : [below, above];
  // Always inside the chart: a tip beyond the window's edge brought a scrollbar, which moved the chart away from the mouse and
  // took the tip away again, back and forth (the user saw the chart shake, 2026-12-18)
  if (ray === null) return { left, top: sides.find((t) => t >= 0 && t + tip.height <= chart.height) ?? Math.max(0, Math.min(chart.height - tip.height, sides[0])) };
  // Also on the far side of the ray, but never over the mouse
  const beyond = ray > mouse.y ? Math.max(below, ray + RAY_SPACE) : Math.min(above, ray - RAY_SPACE - tip.height);
  const top = [...sides, beyond].find((t) => t >= 0 && t + tip.height <= chart.height && (t >= ray + RAY_SPACE || t + tip.height <= ray - RAY_SPACE));
  if (top !== undefined) return { left, top };
  // No room above or below: to the left of the marker there is no ray
  return { left: Math.max(0, mouse.x - TIP_GAP - tip.width), top: Math.max(0, Math.min(chart.height - tip.height, sides[0])) };
}

/** Price precision, read from the data because the API doesn't state it. */
export function decimalsOf(values: number[]): number {
  let max = 2;
  for (const v of values) {
    // Below 0.000001 a number is written as 2.84e-7: ignoring those showed 0.00 for them
    const [digits, exponent = '0'] = String(v).split('e');
    const dot = digits.indexOf('.');
    const places = (dot < 0 ? 0 : digits.length - dot - 1) - Number(exponent);
    max = Math.max(max, Math.min(places, v !== 0 && Math.abs(v) < 0.0001 ? 12 : 8));
  }
  return max;
}
