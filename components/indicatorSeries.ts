import {
  createSeriesMarkers, HistogramSeries, LineSeries, LineStyle, PriceScaleMode,
  type AutoscaleInfo, type IChartApi, type ISeriesApi, type ISeriesPrimitive, type SeriesType, type Time, type UTCTimestamp,
} from 'lightweight-charts';
import { measureSeries, VALUATION_VIEWS, type ValuationView } from '@/shared/valuationSeries';
import { elementStyle, smaOpacity, type ChartStyles } from '@/shared/chartStyles';
import { higherOf, type IndicatorKey, type IndicatorSettings, type LowerKey } from '@/shared/indicatorList';
import { BARS_AHEAD, crosses, deviation, ema, macd, rsi, rsiExtremes, shrinking, streakEvents, sma, smaAhead, smaWidth, streaks, untilFlat, type Series } from '@/shared/indicators';
import { divergences, gannSwings, type Divergence, type GannPoint } from '@/shared/columns';
import { betweenAverages, disparity, gaussianChannel, GUPPY_FAST, GUPPY_SLOW, keltner, onHigher, RAISED, realizedVolatility, squeezeMomentum, superGuppy, unusuallyHigh, type GuppyTrend, type Squeeze } from '@/shared/studies';
import { INTERVALS, type Candle, type Interval } from '@/shared/types';
import { dailyAt, weekEnds, yearOverYear, type BelowKey, type ChainPoint } from '@/shared/belowCharts';
import type { BelowData } from './belowData';
import { FEAR_GREED_PARTS, fearGreedName, type FearGreed, type FearGreedPart } from '@/shared/fearGreed';
import type { AverageLayer, CrossDot } from './averageLayer';
import { band, Painter, writeValues, type Shown } from './paint';
import { dash } from './drawingLayer';
import { CHART_COLORS, resolveColor, withOpacity, type Theme } from './theme';
import { tiny } from '@/shared/decimals';

/** An axis's format. With 4 decimals or more the library's own is replaced, so that a tiny price is …234 there too. */
export const axisFormat = (precision: number) => (precision < 4
  ? { type: 'price' as const, precision, minMove: 10 ** -precision }
  : { type: 'custom' as const, precision, minMove: 10 ** -precision, formatter: (n: number) => Number(n.toFixed(precision)) === 0 ? '0' : tiny(n.toFixed(precision).replace('-', '−')) });

const DASH = { solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.Dotted };
/** How many bars the moving averages are drawn into the future, and a cross of MACD is looked for */
/** Fast and slow average whose crosses get a dot, if both are shown: 50/200 are golden and death crosses */
const CROSSES = [{ fast: 20, slow: 50, radius: 3.5 }, { fast: 50, slow: 200, radius: 6.5 }];
/** Room for the buttons of a pane below the chart */
const PANE_BUTTONS = 80;
const NOTHING = '–';
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });

interface Value {
  /** For a format whose widest text isn't at the highest or lowest value */
  widest?: string;
  name: string;
  values: Series;
  format: (n: number) => string;
  /** After the newest bar: as projected, if it is. Without, the last value counts there. */
  ahead?: number[];
}

export interface Host {
  settings: IndicatorSettings;
  /** Those below the chart, from the top */
  lower: LowerKey[];
  valueLabels: boolean;
  /** Whether the values of one are said at the mouse. A function, as that changes without drawing them again. */
  saysValues: (key: IndicatorKey) => boolean;
  theme: Theme;
  styles: ChartStyles;
  /** Economic data: only the averages themselves */
  asLine: boolean;
  /** A small chart: the dots of crosses are smaller */
  small?: boolean;
  /** The series without data that is behind all others */
  rear: ISeriesApi<'Line'>;
  averages: AverageLayer;
  interval: () => Interval;
  priceFormat: () => ReturnType<typeof axisFormat>;
  /** As the legend writes a price */
  formatPrice: (n: number) => string;
  /** Decimals for values of their own size, from their newest ones */
  precisionOf: (values: number[]) => number;
  /** The weeks or months for the averages and bands of those, if they are here */
  higher: () => Candle[];
  /** Hourly bars where those shown are too short to show a trading week */
  hours: (bars: Candle[]) => Candle[];
  /** Of coins, from an exchange: note = what is wrong, from = whose it is. null = not a coin. */
  coinVolume: (bars: Candle[]) => { values: Series; note: string; from: string } | null;
  /** A chart below the prices in place of the indicators there, in a pane of its own (seasonality has a chart of its own) */
  below: Exclude<BelowKey, 'seasonality'> | null;
  belowData: () => BelowData | null;
  valuationView: () => ValuationView;
  /** Fear & Greed for this ticker, once read */
  fearGreed: () => FearGreed | null;
}

export interface Indicators {
  /** Those in the price pane, whose decimals are the prices' */
  inPrices: ISeriesApi<SeriesType>[];
  fill: (bars: Candle[]) => void;
  /** The bar under the mouse (also after the newest), in which pane */
  hover: (bar: { index: number; pane: number; spacing: number } | null) => void;
  /** Writes the values at the mouse again */
  rewrite: () => void;
  /** What the legend says of those on the chart */
  valuesAt: (index: number) => Shown[];
  /** The key of a line over the bars at a bar and y (pixels of the price pane), as ind:sma:50; null = none close */
  lineAt: (index: number, y: number) => string | null;
  /** Draws the selected line thicker and those with an alarm dashed */
  mark: (selected: string | null, alarmed: readonly string[]) => void;
  remove: () => void;
}
/** How close to a line a click selects it */
const NEAR_LINE = 6;

/** Draws the indicators: those on the chart in its pane, the others in one each below it */
export function addIndicators(chart: IChartApi, host: Host): Indicators {
  const { settings, lower, theme, styles, rear, averages, valueLabels, asLine } = host;
  const added: ISeriesApi<SeriesType>[] = [];
  const inPrices: ISeriesApi<SeriesType>[] = [];
  const fillers: ((bars: Candle[], closes: number[]) => void)[] = [];
  const behind: ISeriesPrimitive<Time>[] = [];
  const styleOf = (key: string) => elementStyle(styles, key);
  const css = (key: string, share = 1) => { const s = styleOf(key); return withOpacity(s.color, s.opacity * share, theme); };
  const plain = (key: string) => resolveColor(styleOf(key).color, theme);
  let bars: Candle[] = [];
  let pointed: { index: number; pane: number; spacing: number } | null = null;
  // Lines over the bars that can be selected, for an alarm on them (the user's wish, 2026-12-19)
  const named = new Map<string, { series: ISeriesApi<SeriesType>; values: Series; width: number; dash: LineStyle }>();
  let marks: { selected: string | null; alarmed: readonly string[] } = { selected: null, alarmed: [] };
  const nameLine = (key: string, series: ISeriesApi<SeriesType>, styleKey: string, width?: number) => {
    const s = styleOf(styleKey);
    named.set(`ind:${key}`, { series, values: [], width: width ?? s.width, dash: DASH[s.line] });
  };
  const valuesOf = (key: string, values: Series) => { const n = named.get(`ind:${key}`); if (n) n.values = values; };
  const applyMarks = () => {
    for (const [key, n] of named) {
      n.series.applyOptions({ lineWidth: Math.min(4, n.width + (marks.selected === key ? 2 : 0)) as 1 | 2 | 3 | 4, lineStyle: marks.alarmed.includes(key) ? LineStyle.Dashed : n.dash });
    }
  };

  const put = (series: ISeriesApi<SeriesType>, values: Series, color?: (index: number, value: number) => string | undefined) => series.setData(values.map((value, i) => {
    const time = bars[i].time as UTCTimestamp;
    if (value === null) return { time };
    const own = color?.(i, value);
    return own ? { time, value, color: own } : { time, value };
  }));
  /** Without a name on the axis: only the value, if that is wanted */
  const line = (pane: number, key: string, look: { color?: string; width?: number; label?: boolean } = {}) => {
    const s = styleOf(key);
    const series = chart.addSeries(LineSeries, {
      color: look.color ?? css(key), lineWidth: (look.width ?? s.width) as 1 | 2 | 3 | 4, lineStyle: DASH[s.line],
      priceLineVisible: false, crosshairMarkerVisible: false, lastValueVisible: valueLabels && look.label !== false,
      // Indicators on the chart don't count for its scale
      ...(pane ? {} : { autoscaleInfoProvider: () => null, priceFormat: host.priceFormat() }),
    }, pane);
    added.push(series);
    if (!pane) inPrices.push(series);
    return series;
  };
  const histogram = (pane: number, label: boolean) => {
    const series = chart.addSeries(HistogramSeries, { priceLineVisible: false, lastValueVisible: valueLabels && label }, pane);
    added.push(series);
    return series;
  };
  const back = (painter: Painter) => {
    rear.attachPrimitive(painter);
    behind.push(painter);
    return painter;
  };

  // What is said of each at the mouse
  const chartValues: { key: IndicatorKey; values: () => Value[] }[] = [];
  const shownAt = (v: Value, index: number): string => {
    const last = v.values.length - 1;
    const value = index < 0 ? null : index <= last ? v.values[index] : v.ahead ? v.ahead[index - last - 1] : v.values[last];
    return value === null || value === undefined ? NOTHING : v.format(value);
  };
  const rooms = new WeakMap<Value, string>();
  const roomOf = (v: Value): string => {
    if (v.widest) return v.widest;
    const known = rooms.get(v);
    if (known !== undefined) return known;
    let [low, high] = [Infinity, -Infinity];
    for (const list of [v.values, v.ahead ?? []]) for (const n of list) if (n !== null) [low, high] = [Math.min(low, n), Math.max(high, n)];
    const tried = low > high ? [] : [low, high];
    // Below 10 a price has more decimals
    for (const edge of [-9.99999, 9.99999]) if (edge > low && edge < high) tried.push(edge);
    const room = tried.reduce((widest, n) => { const text = v.format(n); return text.length > widest.length ? text : widest; }, NOTHING);
    rooms.set(v, room);
    return room;
  };
  const show = (values: Value[], index: number): Shown[] => values.map((v) => ({ name: v.name, text: shownAt(v, index), room: roomOf(v) }));
  const corners: Painter[] = [];
  /** note = said also without the mouse, extra = with it, the same for every bar */
  const corner = (id: LowerKey | BelowKey, series: ISeriesApi<SeriesType>, values: () => Value[], more: { note?: () => string; extra?: () => string } = {}) => {
    const painter = new Painter('top', (surface) => {
      // A note is said anyway: without it an empty pane wouldn't explain itself
      const said = pointed && host.saysValues(id as IndicatorKey) ? pointed : null;
      const list = said ? show(values(), said.index) : [];
      for (const text of [said ? more.extra?.() : '', more.note?.()]) if (text) list.push({ name: text, text: '', room: '' });
      if (list.length) writeValues(surface, list, { name: CHART_COLORS[theme].text, text: CHART_COLORS[theme].auto, halo: CHART_COLORS[theme].background }, PANE_BUTTONS, series.getPane().paneIndex() === chart.panes().length - 1);
    });
    series.attachPrimitive(painter);
    corners.push(painter);
  };

  const higher = higherOf(host.interval());
  if (settings.bb) {
    // Two standard deviations at full opacity, one at 20%. The middle line is the 20-period SMA.
    const bands = [2, -2, 1, -1].map((n) => ({ n, series: line(0, `bb.${Math.abs(n)}`, { label: Math.abs(n) === 2 }) }));
    for (const { n, series } of bands) nameLine(`bb:${n}`, series, `bb.${Math.abs(n)}`);
    let values: Value[] = [];
    fillers.push((_, closes) => {
      const [average, spread] = [sma(closes, 20), deviation(closes, 20)];
      values = bands.map(({ n, series }) => {
        const list: Series = average.map((m, i) => (m === null ? null : m + n * spread[i]!));
        put(series, list);
        valuesOf(`bb:${n}`, list);
        return { name: `BB ${n > 0 ? '+' : '−'}${Math.abs(n)}`, values: list, format: host.formatPrice };
      });
    });
    chartValues.push({ key: 'bb', values: () => values });
  }
  if (settings.bbHigh && higher) {
    const bands = [2, -2, 1, -1].map((n) => ({ n, series: line(0, `bbHigh.${Math.abs(n)}`, { label: Math.abs(n) === 2 }) }));
    for (const { n, series } of bands) nameLine(`bbHigh:${n}`, series, `bbHigh.${Math.abs(n)}`);
    let values: Value[] = [];
    fillers.push((list) => {
      const { average, spread } = onHigher(list, host.higher(), higher.period, 20);
      values = bands.map(({ n, series }) => {
        const band: Series = average.map((m, i) => (m === null ? null : m + n * spread[i]!));
        put(series, band);
        valuesOf(`bbHigh:${n}`, band);
        return { name: `BB ${higher.label} ${n > 0 ? '+' : '−'}${Math.abs(n)}`, values: band, format: host.formatPrice };
      });
    });
    chartValues.push({ key: 'bbHigh', values: () => values });
  }
  if (settings.smaHigh && higher) {
    const lines = settings.smaPeriods.map((period) => ({ period, series: line(0, 'smaHigh', { width: styleOf(`sma.${smaWidth(period)}`).width }) }));
    for (const { period, series } of lines) nameLine(`smaHigh:${period}`, series, 'smaHigh', styleOf(`sma.${smaWidth(period)}`).width);
    let values: Value[] = [];
    fillers.push((list) => {
      const longer = host.higher();
      values = lines.map(({ period, series }) => {
        const { average } = onHigher(list, longer, higher.period, period);
        put(series, average);
        valuesOf(`smaHigh:${period}`, average);
        return { name: `SMA ${period} ${higher.label}`, values: average, format: host.formatPrice };
      });
    });
    chartValues.push({ key: 'smaHigh', values: () => values });
  }
  let sma20: ISeriesApi<SeriesType> | undefined;
  if (settings.sma) {
    const thinnest = Math.min(...settings.smaPeriods.map(smaWidth));
    const lines = settings.smaPeriods.map((period) => {
      const key = `sma.${smaWidth(period)}`;
      const color = withOpacity(styleOf(key).color, smaOpacity(styles, smaWidth(period), thinnest), theme);
      return { period, color, width: styleOf(key).width, series: line(0, key, { color }) };
    });
    sma20 = lines.find((l) => l.period === 20)?.series;
    for (const l of lines) nameLine(`sma:${l.period}`, l.series, `sma.${smaWidth(l.period)}`, l.width);
    let values: Value[] = [];
    fillers.push((_, closes) => {
      const found = lines.map((l) => {
        const average = sma(closes, l.period);
        put(l.series, average);
        valuesOf(`sma:${l.period}`, average);
        const ahead = asLine ? [] : smaAhead(closes, l.period, BARS_AHEAD);
        // At the mouse the flat part still has its value
        return { ...l, average, ahead, moving: ahead.length ? untilFlat(ahead, average[average.length - 1]!) : [] };
      });
      values = found.map(({ period, average, ahead }) => ({ name: `SMA ${period}`, values: average, format: host.formatPrice, ...(asLine ? {} : { ahead }) }));
      // Economic data and breadth: only the averages themselves
      if (asLine) { averages.set([], []); return; }
      const dots = CROSSES.flatMap(({ fast, slow, radius }): CrossDot[] => {
        const [f, s] = [fast, slow].map((period) => found.find((x) => x.period === period));
        if (!f || !s) return [];
        // The projected part crosses like the averages themselves
        const whole = (x: typeof f): Series => [...x.average, ...x.moving, ...Array<null>(BARS_AHEAD - x.moving.length).fill(null)];
        const [quick, calm] = [whole(f), whole(s)];
        // Expected ones at half opacity (the user's wish, 2026-12-19)
        return crosses(quick, calm).map(({ index, up }) => ({ index, color: css(up ? 'cross.up' : 'cross.down'), radius: host.small ? radius * 0.55 : radius, fast: [quick[index - 1]!, quick[index]!], slow: [calm[index - 1]!, calm[index]!], projected: index >= closes.length }));
      });
      averages.set(found.map(({ moving, color, width }) => ({ start: closes.length, values: moving, color, width })), dots);
    });
    chartValues.push({ key: 'sma', values: () => values });
  }
  if (settings.ema) {
    const series = line(0, 'ema21');
    nameLine('ema:21', series, 'ema21');
    const plain20 = sma20;
    let between: ReturnType<typeof betweenAverages> = [];
    const fill = plain20 ? back(new Painter('normal', ({ ctx, from, to, x }) => {
      const first = between[0]?.index;
      if (first === undefined) return;
      const part = between.slice(Math.max(0, from - first), Math.max(0, to - first + 1));
      if (part.length < 2) return;
      ctx.beginPath();
      // Not the surface's y: it is of the rearmost series, which has no data and so no prices
      const add = (of: ISeriesApi<SeriesType>, value: number, index: number) => { const [px, py] = [x(index), of.priceToCoordinate(value)]; if (px !== null && py !== null) ctx.lineTo(px, py); };
      for (const p of part) add(series, p.ema, p.index);
      for (let i = part.length - 1; i >= 0; i--) add(plain20, part[i].sma, part[i].index);
      ctx.closePath();
      ctx.fillStyle = css('ema21.fill');
      ctx.fill();
    })) : null;
    let values: Value[] = [];
    fillers.push((_, closes) => {
      const list = ema(closes, 21);
      put(series, list);
      valuesOf('ema:21', list);
      values = [{ name: 'EMA 21', values: list, format: host.formatPrice }];
      if (fill) { between = betweenAverages(closes); fill.refresh(); }
    });
    chartValues.push({ key: 'ema', values: () => values });
  }
  if (settings.gaussian) {
    const edges = [line(0, 'gaussian'), line(0, 'gaussian')];
    nameLine('gaussian:upper', edges[0], 'gaussian');
    nameLine('gaussian:lower', edges[1], 'gaussian');
    let values: Value[] = [];
    fillers.push((list) => {
      const { upper, lower: below } = gaussianChannel(list, settings.gaussianSettings);
      put(edges[0], upper);
      put(edges[1], below);
      valuesOf('gaussian:upper', upper);
      valuesOf('gaussian:lower', below);
      values = [{ name: 'GC upper', values: upper, format: host.formatPrice }, { name: 'GC lower', values: below, format: host.formatPrice }];
    });
    chartValues.push({ key: 'gaussian', values: () => values });
  }
  if (settings.keltner) {
    const edges = (['upper', 'middle', 'lower'] as const).map((edge) => ({ edge, series: line(0, edge === 'middle' ? 'keltner.middle' : 'keltner', { label: edge !== 'middle' }) }));
    for (const { edge, series } of edges) nameLine(`keltner:${edge}`, series, edge === 'middle' ? 'keltner.middle' : 'keltner');
    let values: Value[] = [];
    fillers.push((list) => {
      const channel = keltner(list);
      values = edges.map(({ edge, series }) => {
        put(series, channel[edge]);
        valuesOf(`keltner:${edge}`, channel[edge]);
        return { name: `KC ${edge}`, values: channel[edge], format: host.formatPrice };
      });
    });
    chartValues.push({ key: 'keltner', values: () => values });
  }
  if (settings.guppy) {
    const TREND = { up: 'Up', down: 'Down', none: 'None' } as const;
    // The outer two of each group stand out; no labels on the axis, as there would be 27
    const group = (speed: 'fast' | 'slow', periods: readonly number[]) => periods.map((period, i) => {
      const outer = i === 0 || i === periods.length - 1;
      const key = `guppy.${speed}None`;
      return { period, outer, series: line(0, key, { label: false, width: styleOf(key).width + (outer ? 1 : 0) }) };
    });
    const [fast, slow] = [group('fast', GUPPY_FAST), group('slow', GUPPY_SLOW)];
    let values: Value[] = [];
    fillers.push((_, closes) => {
      const found = superGuppy(closes);
      values = [];
      for (const [speed, lines, series, trend] of [['fast', fast, found.fast, found.fastTrend], ['slow', slow, found.slow, found.slowTrend]] as const) {
        const colors = Object.fromEntries((Object.keys(TREND) as GuppyTrend[]).map((t) => [t, [css(`guppy.${speed}${TREND[t]}`), css(`guppy.${speed}${TREND[t]}`, 0.55)]]));
        lines.forEach((l, k) => {
          put(l.series, series[k], (i) => colors[trend[i]][l.outer ? 0 : 1]);
          if (l.outer) values.push({ name: `EMA ${l.period}`, values: series[k], format: host.formatPrice });
        });
      }
    });
    chartValues.push({ key: 'guppy', values: () => values });
  }
  if (settings.gann) {
    // Straight from turn to turn, on linear and log scales alike: drawn on the scale of a series that holds only the turns
    const holder = line(0, 'gann', { color: 'transparent', label: false });
    let points: GannPoint[] = [];
    let closes: number[] = [];
    const legs = new Painter('normal', ({ ctx, x, y, from, to }) => {
      const s = styleOf('gann');
      ctx.strokeStyle = css('gann');
      ctx.lineWidth = s.width;
      ctx.setLineDash(dash(s.line, s.width));
      ctx.beginPath();
      let started = false;
      for (let n = 0; n < points.length; n++) {
        const p = points[n];
        // The legs that reach into view
        if (p.index < from && (points[n + 1]?.index ?? -1) < from) continue;
        if (p.index > to && (points[n - 1]?.index ?? Infinity) > to) break;
        const [px, py] = [x(p.index), y(closes[p.index])];
        if (px === null || py === null) { started = false; continue; }
        if (started) ctx.lineTo(px, py); else ctx.moveTo(px, py);
        started = true;
      }
      ctx.stroke();
    });
    holder.attachPrimitive(legs);
    fillers.push((_, list) => {
      closes = list;
      points = gannSwings(list);
      const at = new Set(points.map((p) => p.index));
      put(holder, list.map((c, i) => (at.has(i) ? c : null)));
      legs.refresh();
    });
  }

  const addLower: Record<LowerKey, (pane: number) => void> = {
    rsi(pane) {
      const series = line(pane, 'rsi');
      let now: number | null = null;
      let found: ReturnType<typeof rsiExtremes> = { over: false, stretches: [] };
      let values: Series = [];
      series.applyOptions({
        crosshairMarkerVisible: true,
        // Always keep 30, 70 and the level of now in view
        autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
          const info = original();
          if (!info?.priceRange) return info;
          const { minValue, maxValue } = info.priceRange;
          return { ...info, priceRange: { minValue: Math.min(minValue, 30, now ?? 30), maxValue: Math.max(maxValue, 70, now ?? 70) } };
        },
      });
      const levels = styleOf('rsi.levels');
      for (const price of [30, 70]) series.createPriceLine({ price, color: css('rsi.levels'), axisLabelColor: plain('rsi.levels'), lineWidth: levels.width as 1, lineStyle: DASH[levels.line], axisLabelVisible: true, title: '' });
      const level = styleOf('rsi.now');
      const current = series.createPriceLine({ price: 50, color: 'transparent', lineWidth: level.width as 1, lineStyle: DASH[level.line], axisLabelVisible: false, title: '' });
      const areas = new Painter('normal', ({ ctx, from, to, x, y }) => {
        if (now === null) return;
        ctx.fillStyle = css(found.over ? 'rsi.overFill' : 'rsi.underFill');
        for (const s of found.stretches) {
          if (s.to < from - 1 || s.from > to + 1) continue;
          // From where it crossed the level to where it crossed back
          const crossing = (outer: number, inner: number) => {
            const [a, b] = [values[outer], values[inner]];
            if (a === null || a === undefined || b === null || a === b) return inner;
            return outer + (inner - outer) * Math.min(1, Math.max(0, (now! - a) / (b - a)));
          };
          const points: [number, number][] = [[crossing(s.from - 1, s.from), now]];
          for (let i = s.from; i <= s.to; i++) points.push([i, values[i]!]);
          points.push([crossing(s.to + 1, s.to), now]);
          ctx.beginPath();
          for (const [bar, value] of points) { const [px, py] = [x(bar), y(value)]; if (px !== null && py !== null) ctx.lineTo(px, py); }
          ctx.closePath();
          ctx.fill();
        }
      });
      series.attachPrimitive(areas);
      // The stretch under the mouse, on the chart
      const highlight = back(new Painter('bottom', (surface) => {
        if (!pointed || pointed.pane !== pane) return;
        const { index, spacing } = pointed;
        // A few pixels beside a narrow one count too
        const reach = Math.floor(4 / spacing);
        const away = (s: { from: number; to: number }) => Math.max(s.from - index, index - s.to, 0);
        const nearest = found.stretches.reduce<{ from: number; to: number } | null>((best, s) => (away(s) <= reach && (!best || away(s) < away(best)) ? s : best), null);
        if (nearest) band(surface, nearest.from, nearest.to, css(found.over ? 'rsi.overRange' : 'rsi.underRange'));
      }));
      corners.push(highlight);
      const dots = createSeriesMarkers(series);
      // Lines between the RSI's values at the swings of the closes where the price goes the other way (shared/columns.ts, the W column's swings),
      // behind the RSI line like its fills (the user's wish)
      let diverging: Divergence[] = [];
      const divergenceLines = new Painter('normal', ({ ctx, x, y, from, to }) => {
        for (const d of diverging) {
          const start = d.rsiFrom ?? d.from;
          if (d.to < from || start > to) continue;
          const [a, b] = [values[start], values[d.to]];
          const [x1, y1, x2, y2] = [x(start), a == null ? null : y(a), x(d.to), b == null ? null : y(b)];
          if (x1 === null || y1 === null || x2 === null || y2 === null) continue;
          const s = styleOf(d.kind === 'bull' ? 'rsi.bullDivergence' : 'rsi.bearDivergence');
          ctx.strokeStyle = css(d.kind === 'bull' ? 'rsi.bullDivergence' : 'rsi.bearDivergence');
          ctx.lineWidth = s.width;
          ctx.setLineDash(dash(s.line, s.width));
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
      });
      series.attachPrimitive(divergenceLines);
      let shown: Value[] = [];
      fillers.push((list, closes) => {
        values = rsi(closes, 14);
        // Of the divergences of one run (the same start), only the longest: the shorter lie on it (the user, 2026-12-18)
        const all = divergences(list, values);
        const start = (d: Divergence) => d.rsiFrom ?? d.from;
        diverging = all.filter((d) => !all.some((e) => e.kind === d.kind && start(e) === start(d) && e.to > d.to));
        divergenceLines.refresh();
        now = values.at(-1) ?? null;
        found = rsiExtremes(values);
        const key = found.over ? 'rsi.over' : 'rsi.under';
        const color = css(key);
        const marked = new Set(found.stretches.flatMap(({ from, to }) => Array.from({ length: to - from + 1 }, (_x, i) => from + i)));
        put(series, values, (i) => (marked.has(i) ? color : css('rsi')));
        dots.setMarkers(found.stretches.map(({ peak }) => ({ time: bars[peak].time as UTCTimestamp, position: 'inBar', shape: 'circle', size: 0.6, color })));
        current.applyOptions(now === null ? { color: 'transparent' } : { price: now, color: withOpacity(styleOf(key).color, level.opacity, theme) });
        shown = [{ name: 'RSI', values, format: (n) => n.toFixed(2) }];
        areas.refresh();
        highlight.refresh();
      });
      corner('rsi', series, () => shown);
    },
    macd(pane) {
      const h = histogram(pane, false);
      const m = line(pane, 'macd');
      const g = line(pane, 'macd.signal');
      let expected: { at: number; value: number; up: boolean; inBars: number } | null = null;
      const dot = new Painter('top', ({ ctx, x, y, height }) => {
        if (!expected) return;
        const [px, py] = [x(expected.at), y(expected.value)];
        if (px === null || py === null) return;
        ctx.beginPath();
        ctx.arc(px, Math.min(height - 5, Math.max(5, py)), 4.5, 0, 2 * Math.PI);
        ctx.fillStyle = css(expected.up ? 'macd.crossUp' : 'macd.crossDown');
        ctx.fill();
      });
      m.attachPrimitive(dot);
      // The dot counts for the scale while it's in view
      m.applyOptions({
        autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
          const info = original();
          const view = chart.timeScale().getVisibleLogicalRange();
          if (!info?.priceRange || !expected || !view || view.to < expected.at || view.from > expected.at) return info;
          return { ...info, priceRange: { minValue: Math.min(info.priceRange.minValue, expected.value), maxValue: Math.max(info.priceRange.maxValue, expected.value) } };
        },
      });
      let shown: Value[] = [];
      fillers.push((_, closes) => {
        const r = macd(closes);
        const isBack = shrinking(r.histogram);
        put(h, r.histogram, (i, value) => css(`macd.${value >= 0 ? 'up' : 'down'}${isBack[i] ? 'Back' : ''}`));
        put(m, r.line);
        put(g, r.signal);
        // Much smaller than the prices, so its decimals follow from its own size: the price's would often show 0.00
        const precision = host.precisionOf(r.line.slice(-200).map((v) => v ?? 0));
        for (const series of [h, m, g]) series.applyOptions({ priceFormat: axisFormat(precision) });
        const format = (n: number) => n.toFixed(precision);
        shown = [{ name: 'MACD', values: r.line, format }, { name: 'Signal', values: r.signal, format }, { name: 'Histogram', values: r.histogram, format }];
        // As with the averages: if the price stays where it is
        expected = null;
        if (closes.length) {
          const last = closes.length - 1;
          const next = macd([...closes, ...Array<number>(BARS_AHEAD).fill(closes[last])]);
          const cross = crosses(next.line, next.signal).find((c) => c.index > last);
          if (cross) {
            const i = cross.index;
            const [m0, m1, s0, s1] = [next.line[i - 1]!, next.line[i]!, next.signal[i - 1]!, next.signal[i]!];
            const part = (m0 - s0) / (m0 - s0 - (m1 - s1));
            expected = { at: i - 1 + part, value: m0 + (m1 - m0) * part, up: cross.up, inBars: i - last };
          }
        }
        dot.refresh();
      });
      corner('macd', m, () => shown, { extra: () => (expected ? `Crosses ${expected.up ? 'up' : 'down'} in ${expected.inBars} bar${expected.inBars === 1 ? '' : 's'} at this price` : '') });
    },
    squeeze(pane) {
      const h = histogram(pane, true);
      let states: (Squeeze | null)[] = [];
      // Crosses on the zero line, as in LazyBear's
      const marks = new Painter('top', ({ ctx, x, y, from, to }) => {
        const zero = y(0);
        const [a, b] = [x(from), x(from + 1)];
        if (zero === null || a === null || b === null) return;
        const arm = Math.min(3, Math.max(1, (b - a) * 0.3));
        ctx.lineWidth = 1.5;
        ctx.setLineDash([]);
        for (let i = Math.max(0, from); i <= Math.min(states.length - 1, to); i++) {
          const state = states[i];
          const px = x(i);
          if (!state || px === null) continue;
          ctx.strokeStyle = css(`squeeze.${state}`);
          ctx.beginPath();
          ctx.moveTo(px - arm, zero);
          ctx.lineTo(px + arm, zero);
          ctx.moveTo(px, zero - arm);
          ctx.lineTo(px, zero + arm);
          ctx.stroke();
        }
      });
      h.attachPrimitive(marks);
      let shown: Value[] = [];
      fillers.push((list) => {
        const r = squeezeMomentum(list);
        states = r.squeeze;
        // Dark while it comes back towards zero
        put(h, r.momentum, (i, v) => {
          const before = r.momentum[i - 1] ?? 0;
          return css(v > 0 ? (v > before ? 'squeeze.up' : 'squeeze.upBack') : v < before ? 'squeeze.down' : 'squeeze.downBack');
        });
        const precision = host.precisionOf(r.momentum.slice(-200).map((v) => v ?? 0));
        h.applyOptions({ priceFormat: axisFormat(precision) });
        shown = [{ name: 'Momentum', values: r.momentum, format: (n) => n.toFixed(precision) }];
        marks.refresh();
      });
      const SAID = { on: 'In a squeeze', off: 'Squeeze over', none: 'No squeeze' };
      corner('squeeze', h, () => shown, { extra: () => { const state = pointed && states[Math.min(pointed.index, states.length - 1)]; return state ? SAID[state] : ''; } });
    },
    streak(pane) {
      const h = histogram(pane, true);
      h.applyOptions({
        priceFormat: { type: 'price', precision: 0, minMove: 1 },
        autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
          const info = original();
          return info?.priceRange ? { ...info, priceRange: { ...info.priceRange, minValue: 0 } } : info;
        },
      });
      const dots = createSeriesMarkers(h);
      let shown: Value[] = [];
      fillers.push((_, closes) => {
        const values = streaks(closes);
        // Only rows of 3 or more, or 1–2 the other way right after one, as in the watchlist's streak column: the bars of every
        // such pattern like the newest are bright, with a dot on the bar that completed it
        const { ends: same, bars: brightBars } = streakEvents(values);
        const bright = new Set(brightBars);
        const color = (v: number, share = 1) => css(v > 0 ? 'streak.up' : 'streak.down', share);
        h.setData(values.map((v, i) => {
          const time = bars[i].time as UTCTimestamp;
          return v === null ? { time } : { time, value: Math.abs(v), color: color(v, bright.has(i) ? 1 : 0.44) };
        }));
        dots.setMarkers(same.map((i) => ({ time: bars[i].time as UTCTimestamp, position: 'aboveBar', shape: 'circle', size: 0.6, color: color(values[i]!) })));
        shown = [{ name: 'Streak', values, format: (n) => (n === 0 ? '0' : `${Math.abs(n)} ${n > 0 ? 'higher' : 'lower'}`) }];
      });
      corner('streak', h, () => shown);
    },
    volume(pane) {
      const h = histogram(pane, true);
      h.applyOptions({ priceFormat: { type: 'volume' } });
      let shown: Value[] = [];
      let note = '';
      let from = '';
      fillers.push((list) => {
        const coin = host.coinVolume(list);
        from = coin?.from ?? '';
        // Never both, as their units differ
        const values: Series = coin?.values ?? list.map((c) => c.volume ?? null);
        put(h, values, (i) => css(list[i].close >= (list[i - 1]?.close ?? list[i].open) ? 'volume.up' : 'volume.down'));
        const last = values.findLastIndex((v) => v !== null);
        // The newest bar may have none yet
        note = coin ? coin.note : !list.length || last >= list.length - 10 ? '' : last < 0 ? 'eToro has no volume for this ticker' : 'eToro has no volume for this ticker: only the older bars from Yahoo have it';
        // A coin's is in dollars
        shown = [{ name: 'Volume', values, format: (n) => `${coin ? '$' : ''}${compact.format(n)}`, widest: coin ? '$000.00M' : '000.00M' }];
      });
      corner('volume', h, () => shown, { note: () => note, extra: () => from });
    },
    disparity(pane) {
      const periods = settings.smaPeriods.filter((p) => settings.disparityPeriods.includes(p));
      const color = css('disparity');
      const lines = periods.map((period) => ({ period, series: line(pane, 'disparity', { color, width: styleOf(`sma.${smaWidth(period)}`).width }) }));
      // Without averages the pane still says so
      const lead = lines[0]?.series ?? line(pane, 'disparity');
      for (const series of new Set([lead, ...lines.map((l) => l.series)])) {
        series.applyOptions({
          priceFormat: { type: 'price', precision: 3, minMove: 0.001 },
          autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
            const info = original();
            return info?.priceRange ? { ...info, priceRange: { minValue: Math.min(info.priceRange.minValue, 1), maxValue: Math.max(info.priceRange.maxValue, 1) } } : info;
          },
        });
      }
      const base = styleOf('disparity.base');
      lead.createPriceLine({ price: 1, color: css('disparity.base'), lineWidth: base.width as 1, lineStyle: DASH[base.line], axisLabelVisible: false, title: '' });
      let shown: Value[] = [];
      fillers.push((_, closes) => {
        shown = lines.map(({ period, series }) => {
          const values = disparity(closes, period);
          put(series, values);
          return { name: `Disparity ${period}`, values, format: (n: number) => n.toFixed(3) };
        });
        if (!lines.length) put(lead, closes.map(() => null));
      });
      corner('disparity', lead, () => shown, { note: () => (lines.length ? '' : 'Choose SMAs for the disparity index in More › Indicators') });
    },
    feargreed(pane) {
      const series = line(pane, 'feargreed');
      series.applyOptions({
        priceFormat: { type: 'price', precision: 0, minMove: 1 },
        autoscaleInfoProvider: () => ({ priceRange: { minValue: 0, maxValue: 100 } }),
      });
      const levels = styleOf('feargreed.levels');
      for (const at of [25, 75]) series.createPriceLine({ price: at, color: css('feargreed.levels'), lineWidth: levels.width as 1, lineStyle: DASH[levels.line], axisLabelVisible: false, title: '' });
      const NAMES: Record<FearGreedPart, string> = { momentum: 'momentum', strength: 'highs and lows', breadth: 'breadth', junk: 'junk bonds', volatility: 'VIX', safeHaven: 'safe haven', putCall: 'put/call' };
      let shown: Value[] = [];
      let note = '';
      let extra: (index: number) => string = () => '';
      fillers.push((list) => {
        const d = host.fearGreed();
        const seconds = INTERVALS[host.interval()].seconds;
        let values: Series = list.map(() => null);
        note = d ? '' : 'Reading…';
        extra = () => '';
        if (d?.kind === 'crypto') {
          values = dailyAt(list, d.points, seconds);
          extra = () => 'Crypto Fear & Greed Index of alternative.me';
        } else if (d?.kind === 'stocks') {
          values = dailyAt(list, d.points.map((p) => [p.time, p.score]), seconds);
          const keys = Object.keys(FEAR_GREED_PARTS) as FearGreedPart[];
          const parts = keys.map((k) => [k, dailyAt(list, d.points.map((p) => [p.time, p.parts[k] ?? NaN]), seconds)] as const);
          extra = (index) => {
            const i = Math.min(index, list.length - 1);
            const have = parts.filter(([, s]) => Number.isFinite(s[i] ?? NaN));
            return `Estimate of CNN's index${have.length ? `: ${have.map(([k, s]) => `${NAMES[k]} ${Math.round(s[i]!)}`).join(', ')}` : ''}`;
          };
        } else if (d?.kind === 'none') {
          note = d.reason;
        }
        if (d && d.kind !== 'none' && values.every((v) => v === null)) note = d.kind === 'crypto' ? 'The crypto index is daily, since February 2018' : 'The estimate is daily, since 2018';
        shown = [{ name: 'Fear & Greed', values, format: (n) => `${Math.round(n)} ${fearGreedName(n)}` }];
        put(series, values);
      });
      corner('feargreed', series, () => shown, { note: () => note, extra: () => (pointed ? extra(pointed.index) : '') });
    },
    volatility(pane) {
      const series = line(pane, 'volatility');
      series.applyOptions({ priceFormat: { type: 'price', precision: 2, minMove: 0.01 } });
      let high: ReturnType<typeof unusuallyHigh> = { limit: null, stretches: [] };
      let raised = high;
      const shade = new Painter('bottom', (surface) => {
        for (const [found, key] of [[raised, 'volatility.raised'], [high, 'volatility.high']] as const) {
          for (const s of found.stretches) if (s.to >= surface.from && s.from <= surface.to) band(surface, s.from, s.to, css(key));
        }
      });
      series.attachPrimitive(shade);
      let shown: Value[] = [];
      fillers.push((list) => {
        const { seconds } = INTERVALS[host.interval()];
        const hours = host.hours(list);
        const values = realizedVolatility(list, seconds, hours.length ? { bars: hours, seconds: 3600 } : undefined);
        put(series, values);
        high = unusuallyHigh(values);
        raised = unusuallyHigh(values, RAISED, 2);
        shown = [{ name: 'Realized volatility', values, format: (n) => n.toFixed(2) }];
        shade.refresh();
      });
      corner('volatility', series, () => shown, { extra: () => (high.limit === null ? '' : `Yellow above ${raised.limit!.toFixed(2)}, green above ${high.limit.toFixed(2)}`) });
    },
  };
  lower.forEach((key, i) => addLower[key](i + 1));
  if (host.below) {
    const kind = host.below;
    const series = line(lower.length + 1, kind === 'yoy' ? 'yoy' : 'pe');
    /** Valuation is P/E or CBBI, which have their own looks */
    const look = (key: string) => { const s = styleOf(key); series.applyOptions({ color: css(key), lineWidth: s.width as 1, lineStyle: DASH[s.line] }); };
    const percent = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(1)}%`;
    series.applyOptions({ priceFormat: kind === 'yoy' ? { type: 'custom', formatter: percent, minMove: 0.1 } : { type: 'price', precision: 1, minMove: 0.1 } });
    if (kind === 'yoy') {
      const zero = styleOf('yoy.zero');
      series.createPriceLine({ price: 0, color: css('yoy.zero'), lineWidth: zero.width as 1, lineStyle: DASH[zero.line], axisLabelVisible: false });
    }
    /** The second line: Bitcoin's on-chain composite beside the CBBI, the forward P/E beside the trailing one */
    const chain = kind === 'valuation' ? line(lower.length + 1, 'onchain') : null;
    chain?.applyOptions({ priceFormat: { type: 'price', precision: 1, minMove: 0.1 } });
    let shown: Value[] = [];
    let note = '';
    let extra: (index: number) => string = () => '';
    fillers.push((list) => {
      const d = host.belowData();
      const none: Series = list.map(() => null);
      let values = none;
      let second = none;
      const v = kind === 'valuation' ? d?.valuation : undefined;
      extra = () => '';
      note = d?.note || (d ? '' : 'Reading…');
      if (kind === 'yoy') {
        if (d) values = yearOverYear(list, d.days, weekEnds(d.weeks));
        shown = [{ name: 'Year over year', values, format: percent }];
        if (d && !d.note && values.every((v) => v === null)) note = 'No prices of a year before these bars';
      } else {
        if (v?.kind === 'figures') {
          const view = host.valuationView();
          const info = VALUATION_VIEWS.find((x) => x.key === view)!;
          const format = (n: number) => n.toFixed(view === 'peg' ? 2 : 1);
          series.applyOptions({ priceFormat: { type: 'price', precision: view === 'peg' ? 2 : 1, minMove: view === 'peg' ? 0.01 : 0.1 } });
          look(view === 'pe' ? 'pe' : 'growth');
          values = measureSeries(view, list, v.holdings);
          shown = [{ name: view === 'pe' ? 'Trailing P/E' : info.name, values, format }];
          if (view === 'pe') {
            second = measureSeries('fpe', list, v.holdings);
            const at = styleOf('fpe');
            chain!.applyOptions({ color: css('fpe'), lineWidth: at.width as 1, lineStyle: DASH[at.line] });
            shown.push({ name: 'Forward P/E', values: second, format });
          }
          const of = v.fund ? `From the ${v.fund.count} largest holdings of ${v.fund.of}, ${Math.round(v.fund.weight * 100)} % of it${v.fund.builtIn ? ' (a built-in list from mid-2026, as today’s can’t be read)' : ''}` : '';
          if (values.every((x) => x === null)) note = `No ${info.name} here: the reports lack what it takes, or it doesn't apply (a loss, no growth)`;
          extra = () => of;
        } else if (v?.kind === 'cbbi') {
          look('cbbi');
          values = dailyAt(list, v.points, INTERVALS[host.interval()].seconds);
          shown = [{ name: 'CBBI', values, format: (n) => n.toFixed(1) }];
          if (values.every((x) => x === null)) note = 'The CBBI is daily, since 2011';
        } else {
          shown = [{ name: 'Valuation', values, format: (n) => n.toFixed(1) }];
          if (v?.kind === 'none') note = v.reason;
        }
      }
      let scores = second;
      if (v?.kind === 'cbbi' && v.chain?.length) {
        const seconds = INTERVALS[host.interval()].seconds;
        const at = (pick: (p: ChainPoint) => number) => dailyAt(list, v.chain!.map((p) => [p.time, pick(p)] as [number, number]), seconds);
        scores = at((p) => p.score);
        const parts = { nupl: at((p) => p.nupl), mvrvZ: at((p) => p.mvrvZ), realized: at((p) => p.realized), puell: at((p) => p.puell), ribbon: at((p) => p.ribbon) };
        shown = [...shown, { name: 'On-chain', values: scores, format: (n) => n.toFixed(1) }];
        extra = (index) => {
          const i = Math.min(index, list.length - 1);
          const f = (s: Series, k: number) => (s[i] === null || s[i] === undefined ? '–' : (s[i] as number).toFixed(k));
          return parts.nupl[i] === null || parts.nupl[i] === undefined ? ''
            : `On-chain: NUPL ${f(parts.nupl, 2)}, MVRV-Z ${f(parts.mvrvZ, 2)}, realized price ${f(parts.realized, 0)}, Puell ${f(parts.puell, 2)}, hash ribbon ${f(parts.ribbon, 3)}`;
        };
      } else if (v?.kind === 'cbbi' && v.chainNote) {
        note = v.chainNote;
      }
      if (chain) put(chain, scores);
      put(series, values);
    });
    corner(kind, series, () => shown, { note: () => note, extra: () => (pointed ? extra(pointed.index) : '') });
  }

  chart.panes().forEach((pane, i) => {
    // A chart below in place of the indicators is as high as half the prices
    pane.setStretchFactor(i === 0 ? 4 : host.below ? 2 : 1);
    // New panes inherit the price pane's scale, but L and A are only for prices
    if (i > 0) chart.priceScale('right', i).applyOptions({ mode: PriceScaleMode.Normal, autoScale: true });
  });

  let hovered = '';
  return {
    inPrices,
    fill(next) {
      bars = next;
      const closes = next.map((c) => c.close);
      fillers.forEach((f) => f(next, closes));
      corners.forEach((p) => p.refresh());
    },
    hover(bar) {
      const key = bar ? `${bar.index}|${bar.pane}` : '';
      if (key === hovered) return;
      hovered = key;
      pointed = bar;
      corners.forEach((p) => p.refresh());
    },
    rewrite: () => corners.forEach((p) => p.refresh()),
    valuesAt: (index) => chartValues.flatMap(({ key, values }) => (host.saysValues(key) ? show(values(), index) : [])),
    lineAt(index, y) {
      let best: { key: string; off: number } | null = null;
      for (const [key, n] of named) {
        const value = n.values[Math.round(index)];
        const at = value === null || value === undefined ? null : n.series.priceToCoordinate(value);
        if (at === null) continue;
        const off = Math.abs(at - y);
        if (off <= NEAR_LINE + n.width / 2 && (!best || off < best.off)) best = { key, off };
      }
      return best?.key ?? null;
    },
    mark(selected, alarmed) {
      marks = { selected, alarmed };
      applyMarks();
    },
    remove() {
      averages.set([], []);
      for (const p of behind) rear.detachPrimitive(p);
      for (const s of added) chart.removeSeries(s);
    },
  };
}
