import { defaultStyle, fibLevels, HAS_TEXT, MAX_PATTERN_BARS, withFibLevels } from './drawings';
import { INTERVALS, LONGEST, type DrawingType, type Interval, type Point, type Shape, type Style } from './types';

/** What public/tradingview-copy-drawings.user.js puts on the clipboard */
export const DRAWINGS_FORMAT = 'etoro-trading-drawings-1';
export const NOTES_FORMAT = 'etoro-trading-notes-1';

/** offset = bars after `time`, for points that lay in the future when drawn; shown = the time TradingView gives such a point */
export interface TvPoint { time: number; offset?: number; interval?: string | null; price: number; shown?: number }
export interface TvDrawing {
  key: string; name: string; points: TvPoint[]; props: Record<string, any>;
  visibility?: Record<string, boolean | number | null>;
  /** Copied bars at their real prices: open, high, low, close */
  bars?: number[][];
}
export interface TvDrawings { symbol: string; type?: string | null; drawings: TvDrawing[]; skipped: { name: string; reason: string }[] }
export interface Converted extends Shape { key: string; upTo: Interval }

const TYPES: Record<string, DrawingType> = {
  trend_line: 'trend', arrow: 'trend', info_line: 'trend', trend_angle: 'trend', ray: 'ray', extended: 'ray',
  horizontal_line: 'hline', horizontal_ray: 'hray', vertical_line: 'vline',
  parallel_channel: 'channel', regression_trend: 'regression', path: 'path', polyline: 'path', curve: 'curve',
  rectangle: 'rect', triangle: 'triangle', fib_retracement: 'fib',
  price_range: 'priceRange', date_range: 'dateRange', bars_pattern: 'bars', anchored_vwap: 'avwap',
};
const DAY = 86400;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
const tens = (n: number) => Math.round(n * 10) * 10;

/** "#rgb", "#rrggbb", "#rrggbbaa" or "rgba(1, 2, 3, 0.4)" */
export function parseColor(value: unknown): { hex: string; alpha: number } | null {
  if (typeof value !== 'string') return null;
  const s = value.replaceAll(' ', '').toLowerCase();
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s);
  if (short) return { hex: `#${short.slice(1).map((c) => c + c).join('')}`, alpha: 1 };
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/.test(s)) return { hex: s.slice(0, 7), alpha: s.length === 9 ? parseInt(s.slice(7), 16) / 255 : 1 };
  const m = /^rgba?\((\d+),(\d+),(\d+)(?:,([\d.]+))?\)$/.exec(s);
  if (!m) return null;
  const hex = m.slice(1, 4).map((n) => clamp(Number(n), 0, 255).toString(16).padStart(2, '0')).join('');
  return { hex: `#${hex}`, alpha: m[4] === undefined ? 1 : clamp(Number(m[4]), 0, 1) };
}

function pointTime(p: TvPoint, stock: boolean) {
  const [, count, unit] = /^(\d*)([A-Z]?)$/.exec(p.interval ?? '') ?? [];
  const long = unit === 'D' || unit === 'W' || unit === 'M';
  let time = p.time;
  if (p.offset) {
    const seconds = unit === 'D' ? DAY * (stock ? 7 / 5 : 1) : unit === 'W' ? 7 * DAY : unit === 'M' ? 30.44 * DAY : unit === 'S' ? 1 : 60;
    time = p.shown ?? p.time + p.offset * (Number(count) || 1) * seconds;
  }
  // Daily and longer bars start at midnight here, on TradingView when the market opens (for currencies, the evening before)
  return Math.round(long ? Math.floor((time + 4 * 3600) / DAY) * DAY : time);
}

/** TradingView can limit each unit on its own; here a drawing shows from one interval downwards */
function visibleUpTo(v: TvDrawing['visibility']): { upTo: Interval; more: boolean } {
  if (!v) return { upTo: LONGEST, more: false };
  // Version 1.0 of the copy script left out months
  const months = v.months !== undefined;
  const intervals = Object.keys(INTERVALS) as Interval[];
  const shows = intervals.map((i) => {
    const s = INTERVALS[i].seconds;
    const [unit, n] = s < 3600 ? ['minutes', s / 60] : s < DAY ? ['hours', s / 3600] : s < 7 * DAY ? ['days', s / DAY] : s < 28 * DAY || !months ? ['weeks', Math.floor(s / (7 * DAY))] : ['months', Math.round(s / INTERVALS.OneMonth.seconds)];
    return v[unit] !== false && n >= Number(v[`${unit}From`] ?? 1) && n <= Number(v[`${unit}To`] ?? Infinity);
  });
  const last = shows.lastIndexOf(true);
  return last < 0 ? { upTo: 'OneMinute', more: true } : { upTo: intervals[last], more: shows.slice(0, last).includes(false) };
}

const ALIGN_H = ['left', 'center', 'right'] as const;
/** TradingView names the side of the text that touches the line, so "bottom" means above it */
const ALIGN_V: Record<string, Style['textV']> = { bottom: 'top', top: 'bottom', middle: 'middle' };

function convertStyle(type: DrawingType, p: Record<string, any>): Style {
  const style = defaultStyle(type);
  const levels: any[] = Object.keys(p).filter((k) => /^level\d+$/.test(k)).map((k) => p[k]);
  let line: unknown = p.linecolor ?? p.lineColor ?? p.color;
  let [width, dash, fillAlpha] = [p.linewidth ?? p.lineWidth, p.linestyle ?? p.lineStyle, 1];

  if (type === 'channel' && levels.length) {
    const main = levels.find((l) => l?.coeff === 0 && l.visible) ?? levels.find((l) => l?.visible) ?? {};
    [line, width, dash] = [main.color ?? line, main.lineWidth ?? width, main.lineStyle ?? dash];
  }
  if (type === 'fib') {
    // [level, colour, visible, text]. A transparent level has no line, but limits the fill.
    const clear = (l: any) => (parseColor(l[1])?.alpha ?? 1) <= 0.05;
    const used = levels.filter((l) => Array.isArray(l) && l[2] && Number.isFinite(l[0]) && Math.abs(l[0]) <= 20 && !(clear(l) && p.fillBackground === false));
    if (used.length) style.levels = [...new Set(used.map((l) => l[0] as number))].slice(0, 24);
    style.hiddenLevels = style.levels.filter((n) => used.every((l) => l[0] !== n || clear(l)));
    style.oneColor = new Set(used.map((l) => parseColor(l[1])?.hex)).size === 1;
    style.levelLabels = p.showCoeffs !== false;
    style.prices = p.showPrices !== false;
    style.percents = p.coeffsAsPercents === true;
    style.extendLeft = p.extendLinesLeft === true;
    style.trendLine = p.trendline?.visible !== false;
    const trend = parseColor(p.trendline?.color);
    if (trend) style.trendColor = trend.hex;
    const trendDash = p.trendline?.linestyle;
    if (Number.isFinite(trendDash)) style.trendStyle = trendDash === 1 ? 'dotted' : trendDash === 2 || trendDash === 3 ? 'dashed' : 'solid';
    const trendWidth = p.trendline?.linewidth;
    if (Number.isFinite(trendWidth)) style.trendWidth = Math.min(4, Math.max(1, Math.round(trendWidth)));
    // Every slot with its colour and transparency, also those switched off, as in TradingView's settings
    const slots = levels.filter((l) => Array.isArray(l) && Number.isFinite(l[0]) && Math.abs(l[0]) <= 20).slice(0, 24);
    if (slots.length) {
      const fallback = fibLevels(style);
      Object.assign(style, withFibLevels(slots.map((l, i) => {
        const c = parseColor(l[1]);
        return {
          value: l[0], color: c?.hex ?? fallback[i % fallback.length].color, opacity: clear(l) ? 0 : clamp(tens(c?.alpha ?? 1), 10, 100),
          on: !!l[2] && !(clear(l) && p.fillBackground === false),
        };
      })));
    }
    line = (used.find((l) => !clear(l)) ?? used[0])?.[1] ?? p.trendline?.color;
    [width, dash] = [p.levelsStyle?.linewidth ?? width, p.levelsStyle?.linestyle ?? dash];
    style.extendRight = p.extendLines === true;
    style.fillOpacity = p.fillBackground === false ? 0 : clamp(tens((100 - Number(p.transparency ?? 80)) / 100), 0, 100);
    fillAlpha = 0;
  }
  if (type === 'regression') {
    const deviations = Math.abs(Number(p.inputs?.['Upper Deviation'] ?? p.inputs?.in_0));
    if (deviations >= 0.1 && deviations <= 10) style.deviations = deviations;
  }

  const color = parseColor(line);
  if (color) {
    style.color = color.hex;
    style.opacity = clamp(tens(color.alpha), 10, 100);
    style.fill = color.hex;
  }
  if (Number.isFinite(width)) style.width = clamp(Math.round(width), 1, 4);
  style.line = dash === 1 ? 'dotted' : dash === 2 || dash === 3 ? 'dashed' : 'solid';
  if (fillAlpha && style.fillOpacity + (p.fillBackground ? 1 : 0)) {
    const fill = parseColor(p.backgroundColor);
    if (fill) style.fill = fill.hex;
    style.fillOpacity = p.fillBackground === false ? 0 : fill ? tens(fill.alpha) : style.fillOpacity;
  }
  const size = Number(p.fontsize ?? p.fontSize);
  if (size) style.textSize = clamp(Math.round(size), 8, 40);
  const h = ALIGN_H.find((x) => x === p.horzLabelsAlign);
  // Beside a vertical line, the side of the text that touches it is the other one
  if (h) style.textH = type === 'vline' && h !== 'center' ? (h === 'left' ? 'right' : 'left') : h;
  if (p.vertLabelsAlign in ALIGN_V) style.textV = ALIGN_V[p.vertLabelsAlign];
  // Each level has its own transparency
  if (type === 'fib' && style.fibLevels) style.opacity = 100;
  return style;
}

/** Turns copied TradingView drawings into shapes of this app. */
export function convertDrawings(data: TvDrawings) {
  const drawings: Converted[] = [];
  const skipped = [...data.skipped];
  /** Imported, but not exactly the same */
  const changed = { intervals: 0, extended: 0 };
  const stock = !/crypto|bitcoin/i.test(data.type ?? '');

  for (const d of data.drawings) {
    const skip = (reason: string) => skipped.push({ name: d.name, reason });
    const both = d.name === 'date_and_price_range';
    const type = both ? 'priceRange' : Object.hasOwn(TYPES, d.name) ? TYPES[d.name] : undefined;
    if (!type) { skip('this app has no such tool'); continue; }
    if (d.props.visible === false) { skip('hidden on TradingView'); continue; }
    if (!d.points.length) { skip('it came without points'); continue; }

    let points: Point[] = d.points.map((p) => ({ time: pointTime(p, stock), price: p.price }));
    let bars: number[][] | undefined;
    let shape = type;
    if (type === 'trend' || type === 'ray') {
      const right = d.props.extendRight ?? type === 'ray';
      const left = d.props.extendLeft ?? d.name === 'extended';
      shape = left || right ? 'ray' : 'trend';
      if (left && !right) points = [...points].reverse();
      if (left && right) changed.extended++;
    }
    // A channel can be extended to the right here too (2026-12-19), only not to the left
    if (type === 'channel' && d.props.extendLeft) changed.extended++;
    if (type === 'fib' && d.props.reverse) points = [...points].reverse();
    if (type === 'bars') {
      // Turning a pattern around on TradingView reverses the order of its bars, but not open and close
      const rows = (d.bars ?? []).map(([o, h, l, c]) => [d.props.flipped ? c : o, Math.max(h, l), Math.min(h, l), d.props.flipped ? o : c]);
      if (!rows.length || points.length !== 2) { skip('its bars could not be read'); continue; }
      if (rows.length > MAX_PATTERN_BARS) { skip(`it has more than ${MAX_PATTERN_BARS} bars`); continue; }
      const base = rows[0][0];
      bars = rows.map((r) => r.map((n) => n / base));
      // TradingView keeps the bars as drawn, also after it was resized: its points are only the first bar's high and the
      // last one's low (the user's MRK export, 2026-12-19). So the bars give the height, never the points.
      points = [{ ...points[0], price: base }, { ...points[1], price: rows.at(-1)![3] }];
    }

    const { upTo, more } = visibleUpTo(d.visibility);
    if (more) changed.intervals++;
    const text = HAS_TEXT.has(shape) && typeof d.props.text === 'string' ? d.props.text.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
    const style = convertStyle(shape, d.props);
    if (type === 'channel') style.extendRight = d.props.extendRight === true;
    const item: Converted = { key: d.key, type: shape, points, style, upTo, ...(text ? { text } : {}), ...(bars ? { bars } : {}) };
    drawings.push(item);
    if (both) drawings.push({ ...item, key: `${d.key}/dates`, type: 'dateRange', style: { ...item.style, fillOpacity: 0 } });
  }
  return { drawings, skipped, changed };
}
