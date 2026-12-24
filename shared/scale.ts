import { anchoredVwap, fibLevels, regression, type Weights } from './drawings';
import { timeToIndex, type Pace } from './geometry';
import type { Candle, Shape } from './types';

/** Of the price pane's height, the bars in view keep at least this much: drawings farther away don't count for the scale */
export const BARS_SHARE = 0.5;

/** A straight piece in bar numbers and prices */
type Piece = [x0: number, p0: number, x1: number, p1: number];
/** level = a line of an order, position or alarm, which begins at the newest bar at the latest */
export type Scaled = Shape & { level?: boolean };
interface Where { candles: Candle[]; times: number[]; step: number; pace: Pace; log: boolean; from: number; to: number; weights?: Weights | null }

/**
 * Where a shape is. A ray only if it begins in view (the user's wish), and then to the newest bar or its second point: farther on it would move the
 * scale with every bar scrolled.
 */
function piecesOf(shape: Scaled, { candles, times, step, pace, log, from, to, weights }: Where): Piece[] {
  const { type, points, style } = shape;
  const x = (time: number) => timeToIndex(times, time, step, pace);
  const flat = (start: number, end: number, ...prices: number[]): Piece[] => prices.map((p) => [start, p, end, p]);
  // A bar reaches half a bar to each side
  const begins = (at: number) => at >= from - 0.5 && at <= to + 0.5;
  const [a, b, c] = points;
  switch (type) {
    case 'vline': case 'dateRange': return [];
    case 'hline': return flat(-Infinity, Infinity, a.price);
    case 'hray': case 'target': {
      const start = shape.level ? Math.min(x(a.time), times.length - 1) : x(a.time);
      return begins(start) ? flat(start, Infinity, a.price) : [];
    }
    case 'trend': return [[x(a.time), a.price, x(b.time), b.price]];
    case 'ray': {
      const [xa, xb, newest] = [x(a.time), x(b.time), times.length - 1];
      if (!begins(xa)) return [];
      if (xb <= xa || xb >= newest) return [[xa, a.price, xb, b.price]];
      // It goes on straight on the screen
      const part = (newest - xa) / (xb - xa);
      const end = log && a.price > 0 && b.price > 0 ? a.price * (b.price / a.price) ** part : a.price + (b.price - a.price) * part;
      return [[xa, a.price, newest, end]];
    }
    case 'path': return points.slice(1).map((p, i) => [x(points[i].time), points[i].price, x(p.time), p.price]);
    case 'curve': return [[x(a.time), a.price, x(c.time), c.price], [x(c.time), c.price, x(b.time), b.price]];
    case 'triangle': return [[x(a.time), a.price, x(b.time), b.price], [x(b.time), b.price, x(c.time), c.price], [x(c.time), c.price, x(a.time), a.price]];
    case 'rect': case 'priceRange': return flat(Math.min(x(a.time), x(b.time)), Math.max(x(a.time), x(b.time)), a.price, b.price);
    case 'channel': {
      const [xa, xb, xc] = [x(a.time), x(b.time), x(c.time)];
      const shift = c.price - (a.price + (xb === xa ? 0 : ((b.price - a.price) / (xb - xa)) * (xc - xa)));
      return [[xa, a.price, xb, b.price], [xa, a.price + shift, xb, b.price + shift]];
    }
    case 'fib': {
      const [x0, x1] = [Math.min(x(a.time), x(b.time)), Math.max(x(a.time), x(b.time))];
      // Extended to one side, its levels are rays, which begin at the other end; extended to both, lines
      if (style.extendRight && !style.extendLeft && !begins(x0)) return [];
      if (style.extendLeft && !style.extendRight && !begins(x1)) return [];
      const [one, zero] = style.reverse ? [b, a] : [a, b];
      const prices = fibLevels(style).filter((l) => l.on && l.opacity > 0).map((l) => zero.price + (one.price - zero.price) * l.value);
      return flat(style.extendLeft ? -Infinity : x0, style.extendRight ? Infinity : x1, ...prices);
    }
    case 'regression': {
      const [since, until] = [Math.min(a.time, b.time), Math.max(a.time, b.time)];
      const first = candles.findIndex((k) => k.time >= since);
      if (first < 0) return [];
      const part = candles.slice(first).filter((k) => k.time <= until);
      if (part.length < 2) return [];
      const { slope, start, deviation } = regression(part.map((k) => k.close));
      const last = part.length - 1;
      return [-style.deviations, style.deviations].map((n) => [first, start + n * deviation, first + last, start + slope * last + n * deviation]);
    }
    case 'bars': {
      const prices = (shape.bars ?? []).flat().map((r) => a.price * r);
      return prices.length ? flat(x(a.time), x(b.time), Math.min(...prices), Math.max(...prices)) : [];
    }
    case 'avwap': {
      const anchor = candles.findIndex((k) => k.time + step > a.time);
      if (anchor < 0) return [];
      const { first, values } = anchoredVwap(candles, anchor, weights);
      return values.slice(1).map((v, i) => [first + i, values[i], first + i + 1, v]);
    }
  }
}

/**
 * The prices' range widened by what is drawn within the bars in view (from, to), above and below together only so far that the bars keep BARS_SHARE
 * of the height. The nearest count first. What doesn't fit doesn't count, so that a take profit at ten times the price doesn't press the bars flat.
 * usable = the part of the pane's height that the scale uses, without its margins.
 */
export function withDrawings(range: { low: number; high: number }, shapes: Scaled[], view: Where & { usable?: number }): { low: number; high: number } {
  if (!shapes.length || !view.times.length) return range;
  const log = view.log && range.low > 0;
  const [to, back] = log ? [Math.log, Math.exp] : [(v: number) => v, (v: number) => v];
  const [low, high] = [to(range.low), to(range.high)];
  const room = Math.max(high - low, log ? 0.001 : Math.abs(high) * 0.001) * ((view.usable ?? 1) / BARS_SHARE - 1 + 1e-9);
  const outside: { away: number; at: number }[] = [];
  const count = (price: number) => {
    if (!Number.isFinite(price) || (log && price <= 0)) return;
    const at = to(price);
    const away = Math.max(low - at, at - high);
    if (away > 0 && away <= room) outside.push({ away, at });
  };
  for (const shape of shapes) for (const piece of piecesOf(shape, view)) {
    let [x0, p0, x1, p1] = piece;
    if (x1 < x0) [x0, p0, x1, p1] = [x1, p1, x0, p0];
    if (x1 < view.from || x0 > view.to) continue;
    // Only the part in view; straight on the screen, so also on a log scale
    if (p0 === p1 || x0 === x1) { count(p0); count(p1); continue; }
    const straight = log && p0 > 0 && p1 > 0;
    const at = (x: number) => (straight ? Math.exp(Math.log(p0) + ((Math.log(p1) - Math.log(p0)) * (x - x0)) / (x1 - x0)) : p0 + ((p1 - p0) * (x - x0)) / (x1 - x0));
    count(at(Math.max(x0, view.from)));
    count(at(Math.min(x1, view.to)));
  }
  let [bottom, top] = [low, high];
  for (const { at } of outside.sort((a, b) => a.away - b.away)) {
    const [below, above] = [Math.min(bottom, at), Math.max(top, at)];
    if (low - below + (above - high) <= room) [bottom, top] = [below, above];
  }
  return bottom === low && top === high ? range : { low: back(bottom), high: back(top) };
}

/** A log scale's range, wider (factor above 1) or narrower about its middle */
export function stretchRange({ minValue, maxValue }: { minValue: number; maxValue: number }, factor: number) {
  if (!(minValue > 0) || !(maxValue > 0)) return { minValue, maxValue };
  const middle = Math.sqrt(minValue * maxValue);
  return { minValue: middle * (minValue / middle) ** factor, maxValue: middle * (maxValue / middle) ** factor };
}

/** The factor after dragging an axis from one height to another, by the measure of the chart library's own axis: down squeezes */
export function draggedFactor(factor: number, from: number, to: number, height: number) {
  const at = (y: number) => Math.max(0, height - y) + 0.2 * height;
  return Math.min(20, Math.max(0.05, (factor * at(from)) / at(to)));
}
