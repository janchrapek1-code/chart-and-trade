import { distanceToSegment, timeToIndex, type Pace } from './geometry';
import type { Candle, DrawingType, FibLevel, LineStyle, Point, Shape, Style } from './types';

/** Clicks needed to draw a shape. A path ends with a click on its last point, a bars pattern needs a third click to place it, and a triangle gets its third point by itself. */
export const CLICKS: Record<DrawingType, number> = {
  hline: 1, hray: 1, vline: 1, avwap: 1, target: 1,
  trend: 2, ray: 2, rect: 2, fib: 2, regression: 2, priceRange: 2, dateRange: 2,
  channel: 3, curve: 3, triangle: 2, bars: 3, path: Infinity,
};
export const MAX_PATH_POINTS = 200;
export const MAX_PATTERN_BARS = 500;

/** Number of points a finished shape has */
export function validPointCount(type: DrawingType, n: number) {
  if (type === 'path') return n >= 2 && n <= MAX_PATH_POINTS;
  return n === (type === 'bars' ? 2 : type === 'triangle' ? 3 : CLICKS[type]);
}

export const HAS_TEXT = new Set<DrawingType>(['trend', 'ray', 'hline', 'hray', 'vline', 'rect', 'target', 'channel', 'regression', 'path', 'curve', 'avwap']);
/** Their text is always in the middle of the line */
export const TEXT_CENTRED = new Set<DrawingType>(['channel', 'regression', 'path', 'curve']);
export const HAS_FILL = new Set<DrawingType>(['rect', 'triangle', 'channel', 'regression', 'fib', 'priceRange', 'dateRange', 'path', 'curve']);
export const CAN_EXTEND = new Set<DrawingType>(['fib', 'regression', 'channel']);

export function defaultStyle(type: DrawingType): Style {
  const color = type === 'avwap' ? '#e0559a' : type === 'target' ? '#00bcd4' : '#5b9dff';
  return {
    color, opacity: 100, width: type === 'bars' ? 1 : 2, line: type === 'target' ? 'dotted' : 'solid',
    fill: color, fillOpacity: HAS_FILL.has(type) && type !== 'path' && type !== 'curve' ? 10 : 0,
    textSize: 13, textH: 'center', textV: 'middle',
    extendRight: false, levels: [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1], hiddenLevels: [], oneColor: false, levelLabels: true, trendLine: true,
    deviations: 2, mirror: false, flip: false,
    ...(type === 'fib' ? { prices: true, fibLevels: FIB_DEFAULTS.map((value, i) => ({ value, color: FIB_COLORS[i], opacity: 100, on: value <= 1 })) } : {}),
  };
}

/** The slots of a new Fib retracement, as in TradingView's settings; 1.618 starts off */
const FIB_DEFAULTS = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1, 1.618];
export const FIB_TREND = '#808695';

/** The levels of a Fib retracement, also of one drawn before they had their own settings */
export function fibLevels(style: Style): FibLevel[] {
  if (style.fibLevels?.length) return style.fibLevels;
  return [...style.levels].sort((p, q) => p - q).map((value, i) => ({
    value, on: true, opacity: style.hiddenLevels.includes(value) ? 0 : 100,
    color: style.oneColor ? (style.color === 'auto' ? FIB_COLORS[0] : style.color) : FIB_COLORS[i % FIB_COLORS.length],
  }));
}

/** New levels, with the older fields kept in step (the scale and the service's check read those) */
export function withFibLevels(list: FibLevel[]): Partial<Style> {
  const on = list.filter((l) => l.on);
  const levels = on.length ? [...new Set(on.map((l) => l.value))] : [list[0]?.value ?? 0];
  return {
    fibLevels: list, levels,
    hiddenLevels: on.length ? on.filter((l) => l.opacity === 0).map((l) => l.value) : levels,
    oneColor: new Set(on.map((l) => l.color)).size <= 1,
  };
}

/** A level's name beside its line: 0.618 or 61.8% */
export function fibName(value: number, percents?: boolean) {
  return percents ? `${Number((value * 100).toFixed(4))}%` : String(value);
}

export type XY = [number, number];
export type Part =
  | { kind: 'line'; at: XY[]; color?: string; alpha?: number; line?: LineStyle; width?: number; arrow?: boolean }
  | { kind: 'fill'; at: XY[]; color?: string }
  /** readable: darkened in light mode as far as needed to be read on white (Fib labels in their levels' colours, the user's wish, 2026-12-19) */
  | { kind: 'text'; at: XY; text: string; align: CanvasTextAlign; base: CanvasTextBaseline; color: string; size: number; angle?: number; box?: boolean; readable?: boolean }
  /** Lines of white text in a box, centred on a point: above it or below it */
  | { kind: 'note'; at: XY; lines: string[]; above: boolean; color: string };

/** What a shape needs to know about the chart */
export interface View {
  x: (time: number) => number | null;
  y: (price: number) => number | null;
  width: number;
  height: number;
  candles: Candle[];
  times: number[];
  step: number;
  /** Average time between bars, for points beyond them */
  pace?: Pace;
  format: (price: number) => string;
  /** Where text on a horizontal line must end, left of a label at its right end */
  textEnd?: number;
  /** Where the text of a horizontal line begins, if it was moved along the line to cover no other, and above or below the line where none was free */
  textLeft?: { left: number; side?: 'above' | 'below' };
  weights?: Weights | null;
}

const FIB_COLORS = ['#9aa3b5', '#ef6461', '#e59a3c', '#e5c454', '#2fb380', '#35b0b5', '#5b9dff', '#9b7be0', '#e0559a'];
const mid = (a: number, b: number) => (a + b) / 2;

export function duration(seconds: number) {
  const m = Math.round(Math.abs(seconds) / 60);
  const [d, h] = [Math.floor(m / 1440), Math.floor((m % 1440) / 60)];
  return [d && `${d}d`, h && `${h}h`, (m % 60 || m === 0) && `${m % 60}m`].filter(Boolean).join(' ');
}

/** Least-squares line through the closes, and their standard deviation around it */
export function regression(closes: number[]) {
  const n = closes.length;
  const mx = (n - 1) / 2;
  const my = closes.reduce((a, b) => a + b, 0) / n;
  let sxy = 0;
  let sxx = 0;
  closes.forEach((c, i) => { sxy += (i - mx) * (c - my); sxx += (i - mx) ** 2; });
  const slope = sxx ? sxy / sxx : 0;
  const start = my - slope * mx;
  const deviation = Math.sqrt(closes.reduce((s, c, i) => s + (c - start - slope * i) ** 2, 0) / n);
  return { slope, start, deviation };
}

/** Volume-weighted average price from the first candle given. Without any volume every bar counts the same. */
export function vwap(candles: Candle[]) {
  const hasVolume = candles.some((c) => c.volume);
  let pv = 0;
  let v = 0;
  const values = candles.map((c) => {
    const typical = (c.high + c.low + c.close) / 3;
    const weight = hasVolume ? (c.volume ?? 0) : 1;
    pv += typical * weight;
    v += weight;
    return v ? pv / v : typical;
  });
  return { values, hasVolume };
}

/** For VWAP, where the candles' own volume isn't to be used (coins have an exchange's): one for each candle. waiting = they aren't here yet. */
export interface Weights { values: (number | null)[]; waiting?: boolean }

/** The VWAP from a candle on. With weights it begins at the first that has one: before, it would only follow the price. */
export function anchoredVwap(candles: Candle[], from: number, weights?: Weights | null) {
  if (!weights) return { first: from, ...vwap(candles.slice(from)) };
  const start = weights.values.findIndex((w, i) => i >= from && !!w);
  const first = start < 0 ? from : start;
  const part = candles.slice(first).map((c, i) => ({ ...c, volume: start < 0 ? 0 : weights.values[first + i] ?? 0 }));
  return { first, ...vwap(part) };
}

/** The candles between two times as a pattern that can be placed at any price */
export function makePattern(candles: Candle[], a: number, b: number): number[][] {
  const [from, to] = [Math.min(a, b), Math.max(a, b)];
  const part = candles.filter((c) => c.time >= from && c.time <= to).slice(0, MAX_PATTERN_BARS);
  if (!part.length) return [];
  const base = part[0].open;
  return part.map((c) => [c.open / base, c.high / base, c.low / base, c.close / base]);
}

/**
 * Keeps a triangle symmetrical, with a vertical axis through its second point. Points are in bars (x) and prices.
 * moved = the point that was dragged: the opposite one follows, or both if the tip was.
 */
export function symmetrical([a, tip, b]: { x: number; price: number }[], moved: number): { x: number; price: number }[] {
  if (moved === 1) {
    const half = (b.x - a.x) / 2;
    const price = mid(a.price, b.price);
    return [{ x: tip.x - half, price }, tip, { x: tip.x + half, price }];
  }
  return moved === 2 ? [{ x: 2 * tip.x - b.x, price: b.price }, tip, b] : [a, tip, { x: 2 * tip.x - a.x, price: a.price }];
}

export function patternBars(bars: number[][], mirror: boolean, flip: boolean): number[][] {
  let out = bars;
  if (mirror) out = [...out].reverse().map(([o, h, l, c]) => [c, h, l, o]);
  if (flip) out = out.map(([o, h, l, c]) => [1 / o, 1 / l, 1 / h, 1 / c]);
  const base = out[0]?.[0] ?? 1;
  return out.map((b) => b.map((v) => v / base));
}

/**
 * A bars pattern's prices: its first open at points[0].price and its last close at points[1].price, the other prices in proportion
 * (the vertical scale, since 2026-12-19, the user's wish; before that points[1] was always the last close at the first open's
 * scale, so older patterns look the same; TradingView's two points mean the same). k = 1 is the copied bars' own scale.
 */
export function barsScale(shape: Pick<Shape, 'bars' | 'style' | 'points'>) {
  const bars = patternBars(shape.bars ?? [], shape.style.mirror, shape.style.flip);
  const last = bars.at(-1)?.[3] ?? 1;
  const p0 = shape.points[0].price;
  const p1 = shape.points[1]?.price;
  // A pattern that ends where it began can't have its scale in its points. Both points at one price would be a flat line: patterns
  // were saved like that when they were made, until 2026-12-21.
  const k = p1 !== undefined && p1 !== p0 && Math.abs(last - 1) > 1e-9 && p0 > 0 ? (p1 - p0) / (p0 * (last - 1)) : 1;
  return { bars, last, k, price: (r: number) => p0 * (1 + k * (r - 1)) };
}
const barsEnd = (p0: number, last: number, k: number) => p0 * (1 + k * (last - 1));
/** The points of a new pattern that starts at `at` and ends at the time of `end`, on the copied bars' own scale */
export function barsPlaced(at: Point, end: Point, bars: number[][], style: Style): Point[] {
  const { last } = barsScale({ bars, style, points: [at] });
  return [at, { ...end, price: at.price * last }];
}
/** The points after turning a pattern around (mirror, flip): the same scale */
export function barsTurned(shape: Shape, change: Partial<Style>): Point[] {
  const { k } = barsScale(shape);
  const { last } = barsScale({ ...shape, style: { ...shape.style, ...change } });
  return [shape.points[0], { ...shape.points[1], price: barsEnd(shape.points[0].price, last, k) }];
}
/** Moved by a price: the same scale */
export function barsMoved(shape: Shape, by: number, times: [number, number]): Point[] {
  const { k, last } = barsScale(shape);
  const p0 = shape.points[0].price + by;
  if (p0 <= 0) return shape.points;
  return [{ time: times[0], price: p0 }, { time: times[1], price: barsEnd(p0, last, k) }];
}
/**
 * The points after a corner of a pattern's frame was dragged, like a rectangle's: 0 top left, 1 top right, 2 bottom right, 3 bottom
 * left. The edges are its highest high and lowest low.
 */
export function barsResized(shape: Shape, corner: number, to: Point): Point[] {
  const { bars, last, price } = barsScale(shape);
  const hi = Math.max(...bars.map((b) => b[1]));
  const lo = Math.min(...bars.map((b) => b[2]));
  if (!(hi > lo)) return shape.points;
  // Upside down (a negative scale) the high is the bottom edge
  const upright = price(hi) >= price(lo);
  const top = corner <= 1;
  const [eHi, eLo] = top === upright ? [to.price, price(lo)] : [price(hi), to.price];
  const w = (eHi - eLo) / (hi - lo);
  const p0 = eHi - w * (hi - 1);
  if (p0 <= 0) return shape.points;
  const [a, b] = shape.points;
  const leftFirst = a.time <= b.time;
  const left = corner === 0 || corner === 3;
  const times = left === leftFirst ? [to.time, b.time] : [a.time, to.time];
  return [{ time: times[0], price: p0 }, { time: times[1], price: p0 + w * (last - 1) }];
}

type TextPart = Extract<Part, { kind: 'text' }>;
/** Roughly the width of a text and the space around it, without a canvas to measure it */
const textWidth = (text: string, size: number) => text.length * size * 0.6 + 12;

/** fit = above the line if it is too short to have the text on it */
function lineText(shape: Shape, a: XY, b: XY, fit = false): TextPart[] {
  if (!shape.text) return [];
  const { color, textSize } = shape.style;
  const textH = TEXT_CENTRED.has(shape.type) ? 'center' : shape.style.textH;
  const short = fit && textWidth(shape.text, textSize) > Math.hypot(b[0] - a[0], b[1] - a[1]) * 0.8;
  const textV = short && shape.style.textV === 'middle' ? 'top' : shape.style.textV;
  const [l, r] = a[0] <= b[0] ? [a, b] : [b, a];
  const t = textH === 'left' ? 0 : textH === 'right' ? 1 : 0.5;
  const angle = Math.atan2(r[1] - l[1], r[0] - l[0]);
  const shift = textV === 'top' ? -6 : textV === 'bottom' ? 6 : 0;
  return [{
    kind: 'text', text: shape.text, color, size: textSize, angle, align: textH,
    base: textV === 'top' ? 'bottom' : textV === 'bottom' ? 'top' : 'middle',
    at: [l[0] + (r[0] - l[0]) * t - Math.sin(angle) * shift, l[1] + (r[1] - l[1]) * t + Math.cos(angle) * shift],
  }];
}

/** A horizontal line's text, anchored at `left` instead, and above or below the line (then the line has no gap) */
function movedText(words: TextPart[], moved: View['textLeft']): TextPart[] {
  if (!moved) return words;
  return words.map((t) => {
    // left = the anchor of its alignment, measured by the layer
    const x = moved.left;
    return moved.side ? { ...t, at: [x, t.at[1] + (moved.side === 'above' ? -3 : 3)], base: moved.side === 'above' ? 'bottom' : 'top' } : { ...t, at: [x, t.at[1]] };
  });
}

/** The part of a line between two distances from its start */
function piece(pts: XY[], from: number, to: number): XY[] {
  const out: XY[] = [];
  let done = 0;
  for (let i = 1; i < pts.length; i++) {
    const [p, q] = [pts[i - 1], pts[i]];
    const len = Math.hypot(q[0] - p[0], q[1] - p[1]);
    const at = (d: number): XY => [p[0] + ((q[0] - p[0]) * (d - done)) / len, p[1] + ((q[1] - p[1]) * (d - done)) / len];
    if (len && done < to && done + len > from) {
      if (!out.length) out.push(at(Math.max(from, done)));
      out.push(at(Math.min(to, done + len)));
    }
    done += len;
  }
  return out;
}

/** A line with a gap where its text stands on it. The gap can still be clicked. */
function gapped(pts: XY[], [t]: TextPart[], extra: Partial<Extract<Part, { kind: 'line' }>> = {}): Part[] {
  if (!t || t.base !== 'middle') return [{ ...extra, kind: 'line', at: pts }];
  const w = textWidth(t.text, t.size);
  const shift = t.align === 'left' ? w / 2 - 6 : t.align === 'right' ? 6 - w / 2 : 0;
  const [x, y] = [t.at[0] + Math.cos(t.angle ?? 0) * shift, t.at[1] + Math.sin(t.angle ?? 0) * shift];
  // How far along the line the middle of the text is
  let [total, middle, nearest] = [0, 0, Infinity];
  for (let i = 1; i < pts.length; i++) {
    const [p, q] = [pts[i - 1], pts[i]];
    const [dx, dy] = [q[0] - p[0], q[1] - p[1]];
    const len = Math.hypot(dx, dy);
    const along = len ? Math.max(0, Math.min(1, ((x - p[0]) * dx + (y - p[1]) * dy) / len ** 2)) : 0;
    const away = Math.hypot(p[0] + dx * along - x, p[1] + dy * along - y);
    if (away < nearest) [nearest, middle] = [away, total + len * along];
    total += len;
  }
  const line = (from: number, to: number, more = {}): Part[] => {
    const at = piece(pts, from, to);
    return at.length > 1 ? [{ ...extra, ...more, kind: 'line', at }] : [];
  };
  return [...line(0, middle - w / 2, { arrow: false }), ...line(middle - w / 2, middle + w / 2, { alpha: 0, arrow: false }), ...line(middle + w / 2, total)];
}

/** The straight part of a path that is halfway along it */
function middlePart(pts: XY[]): [XY, XY] {
  const lengths = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]));
  let left = lengths.reduce((a, b) => a + b, 0) / 2;
  const i = Math.max(0, lengths.findIndex((len) => (left -= len) <= 0));
  return [pts[i], pts[i + 1] ?? pts[i]];
}
/** As long and steep as from a to b, but with its middle at m */
const around = (m: XY, a: XY, b: XY): [XY, XY] => [[m[0] - (b[0] - a[0]) / 2, m[1] - (b[1] - a[1]) / 2], [m[0] + (b[0] - a[0]) / 2, m[1] + (b[1] - a[1]) / 2]];

/**
 * mark = a circle shown while selected where there is no handle to grab: the start of a level's ray. active = parts drawn only while
 * selected: the frame of a bars pattern.
 */
export interface Built { parts: Part[]; handles: XY[]; mark?: XY; active?: Part[] }

/** Turns a shape into lines, fills and texts on the screen. Handles are the points that can be dragged one by one. */
export function buildShape(shape: Shape, v: View): Built | null {
  const { type, points, style, text } = shape;
  const at: XY[] = [];
  for (const p of points) {
    const x = type === 'hline' ? 0 : v.x(p.time);
    const y = type === 'vline' || type === 'avwap' ? 0 : v.y(p.price);
    if (x === null || y === null) return null;
    at.push([x, y]);
  }
  if (!at.length) return null;
  const [a, b, c] = at;
  const fill = (pts: XY[]): Part[] => (style.fillOpacity ? [{ kind: 'fill', at: pts }] : []);
  const label = (x: number, y: number, s: string, align: CanvasTextAlign, base: CanvasTextBaseline, color: string, box = false): Part =>
    ({ kind: 'text', at: [x, y], text: s, align, base, color, size: 12, box });

  switch (type) {
    case 'hline': {
      const y = a[1];
      const words = movedText(lineText(shape, [8, y], [Math.min(v.width, v.textEnd ?? Infinity) - 8, y]), v.textLeft);
      return { parts: [...gapped([[0, y], [v.width, y]], words), ...words], handles: [] };
    }
    case 'target':
    case 'hray': {
      const end: XY = [Math.max(v.width, a[0]), a[1]];
      const words = movedText(lineText(shape, [Math.max(0, a[0]) + 8, a[1]], [Math.min(end[0], v.textEnd ?? Infinity) - 8, a[1]]), v.textLeft);
      return { parts: [...gapped([[Math.max(a[0], -50), a[1]], end], words), ...words], handles: [a] };
    }
    case 'vline': {
      const x = a[0];
      const { textV, textH } = style;
      // The text reads upwards, on the line or beside it
      const words: TextPart[] = text ? [{
        kind: 'text', text, angle: -Math.PI / 2, color: style.color, size: style.textSize,
        at: [x + (textH === 'left' ? -4 : textH === 'right' ? 4 : 0), textV === 'top' ? 8 : textV === 'bottom' ? v.height - 8 : v.height / 2],
        align: textV === 'top' ? 'right' : textV === 'bottom' ? 'left' : 'center',
        base: textH === 'left' ? 'bottom' : textH === 'right' ? 'top' : 'middle',
      }] : [];
      return { parts: [...gapped([[x, 0], [x, v.height]], words), ...words], handles: [] };
    }
    case 'trend': {
      const words = lineText(shape, a, b, true);
      return { parts: [...gapped(at, words), ...words], handles: at };
    }
    case 'ray': {
      const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
      const len = Math.hypot(dx, dy) || 1;
      const far = Math.max(len, Math.hypot(v.width, v.height) + Math.hypot(a[0] - v.width / 2, a[1] - v.height / 2));
      const words = lineText(shape, a, b, true);
      return { parts: [...gapped([a, [a[0] + (dx / len) * far, a[1] + (dy / len) * far]], words), ...words], handles: at };
    }
    case 'curve': {
      // A quadratic curve that passes through the third point halfway
      const ctrl: XY = [2 * c[0] - mid(a[0], b[0]), 2 * c[1] - mid(a[1], b[1])];
      const pts = Array.from({ length: 41 }, (_, i): XY => {
        const t = i / 40;
        const u = 1 - t;
        return [u * u * a[0] + 2 * u * t * ctrl[0] + t * t * b[0], u * u * a[1] + 2 * u * t * ctrl[1] + t * t * b[1]];
      });
      const words = lineText(shape, ...around(c, a, b), true);
      return { parts: [...fill(pts), ...gapped(pts, words), ...words], handles: at };
    }
    case 'path': {
      const words = lineText(shape, ...middlePart(at), true);
      return { parts: [...fill(at), ...gapped(at, words, { arrow: true }), ...words], handles: at };
    }
    case 'triangle':
      return { parts: [...fill(at), { kind: 'line', at: [...at, a] }], handles: at };
    case 'rect': {
      const pts: XY[] = [a, [b[0], a[1]], b, [a[0], b[1]]];
      const parts: Part[] = [...fill(pts), { kind: 'line', at: [...pts, a] }];
      if (text) {
        const { textH, textV } = style;
        // Above and below it, the text begins and ends where the rectangle does
        const inset = textV === 'middle' ? 6 : 0;
        const [l, r] = [Math.min(a[0], b[0]) + inset, Math.max(a[0], b[0]) - inset];
        const [top, bottom] = [Math.min(a[1], b[1]) - 5, Math.max(a[1], b[1]) + 5];
        parts.push({
          kind: 'text', text, align: textH, base: textV === 'top' ? 'bottom' : textV === 'bottom' ? 'top' : 'middle', color: style.color, size: style.textSize,
          at: [textH === 'left' ? l : textH === 'right' ? r : mid(l, r), textV === 'top' ? top : textV === 'bottom' ? bottom : mid(top, bottom)],
        });
      }
      return { parts, handles: at };
    }
    case 'channel': {
      const slope = b[0] === a[0] ? 0 : (b[1] - a[1]) / (b[0] - a[0]);
      const gap = c[1] - (a[1] + slope * (c[0] - a[0]));
      const words = lineText(shape, [a[0], a[1] + gap / 2], [b[0], b[1] + gap / 2], true);
      // Extended to the right edge from its right end (the user's wish, 2026-12-19); the text stays in the middle of the drawn part
      const [left, right]: XY[] = a[0] <= b[0] ? [a, b] : [b, a];
      const end: XY = style.extendRight && right[0] < v.width && a[0] !== b[0] ? [v.width, right[1] + slope * (v.width - right[0])] : right;
      const [p, q, p2, q2]: XY[] = [left, end, [left[0], left[1] + gap], [end[0], end[1] + gap]];
      const centre: [XY, XY] = [[p[0], p[1] + gap / 2], [q[0], q[1] + gap / 2]];
      return {
        parts: [
          ...fill([p, q, q2, p2]), { kind: 'line', at: [p, q] }, { kind: 'line', at: [p2, q2] },
          ...gapped(centre, words, { line: 'dashed', width: 1, alpha: 0.6 }), ...words,
        ],
        handles: at,
      };
    }
    case 'fib': {
      // As on TradingView: the first click is level 1, the second is level 0, unless reversed
      const [one, zero] = style.reverse ? [points[1], points[0]] : points;
      const left = style.extendLeft ? Math.min(0, a[0], b[0]) : Math.min(a[0], b[0]);
      const right = style.extendRight ? Math.max(v.width, a[0], b[0]) : Math.max(a[0], b[0]);
      const fills: Part[] = [];
      const lines: Part[] = style.trendLine ? [{ kind: 'line', at: [a, b], color: style.trendColor ?? FIB_TREND, line: style.trendStyle ?? 'dashed', width: style.trendWidth ?? 1, alpha: (style.trendOpacity ?? 100) / 100 }] : [];
      const [names, prices] = [style.levelLabels, style.prices ?? style.levelLabels];
      let previous: number | null = null;
      // Each band between two levels has the colour of its upper level; a level with no line still limits it
      fibLevels(style).filter((l) => l.on).sort((p, q) => p.value - q.value).forEach((l) => {
        const price = zero.price + (one.price - zero.price) * l.value;
        const y = v.y(price);
        if (y === null) return;
        if (previous !== null && style.fillOpacity) fills.push({ kind: 'fill', at: [[left, previous], [right, previous], [right, y], [left, y]], color: l.color });
        if (l.opacity > 0) {
          lines.push({ kind: 'line', at: [[left, y], [right, y]], color: l.color, alpha: l.opacity / 100 });
          const words = [names && fibName(l.value, style.percents), prices && (names ? `(${v.format(price)})` : v.format(price))].filter(Boolean).join(' ');
          // Left of the levels, or just above them where they reach the left edge
          if (words) lines.push({ ...(style.extendLeft ? label(left + 5, y - 3, words, 'left', 'bottom', l.color) : label(left - 5, y, words, 'right', 'middle', l.color)) as Extract<Part, { kind: 'text' }>, readable: true });
        }
        previous = y;
      });
      return { parts: [...fills, ...lines], handles: at };
    }
    case 'regression': {
      const [t0, t1] = [Math.min(points[0].time, points[1].time), Math.max(points[0].time, points[1].time)];
      const part = v.candles.filter((k) => k.time >= t0 && k.time <= t1);
      if (part.length < 2) return { parts: [{ kind: 'line', at: [a, b], line: 'dotted' }], handles: at };
      const { slope, start, deviation } = regression(part.map((k) => k.close));
      const offset = deviation * style.deviations;
      const last = part.length - 1;
      const x0 = v.x(part[0].time);
      const x1 = v.x(part[last].time);
      if (x0 === null || x1 === null) return null;
      const end = style.extendRight && x1 > x0 && x1 < v.width ? (last * (v.width - x0)) / (x1 - x0) : last;
      // Sampled, because a straight line in prices is bent on a logarithmic scale
      const curve = (shift: number) => {
        const pts: XY[] = [];
        for (let i = 0; i <= 24; i++) {
          const k = (end * i) / 24;
          const y = v.y(start + slope * k + shift);
          if (y !== null) pts.push([x0 + ((x1 - x0) * k) / last, y]);
        }
        return pts;
      };
      const [up, base, down] = [curve(offset), curve(0), curve(-offset)];
      const ends: XY[] = [[x0, v.y(start) ?? 0], [x1, v.y(start + slope * last) ?? 0]];
      const words = lineText(shape, ...around([mid(x0, x1), v.y(start + (slope * last) / 2) ?? 0], ends[0], ends[1]), true);
      const partial: Part[] = t0 < v.candles[0].time ? [label(x0 + 6, (up[0]?.[1] ?? 0) - 6, 'Regression (from the oldest bar loaded)', 'left', 'bottom', style.color)] : [];
      return {
        parts: [...fill([...up, ...[...down].reverse()]), { kind: 'line', at: up }, ...gapped(base, words, { line: 'dashed', width: 1 }), { kind: 'line', at: down }, ...words, ...partial],
        handles: points[0].time <= points[1].time ? ends : [ends[1], ends[0]],
      };
    }
    case 'priceRange': {
      const change = points[1].price - points[0].price;
      const x = mid(a[0], b[0]);
      const percent = points[0].price ? (change / points[0].price) * 100 : 0;
      const sign = change > 0 ? '+' : change < 0 ? '−' : '';
      const up = b[1] < a[1];
      return {
        parts: [
          ...fill([a, [b[0], a[1]], b, [a[0], b[1]]]),
          { kind: 'line', at: [a, [b[0], a[1]]] }, { kind: 'line', at: [[a[0], b[1]], b] }, { kind: 'line', at: [[x, a[1]], [x, b[1]]], arrow: true },
          label(x, b[1] + (up ? -8 : 8), `${sign}${v.format(Math.abs(change))} (${sign}${Math.abs(percent).toFixed(2)}%)`, 'center', up ? 'bottom' : 'top', style.color, true),
        ],
        handles: at,
      };
    }
    case 'dateRange': {
      const bars = Math.round(timeToIndex(v.times, points[1].time, v.step, v.pace) - timeToIndex(v.times, points[0].time, v.step, v.pace));
      const y = mid(a[1], b[1]);
      return {
        parts: [
          ...fill([a, [b[0], a[1]], b, [a[0], b[1]]]),
          { kind: 'line', at: [a, [a[0], b[1]]] }, { kind: 'line', at: [[b[0], a[1]], b] }, { kind: 'line', at: [[a[0], y], [b[0], y]], arrow: true },
          label(mid(a[0], b[0]), Math.max(a[1], b[1]) + 8, `${bars} bar${Math.abs(bars) === 1 ? '' : 's'}, ${duration(points[1].time - points[0].time)}`, 'center', 'top', style.color, true),
        ],
        handles: at,
      };
    }
    case 'bars': {
      const { bars, price } = barsScale(shape);
      const gap = bars.length > 1 ? (b[0] - a[0]) / (bars.length - 1) : 8;
      const tick = Math.abs(gap) * 0.35;
      const parts: Part[] = [];
      const ys: number[] = [];
      bars.forEach((bar, i) => {
        const [o, h, l, k] = bar.map((r) => v.y(price(r)));
        if (o === null || h === null || l === null || k === null) return;
        const x = a[0] + gap * i;
        parts.push({ kind: 'line', at: [[x, h], [x, l]] }, { kind: 'line', at: [[x - tick, o], [x, o]] }, { kind: 'line', at: [[x, k], [x + tick, k]] });
        ys.push(h, l);
      });
      if (!ys.length) return { parts, handles: [] };
      // A frame with a handle at each corner while selected, to resize it like a rectangle (the user's wish, 2026-12-19)
      const [top, bottom] = [Math.min(...ys), Math.max(...ys)];
      const [left, right] = [Math.min(a[0], b[0]) - tick, Math.max(a[0], b[0]) + tick];
      const corners: XY[] = [[left, top], [right, top], [right, bottom], [left, bottom]];
      return { parts, handles: corners, active: [{ kind: 'line', at: [...corners, corners[0]], line: 'dashed', width: 1, alpha: 0.6 }] };
    }
    case 'avwap': {
      const anchor = v.candles.findIndex((k) => k.time + v.step > points[0].time);
      if (anchor < 0) return { parts: [{ kind: 'line', at: [[a[0], 0], [a[0], v.height]], line: 'dotted', width: 1 }], handles: [] };
      const { first, values, hasVolume } = anchoredVwap(v.candles, anchor, v.weights);
      const part = v.candles.slice(first);
      const pts: XY[] = [];
      values.forEach((value, i) => {
        const [x, y] = [v.x(part[i].time), v.y(value)];
        if (x !== null && y !== null) pts.push([x, y]);
      });
      if (!pts.length) return null;
      const notes = [
        !hasVolume && (v.weights?.waiting ? 'reading the volume' : 'no volume data'),
        first > anchor ? 'from the first bar with volume' : points[0].time < v.candles[0].time && 'from the oldest bar loaded',
      ].filter(Boolean);
      return {
        parts: [{ kind: 'line', at: pts }, label(pts[0][0] + 6, pts[0][1] - 6, `${text || 'VWAP'}${notes.length ? ` (${notes.join(', ')})` : ''}`, 'left', 'bottom', style.color)],
        handles: [pts[0]],
      };
    }
  }
}

/** The distance between two points. It is only looked at, never saved. */
export interface Measure { type: 'measure'; points: Point[]; style: Style }
const MEASURE_UP = '#3b82f6';
const MEASURE_DOWN = '#ef6461';
export const measureOf = (from: Point, to: Point): Measure => {
  const color = to.price < from.price ? MEASURE_DOWN : MEASURE_UP;
  return { type: 'measure', points: [from, to], style: { ...defaultStyle('rect'), color, fill: color, fillOpacity: 20, width: 1 } };
};

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });

/** As on TradingView: the change in price and percent, the bars and the time, and the volume in between */
export function measureLines([from, to]: Point[], v: Pick<View, 'times' | 'step' | 'pace' | 'candles' | 'format'>): string[] {
  const change = to.price - from.price;
  const sign = (n: number) => (n > 0 ? '+' : n < 0 ? '−' : '');
  const percent = from.price ? (change / Math.abs(from.price)) * 100 : null;
  const index = (p: Point) => timeToIndex(v.times, p.time, v.step, v.pace);
  const bars = Math.round(index(to) - index(from));
  const [start, end] = [Math.min(from.time, to.time), Math.max(from.time, to.time)];
  const volume = v.candles.reduce((n, c) => (c.time > start - v.step && c.time <= end ? n + (c.volume ?? 0) : n), 0);
  return [
    `${sign(change)}${v.format(Math.abs(change))}${percent === null ? '' : ` (${sign(change)}${Math.abs(percent).toFixed(2)}%)`}`,
    `${sign(bars).replace('+', '')}${Math.abs(bars)} bar${Math.abs(bars) === 1 ? '' : 's'}, ${sign(bars).replace('+', '')}${duration(to.time - from.time)}`,
    ...(volume ? [`Vol ${compact.format(volume)}`] : []),
  ];
}

export function buildMeasure(m: Measure, v: View): Built | null {
  const at = m.points.map((p) => [v.x(p.time), v.y(p.price)]);
  if (at.some(([x, y]) => x === null || y === null)) return null;
  const [a, b] = at as XY[];
  const [x, y] = [mid(a[0], b[0]), mid(a[1], b[1])];
  const above = b[1] < a[1];
  return {
    parts: [
      { kind: 'fill', at: [a, [b[0], a[1]], b, [a[0], b[1]]] },
      { kind: 'line', at: [[x, a[1]], [x, b[1]]], arrow: true }, { kind: 'line', at: [[a[0], y], [b[0], y]], arrow: true },
      { kind: 'note', at: [x, b[1] + (above ? -8 : 8)], lines: measureLines(m.points, v), above, color: m.style.color },
    ],
    handles: [],
  };
}

/** -1 = the shape itself, 0 and up = one of its handles, null = nothing there */
export function hitShape(built: Built, x: number, y: number): number | null {
  const handle = built.handles.findIndex(([hx, hy]) => Math.hypot(x - hx, y - hy) <= 8);
  if (handle >= 0) return handle;
  for (const p of built.parts) {
    if (p.kind !== 'line') continue;
    for (let i = 1; i < p.at.length; i++) {
      if (distanceToSegment(x, y, p.at[i - 1][0], p.at[i - 1][1], p.at[i][0], p.at[i][1]) <= 5) return -1;
    }
  }
  return null;
}

/** Shows an unfinished shape while drawing */
export function previewShape(type: DrawingType, placed: Point[], cursor: Point, style: Style): Shape {
  const points = [...placed, cursor];
  if (type === 'path' || points.length === CLICKS[type]) return { type, points, style };
  return { type: type === 'bars' ? 'dateRange' : 'trend', points, style };
}
