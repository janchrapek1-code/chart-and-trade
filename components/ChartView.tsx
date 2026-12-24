'use client';

import {
  CandlestickSeries, createChart, createSeriesMarkers, LineSeries, LineStyle, PriceScaleMode,
  type AutoscaleInfo, type ISeriesMarkersPluginApi, type MouseEventParams, type IChartApi, type ISeriesApi, type Time, type UTCTimestamp,
} from 'lightweight-charts';
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { barAt, closesBeside, dateLabel, heikinAshi, isFirstFriday, isWeekend, peaks, withoutDividends, type Dividend } from '@/shared/bars';
import CompareAxes, { compareAxis, type CompareAxis } from './CompareAxes';
import { VALUATION_VIEWS, type ValuationView } from '@/shared/valuationSeries';
import { elementStyle, type ChartStyles } from '@/shared/chartStyles';
import { shownDecimals, tiny } from '@/shared/decimals';
import { futureTimes, needsHours } from '@/shared/future';
import { averagePace, decimalsOf, nudged, placeTip, timeToIndex, type Pace } from '@/shared/geometry';
import type { Earnings, Swing } from '@/shared/columns';
import { barsPlaced, CLICKS, defaultStyle, makePattern, measureOf, MAX_PATH_POINTS, previewShape, type Weights } from '@/shared/drawings';
import { quantity, signed, tone } from './numbers';
import { bold, isActionLine } from '@/shared/hints';
import { HintText } from './Hints';
import { PERCENT_DECIMALS, shownPercent } from '@/shared/watchlist';
import { higherOf, INDICATORS, type IndicatorKey, type IndicatorSettings, type LowerKey } from '@/shared/indicatorList';
import { candleTone } from '@/shared/indicators';
import { findLevels } from '@/shared/levels';
import { spxAligned, spxDivergences } from '@/shared/spxDivergence';
import { withDrawings, type Scaled, stretchRange } from '@/shared/scale';
import { extendedParts } from '@/shared/sessions';
import { shadesOf, type EconomyKind, type EconomyPeriod } from '@/shared/economy';
import { shownTicker } from '@/shared/names';
import { isOutlier, outlierOf, rangeWithout, type Outlier } from '@/shared/outliers';
import { INTERVALS, type Candle, type Interval, type PatternSource, type Point, type Shape, type Side, type Style } from '@/shared/types';
import { api, usePoll } from './api';
import { SessionLayer } from './sessionLayer';
import { AverageLayer } from './averageLayer';
import { EXCHANGES, volumePerBar, VolumeSource, type CoinVolume } from './cryptoVolume';
import { axisFormat, addIndicators, type Indicators } from './indicatorSeries';
import { BELOW_CHARTS, type BelowKey } from '@/shared/belowCharts';
import type { BelowData } from './belowData';
import type { FearGreed } from '@/shared/fearGreed';
import { FutureLabel } from './futureLabel';
import { EarningsLayer } from './earningsLayer';
import { SwingsLayer } from './swingsLayer';
import { SWING_PARAMS_EVENT, trendColumnShown, trendMark, WATCH_COLUMNS_EVENT } from './WatchColumns';
import { dash } from './drawingLayer';
import { DrawingLayer, ghostOf, type Hit, type LayerItem } from './drawingLayer';
import { EyeIcon, isDrawing, type Tool } from './icons';
import { CHART_COLORS, resolveColor, withOpacity, type Theme } from './theme';

/** A closed position, marked where it was closed. lines = the details shown on hover. stopped = by its stop loss, at a loss. */
export interface CloseMark { id: string; stopped: boolean; time: number; price: number; units: number; side: Side; profit: number; lines: string[]; brief: string }
/** The closes of one side in one bar: one marker, with the number if there are several */
interface CloseGroup { key: string; time: number; side: Side; members: CloseMark[]; price: number; profit: number; high: number; low: number }

interface Props {
  symbol: string;
  interval: Interval;
  tool: Tool;
  /** Style for the shape being drawn */
  style: Style;
  items: LayerItem[];
  selected: string | null;
  /** With the pins and switches applied */
  indicators: IndicatorSettings;
  /** Those below the chart, from the top */
  lower: LowerKey[];
  onMoveLower: (key: LowerKey, by: -1 | 1) => void;
  onCloseLower: (key: LowerKey) => void;
  /** Year over year or valuation in a pane below the prices, in place of the indicators there, and what it needs */
  below?: Exclude<BelowKey, 'seasonality'> | null;
  belowData?: BelowData | null;
  /** Which measure the valuation chart of shares and funds shows */
  valuationView: ValuationView;
  onValuationView: (view: ValuationView) => void;
  onCloseBelow?: () => void;
  /** Names of the drawing groups hidden on this ticker, and showing them all again */
  hiddenGroups?: string[];
  onShowGroups?: () => void;
  indicatorLabels: boolean;
  /** Support and resistance found among the bars. Hidden ones still count. */
  showLevels: boolean;
  /** Keys of the support and resistance lines and SPX divergences found, also of those taken off the chart */
  onLevelKeys: (keys: string[]) => void;
  /** Keys of lines taken off the chart on this ticker (Delete; the group's Restore brings them back) */
  hiddenLines?: Set<string>;
  /** Arrows where the ticker diverges from SPX, with support and resistance: only where the watchlist can show a drawdown */
  spxDivergence?: boolean;
  priceLabel: boolean;
  /** A line through the closing prices instead of candles */
  line: boolean;
  /** Heikin-Ashi candles instead of the real ones. Everything else goes by the real prices. */
  heikin: boolean;
  /** How everything that isn't a drawing looks */
  styles: ChartStyles;
  /** Prices without dividends (ADJ) or as they were traded (TRD). canAdjust = it is a share or fund. */
  adjusted: boolean;
  canAdjust: boolean;
  /** A US share: what is outside regular hours is shaded, up to 4h */
  extended: boolean;
  /** Periods shaded on economic charts (recessions, Fed cycles, its balance sheet), in the order they are drawn */
  economy?: EconomyPeriod[];
  onAdjusted: (adjusted: boolean) => void;
  /** Other tickers, drawn as lines by how much they changed since the left edge */
  compare: string[];
  onUncompare: (symbol: string) => void;
  /** Those of them whose lines are hidden */
  hiddenCompare: string[];
  /** The watchlist's Ext: the change since the close in extended hours, null outside them (shown in the legend, the user's wish, 2026-12-19) */
  ext?: number | null;
  onHideCompared: (symbol: string, hide: boolean) => void;
  /** The indicators whose values aren't said at the mouse */
  hiddenValues: IndicatorKey[];
  /** The line under the mouse */
  onHover: (key: string | null) => void;
  log: boolean;
  theme: Theme;
  /** Another number loads all bars again */
  version: number;
  onLog: (log: boolean) => void;
  onDraw: (points: Point[], bars?: number[][], source?: PatternSource) => void;
  /** The path that was selected when the Path tool was picked: it is drawn on from its last point */
  continued?: { points: Point[]; style: Style };
  /** The measure tool has finished */
  onMeasured: () => void;
  onNotice: (text: string) => void;
  /** copy = Ctrl was held at the end of dragging a drawing: it stays and a copy goes there */
  onMove: (key: string, points: Point[], done: boolean, copy?: boolean) => void;
  onSelect: (key: string | null) => void;
  /** Lines of indicators that have an alarm (ind:sma:50): drawn dashed */
  alarmedLines?: string[];
  /** All that the prices have, for orders and alarms: the chart may show fewer */
  onDecimals: (decimals: number) => void;
  /** The most that the chart shows of this ticker's or a compared one's prices */
  maxDecimals: (symbol: string) => number;
  /** A coin: its volume is from an exchange */
  coin: boolean;
  onError: (message: string | null) => void;
  closes: CloseMark[];
  /** Hidden markers still count */
  showCloses: boolean;
  /** How many markers and kept rays there are */
  onCloseCount: (count: number) => void;
  /** profit = the realized P/L on markers of several closes, units = how many units were closed, on the rays */
  closeLabels: { units: boolean };
  /** Close markers whose line stays, until the marker or the line is clicked again */
  keptCloses: string[];
  onKeepClose: (ids: string[], keep: boolean) => void;
  onRemoveClose: (ids: string[]) => void;
  /** Deleted support, resistance and divergences show faintly, to be clicked back */
  restoringLevels?: boolean;
  /** A click on a faintly shown deleted line */
  onRestore: (key: string) => void;
  /** What the automatic scale leaves out for this ticker */
  outliers: Outlier[];
  onOutliers: (some: Outlier[], leaveOut: boolean) => void;
  /** A line of the page's own (not a drawing) was double-clicked */
  onItemDoubleClick?: (key: string) => void;
  /** A moment to bring into view if it isn't; n = which time it was asked for */
  focus?: { time: number; n: number } | null;
}

const DASH = { solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.Dotted };
const DAY_LABEL = '#4c525e';
const lineWidth = (n: number) => n as 1 | 2 | 3 | 4;
const PANNING_ON = { handleScroll: true, handleScale: true };
const PANNING_OFF = { handleScroll: false, handleScale: false };
const CLOSE_PREFIX = 'close:';
/** Hints of the weekly swing markers */
const SWING_PREFIX = 'swing:';
const LEVEL_PREFIX = 'found:';
/** The other lines of a diagonal level's fan: FAN_PREFIX + the level's key + # + number */
const FAN_PREFIX = 'fan:';
const fanParent = (key: string) => key.slice(FAN_PREFIX.length, key.lastIndexOf('#'));
const FOUND_HINT = 'Click it, then Delete takes it off the chart (Restore in its drawing group brings it back)';
/** Weeks or months for the indicators on higher timeframe are asked for again after this */
const HIGHER_EVERY = 10 * 60_000;
/** A coin's volume is asked for again after this */
const VOLUME_EVERY = 30_000;
const volumeSource = new VolumeSource();
/** Close arrows are kept this many typical bar heights away from the bar */
const CLOSE_GAP = 1;
/** Units of a close marker */
const units = (g: { members: { units: number }[] }) => quantity(g.members.reduce((t, m) => t + m.units, 0));

/** Marks of outliers closer than this are one */
const MARK_SIZE = 20;
interface OutlierMark { side: Outlier['side']; x: number; y: number; bars: { time: number; outlier: Outlier }[] }

export default function ChartView(props: Props) {
  const { symbol, interval, version, tool, items, selected, indicators, lower, indicatorLabels, priceLabel, line: asLine, heikin, styles, adjusted, canAdjust, extended, log, theme } = props;
  const latest = useRef(props);
  latest.current = props;
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  const price = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const closeLine = useRef<ISeriesApi<'Line'> | null>(null);
  /** Without data: what is drawn with it is behind everything but the grid */
  const rearmost = useRef<ISeriesApi<'Line'> | null>(null);
  const layer = useRef<DrawingLayer | null>(null);
  /** The rays of closed positions: hit apart from the drawings */
  const closeLayer = useRef<DrawingLayer | null>(null);
  /** Support and resistance: only to look at, behind the drawings */
  const levelLayer = useRef<DrawingLayer | null>(null);
  const averages = useRef<AverageLayer | null>(null);
  const sessions = useRef<SessionLayer | null>(null);
  const economyShades = useRef<SessionLayer | null>(null);
  /** As the service gave them */
  const loaded = useRef<Candle[]>([]);
  /** Those that count: without dividends, if that was chosen */
  const candles = useRef<Candle[]>([]);
  /** Those that can be seen */
  const drawn = useRef<Candle[]>([]);
  const dividends = useRef<{ symbol: string; list: Dividend[] } | null>(null);
  /** Weeks that reach further back than the bars, for the highest price ever */
  const weeks = useRef<{ symbol: string; list: Candle[] } | null>(null);
  const tops = useRef<number[]>([]);
  const others = props.compare.filter((s) => s !== symbol);
  const othersKey = others.join('|');
  /** values = beside each bar, as a part of what it was at the base: the first bar in view */
  const compared = useRef<{ symbol: string; series: ISeriesApi<'Line'>; list: Candle[]; problem?: string; values: (number | null)[]; closes: (number | null)[]; decimals: number }[]>([]);
  /** The axes of compared tickers on a log chart, right of the chart's own */
  const [axes, setAxes] = useState<CompareAxis[]>([]);
  const axesWidth = axes.reduce((sum, a) => sum + a.width, 0);
  /** How far the user has stretched each of them; 1 (or none) = fitted to what is in view */
  const stretches = useRef(new Map<string, number>());
  const axesWidthRef = useRef(0);
  axesWidthRef.current = axesWidth;
  /** The height of the mouse over the prices, for the numbers on those axes */
  const [mouseY, setMouseY] = useState<number | null>(null);
  const base = useRef<{ index: number; price: number }>({ index: -1, price: 1 });
  /** The bar under the mouse; null = the newest one is told about */
  const [pointed, setPointed] = useState<number | null>(null);
  /** Changes when there are other prices */
  const [, setShownVersion] = useState(0);
  const [askingDate, setAskingDate] = useState(false);
  const scaleButtons = useRef<HTMLDivElement>(null);
  /** The date label reaches the buttons */
  const [covering, setCovering] = useState(false);
  /** The times of the bars after the newest, until that changes */
  const ahead = useRef<{ key: string; time: (n: number) => number | null } | null>(null);
  /** Hourly bars, asked for only where those of minutes don't show the trading week */
  const week = useRef<{ symbol: string; list: Candle[] } | null>(null);
  const css = (key: string) => { const s = elementStyle(latest.current.styles, key); return withOpacity(s.color, s.opacity, latest.current.theme); };
  const styleOf = (key: string) => elementStyle(latest.current.styles, key);
  /** The axis takes its decimals from the rearmost line, so the indicators need those of the price */
  const priceFormat = useRef(axisFormat(2));
  /** The percent axis needs steps as fine as the prices, also where fewer decimals are shown */
  const exactMove = useRef(0.01);
  const studies = useRef<Indicators | null>(null);
  /** The bar under the mouse, also after the newest one */
  const [hovered, setHovered] = useState<number | null>(null);
  const hoveredBar = useRef<{ index: number; pane: number; spacing: number } | null>(null);
  /** The days, weeks or months for the averages and bands of those */
  const higherBars = useRef<{ symbol: string; interval: Interval; list: Candle[] } | null>(null);
  /** What counts for the automatic scale beside the prices. It stays while something is dragged, which would move away from the mouse. */
  const scaled = useRef<Scaled[]>([]);
  const dragging = useRef(false);
  const [drops, setDrops] = useState(0);
  const barPlaces = useRef<{ times: number[]; step: number; pace: Pace }>({ times: [], step: 60, pace: 60 });
  const earningsLayer = useRef<EarningsLayer | null>(null);
  /** Of the ticker that is open: US shares only (server/earnings.ts) */
  const earnings = useRef<{ symbol: string; data: Earnings | null } | null>(null);
  const swingsLayer = useRef<SwingsLayer | null>(null);
  /** Weekly swings of the open ticker, while the watchlist's W column is shown */
  const swings = useRef<{ symbol: string; list: Swing[] } | null>(null);
  /** Where the panes below the chart begin, and how wide the axis beside them is */
  const [paneTops, setPaneTops] = useState<{ tops: number[]; right: number }>({ tops: [], right: 0 });
  /** volume: null = no exchange has the coin, missing = not here yet */
  const coinBars = useRef<{ symbol: string; interval: Interval; volume?: CoinVolume | null; failed?: boolean } | null>(null);
  /** What VWAP weights a coin's bars by: coins, as its price would be counted twice with dollars */
  const weights = useRef<Weights | null>(null);
  const weigh = () => {
    const { coin, symbol, interval } = latest.current;
    const have = coinBars.current?.symbol === symbol && coinBars.current.interval === interval ? coinBars.current : null;
    weights.current = !coin ? null : have?.volume ? { values: volumePerBar(candles.current, interval, have.volume, 'coins') }
      : { values: [], waiting: have?.volume !== null && !have?.failed };
    layer.current?.setWeights(weights.current);
  };
  const refill = () => {
    studies.current?.fill(candles.current);
    setShownVersion((v) => v + 1);
  };
  /** When the n-th bar after the newest begins (1 = the next): for the date label there, and drawings, which stand at its dates */
  const aheadAt = (n: number): number | null => {
    const bars = candles.current;
    if (!bars.length || n < 1) return null;
    const { symbol, interval, extended } = latest.current;
    // Until they are here it counts weekdays
    const hours = hoursFor(bars);
    const key = `${symbol}|${interval}|${bars.length}|${bars[0].time}|${bars[bars.length - 1].time}|${extended}|${hours.length}`;
    if (ahead.current?.key !== key) ahead.current = { key, time: futureTimes(bars, interval, { us: extended, hours }) };
    return ahead.current.time(n);
  };
  /** Hourly bars where those shown are too few to show a trading week. Until they are here there are none. */
  const hoursFor = (bars: Candle[]): Candle[] => {
    const { symbol, interval } = latest.current;
    if (!bars.length || !needsHours(bars, interval)) return [];
    if (week.current?.symbol !== symbol) {
      const asked = { symbol, list: [] as Candle[] };
      week.current = asked;
      api<Candle[]>('GET', `/candles?symbol=${encodeURIComponent(symbol)}&interval=OneHour&count=1000`).then((list) => {
        asked.list = list;
        if (week.current === asked) refill();
      }, () => {});
    }
    return week.current!.list;
  };
  /** Points clicked so far for the shape being drawn */
  const placed = useRef<Point[]>([]);
  const [loading, setLoading] = useState(true);
  const [auto, setAuto] = useState(true);
  const closeMarkers = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  /** The close marker under the mouse, with its details */
  const [closeTip, setCloseTip] = useState<{ id: string; x: number; y: number } | null>(null);
  /** The close marker clicked last: Delete removes it, until something else is clicked */
  const [chosenClose, setChosenClose] = useState<string | null>(null);
  const chosenRef = useRef(chosenClose);
  chosenRef.current = chosenClose;
  /** A line under the mouse that has details */
  const [lineTip, setLineTip] = useState<{ key: string; lines: string[]; x: number; y: number; icon?: { path?: string; color: string } } | null>(null);
  const [closeGroups, setCloseGroups] = useState<CloseGroup[]>([]);
  const groupsRef = useRef(closeGroups);
  groupsRef.current = closeGroups;
  /** The details of a close marker, also for its ray */
  const closeTipLines = (key: string): string[] | undefined => {
    const g = groupsRef.current.find((x) => x.key === key);
    if (!g) return undefined;
    const head = g.members.length === 1 ? g.members[0].lines : [
      `${g.members.length} positions closed · P/L ${signed(g.profit, '$')}`,
      `Average closing price ${bold(tiny(g.price.toFixed(priceFormat.current.precision)))} · ${bold(units(g))} units`,
      ...g.members.map((m) => m.brief),
    ];
    return head;
  };
  const isKept = (g: CloseGroup) => g.members.some((m) => latest.current.keptCloses.includes(m.id));
  const ids = (g: CloseGroup) => g.members.map((m) => m.id);
  /** At least one was closed by its stop loss at a loss */
  const isStopped = (g: CloseGroup) => g.members.some((m) => m.stopped);

  /** The bars left out of the automatic scale, with what they hold, and their marks at the edge of the chart */
  const leftOut = useRef<{ time: number; outlier: Outlier }[]>([]);
  const [marks, setMarks] = useState<OutlierMark[]>([]);
  /** On a line only the closes can be seen */
  const seen = (c: Candle) => (latest.current.line ? { time: c.time, high: c.close, low: c.close } : c);
  const inView = () => {
    const range = chart.current?.timeScale().getVisibleLogicalRange();
    return range ? candles.current.slice(Math.max(0, Math.round(range.from)), Math.max(0, Math.round(range.to) + 1)).map(seen) : [];
  };
  const findLeftOut = () => {
    const { outliers } = latest.current;
    const { seconds } = INTERVALS[latest.current.interval];
    leftOut.current = outliers.flatMap((outlier) => {
      const bar = candles.current.find((c) => isOutlier(seen(c), seconds, [outlier]));
      return bar ? [{ time: bar.time, outlier }] : [];
    });
  };
  const anyLeftOut = () => {
    const range = leftOut.current.length ? chart.current?.timeScale().getVisibleRange() : null;
    return !!range && leftOut.current.some(({ time }) => time >= (range.from as number) && time <= (range.to as number));
  };
  /** The part of the price pane's height that the scale uses */
  const usableHeight = (margins: AutoscaleInfo['margins']) => {
    const [c, series] = [chart.current!, price.current!];
    const { top, bottom } = series.priceScale().options().scaleMargins;
    const height = c.panes()[0].getHeight();
    return 1 - top - bottom - (margins && height ? (margins.above + margins.below) / height : 0);
  };
  const fitPrices = (original: () => AutoscaleInfo | null): AutoscaleInfo | null => {
    const info = original();
    if (!info?.priceRange) return info;
    const cut = anyLeftOut() ? rangeWithout(inView(), INTERVALS[latest.current.interval].seconds, latest.current.outliers) : null;
    const prices = cut ?? { low: info.priceRange.minValue, high: info.priceRange.maxValue };
    const view = chart.current?.timeScale().getVisibleLogicalRange();
    const range = view && scaled.current.length
      ? withDrawings(prices, scaled.current, { candles: candles.current, weights: weights.current, ...barPlaces.current, from: view.from, to: view.to, log: latest.current.log, usable: usableHeight(info.margins) }) : prices;
    return { ...info, priceRange: { minValue: range.low, maxValue: range.high } };
  };
  const placePanes = () => {
    const [c, area] = [chart.current, box.current];
    if (!c || !area) return;
    const next = { tops: [] as number[], right: c.priceScale('right').width() + axesWidthRef.current };
    if (latest.current.lower.length || latest.current.below) {
      const { top } = area.getBoundingClientRect();
      for (const pane of c.panes().slice(1)) {
        const el = pane.getHTMLElement();
        if (el) next.tops.push(Math.round(el.getBoundingClientRect().top - top));
      }
    }
    setPaneTops((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
  };
  const placeAxes = () => {
    const c = chart.current;
    if (!c) return;
    const { log, hiddenCompare } = latest.current;
    const height = c.panes()[0]?.getHeight() ?? 0;
    const next = log ? compared.current.filter((x) => !hiddenCompare.includes(x.symbol))
      .map((x) => compareAxis(x.symbol, x.series, x.closes, x.decimals, height)) : [];
    setAxes((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
  };
  const placeMarks = () => {
    const c = chart.current;
    if (!c) return;
    requestAnimationFrame(placeAxes);
    const next: OutlierMark[] = [];
    for (const bar of [...leftOut.current].sort((a, b) => a.time - b.time)) {
      const x = c.timeScale().timeToCoordinate(bar.time as UTCTimestamp);
      if (x === null || x < 0 || x > c.timeScale().width()) continue;
      const { side } = bar.outlier;
      const near = next.find((m) => m.side === side && x - m.x < MARK_SIZE);
      if (near) near.bars.push(bar);
      else next.push({ side, x: Math.round(x), y: side === 'high' ? 2 : c.panes()[0].getHeight() - MARK_SIZE - 2, bars: [bar] });
    }
    setMarks((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    placePanes();
  };
  /** Leaves the bar at this place, or a few pixels beside it, out of the automatic scale */
  const leaveOut = (x: number) => {
    const scale = chart.current!.timeScale();
    const at = scale.coordinateToLogical(x);
    const bar = at === null ? undefined : candles.current[Math.round(at)];
    if (!bar) return;
    const { seconds } = INTERVALS[latest.current.interval];
    const bars = inView();
    const reach = Math.floor(6 / scale.options().barSpacing);
    const near = candles.current.slice(Math.max(0, Math.round(at!) - reach), Math.round(at!) + reach + 1).sort((a, b) => Math.abs(a.time - bar.time) - Math.abs(b.time - bar.time));
    const outlier = near.map((c) => outlierOf(seen(c), bars, seconds, latest.current.outliers)).find((o) => o);
    if (outlier) latest.current.onOutliers([outlier], true);
    else latest.current.onNotice(isOutlier(seen(bar), seconds, latest.current.outliers) ? 'This point is already left out of the auto scale.' : 'Only the highest or lowest point in view can be left out of the auto scale.');
  };

  /** What is being measured, or stays on the chart until the next click */
  const measuring = useRef<{ from: Point; done: boolean } | null>(null);
  const clearMeasure = () => {
    if (measuring.current && !measuring.current.done && latest.current.tool === 'cursor') chart.current?.applyOptions(PANNING_ON);
    measuring.current = null;
    layer.current?.setMeasure(null);
  };

  const clearPlaced = () => {
    placed.current = [];
    layer.current?.setPreview(null);
  };
  /** A path that is being continued has its points placed already */
  const resumePath = () => {
    const { tool, continued } = latest.current;
    if (tool === 'path' && continued) placed.current = [...continued.points];
  };
  /** The range that a compared ticker's own axis has: the fitted one, stretched as dragged */
  const comparedRange = (symbol: string) => (original: () => AutoscaleInfo | null): AutoscaleInfo | null => {
    const info = original();
    const factor = stretches.current.get(symbol);
    if (!factor || !latest.current.log || !info?.priceRange) return info;
    return { ...info, priceRange: stretchRange(info.priceRange, factor) };
  };
  /** Has the library ask for the range again */
  const refit = (x: { symbol: string; series: ISeriesApi<'Line'> }) => x.series.applyOptions({ autoscaleInfoProvider: comparedRange(x.symbol) });
  const stretch = (symbol: string, factor: number) => {
    const x = compared.current.find((c) => c.symbol === symbol);
    if (!x) return;
    if (factor === 1) stretches.current.delete(symbol); else stretches.current.set(symbol, factor);
    refit(x);
    requestAnimationFrame(placeAxes);
  };
  const changeAuto = (on: boolean) => {
    chart.current?.priceScale('right').applyOptions({ autoScale: on });
    if (on && stretches.current.size) {
      stretches.current.clear();
      compared.current.forEach(refit);
      requestAnimationFrame(placeAxes);
    }
    setAuto(on);
  };

  /** The A button shows whether the price axis is automatic */
  const showAuto = () => {
    const c = chart.current;
    if (c) setAuto(c.priceScale('right').options().autoScale);
  };

  const asPercent = (n: number) => `${n < 0 ? '−' : '+'}${Math.abs(n * 100).toFixed(2)}%`;
  /** With other tickers the axis is in percent since the left edge, as on TradingView. The prices themselves stay, so drawings do too. */
  const percentFormat = () => ({ type: 'custom' as const, minMove: exactMove.current, formatter: (p: number) => asPercent(p / base.current.price - 1) });
  /**
   * On a log chart each compared ticker has its own log scale in its prices, as on TradingView, with an axis of its own right of the
   * chart's (the user's wish, 2026-12-21; the library has only one there, so the page draws the others). Otherwise all share the
   * right one, in percent.
   */
  const arrangeCompared = () => {
    const c = chart.current;
    if (!c) return;
    const { log, hiddenCompare } = latest.current;
    for (const x of compared.current) {
      const shown = !hiddenCompare.includes(x.symbol);
      // The value of one without an axis of the library's would be shown on the chart's
      x.series.applyOptions({ priceScaleId: log ? `compare:${x.symbol}` : 'right', visible: shown, lastValueVisible: !log });
      if (log) x.series.priceScale().applyOptions({ mode: PriceScaleMode.Logarithmic, autoScale: true, scaleMargins: c.priceScale('right').options().scaleMargins });
    }
    showAuto();
  };
  const fillCompared = (force = true) => {
    const bars = candles.current;
    const own = latest.current.log;
    if (!compared.current.length || !bars.length) return;
    const range = chart.current?.timeScale().getVisibleLogicalRange();
    const index = Math.min(bars.length - 1, Math.max(0, Math.ceil(range?.from ?? 0)));
    if (!force && index === base.current.index) return;
    base.current = { index, price: bars[index].close || 1 };
    for (const c of compared.current) {
      const closes = closesBeside(bars, c.list, INTERVALS[latest.current.interval].seconds);
      c.closes = closes;
      // Cents are enough from 10 up, so that its axis stays narrow
      const recent = c.list.slice(-200).map((b) => b.close);
      c.decimals = Math.abs(recent.at(-1) ?? 0) >= 10 ? 2 : shownDecimals(decimalsOf(recent), latest.current.maxDecimals(c.symbol), recent);
      // One that began later starts at the height of the bars there
      const first = closes.findIndex((n, i) => i >= index && n !== null);
      const start = first < 0 ? null : closes[first];
      const height = first < 0 ? 1 : bars[first].close / base.current.price;
      c.values = closes.map((n) => (n === null || !start ? null : (n / start) * height));
      // Its own prices don't change with the left edge
      if (own && !force) continue;
      const drawnAt = own ? closes : c.values.map((n) => (n === null ? null : n * base.current.price));
      c.series.setData(drawnAt.map((n, i) => ({ time: bars[i].time as UTCTimestamp, ...(n === null ? {} : { value: n }) })));
      c.series.applyOptions({ priceFormat: own ? axisFormat(c.decimals) : percentFormat() });
    }
    // It decides the format of the right axis
    rearmost.current?.applyOptions({ priceFormat: own ? priceFormat.current : percentFormat() });
  };

  /** Moves the chart, without changing how many bars are in view */
  const scrollTo = (place: (width: number, bars: number) => number) => {
    const scale = chart.current?.timeScale();
    const range = scale?.getVisibleLogicalRange();
    if (!scale || !range || !candles.current.length) return;
    const width = range.to - range.from;
    const from = place(width, candles.current.length);
    scale.setVisibleLogicalRange({ from, to: from + width });
    changeAuto(true);
  };
  useEffect(() => {
    const scale = chart.current?.timeScale();
    const range = scale?.getVisibleLogicalRange();
    if (!props.focus || !scale || !range || !candles.current.length) return;
    const at = barAt(candles.current, props.focus.time);
    const width = range.to - range.from;
    if (at < range.from + width * 0.05 || at > range.to - width * 0.05) scale.setVisibleLogicalRange({ from: at - width / 2, to: at + width / 2 });
  }, [props.focus?.n]); // eslint-disable-line react-hooks/exhaustive-deps
  const toDate = (text: string) => {
    const daily = INTERVALS[interval].seconds >= 86400;
    const time = Date.parse(daily ? `${text}T00:00Z` : text) / 1000;
    const first = candles.current[0];
    if (!Number.isFinite(time) || !first) return;
    setAskingDate(false);
    if (time + 86400 < first.time) latest.current.onNotice(`The oldest bar here is from ${dateLabel(first.time, interval)}. Longer intervals reach further back.`);
    // The bar in which that moment is, in the middle
    const at = barAt(candles.current, time + (daily ? 86399 : 0));
    scrollTo((width) => Math.max(-5, at - width / 2));
  };

  // Create the chart once
  useEffect(() => {
    const daily = () => INTERVALS[latest.current.interval].seconds >= 86400;
    const c = createChart(box.current!, {
      autoSize: true,
      crosshair: { mode: 0 },
      timeScale: {
        timeVisible: true, secondsVisible: false,
        // The library works in UTC; show local time, except on daily bars, where UTC is the trading date
        tickMarkFormatter: (t: Time, type: number) => {
          const d = new Date((t as number) * 1000);
          const timeZone = daily() ? 'UTC' : undefined;
          if (type === 0) return d.toLocaleDateString('en-GB', { year: 'numeric', timeZone });
          if (type === 1) return d.toLocaleDateString('en-GB', { month: 'short', timeZone });
          if (type === 2) return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone });
          return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
        },
      },
      localization: {
        timeFormatter: (t: Time) => dateLabel(t as number, latest.current.interval),
      },
    });
    const rear = c.addSeries(LineSeries, { lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null });
    rearmost.current = rear;
    const s = c.addSeries(CandlestickSeries, {
      upColor: '#2fb380', downColor: '#ef6461', wickUpColor: '#2fb380', wickDownColor: '#ef6461', borderVisible: false,
    });
    closeLine.current = c.addSeries(LineSeries, { lastValueVisible: false, priceLineVisible: false });
    const shading = new SessionLayer();
    s.attachPrimitive(shading);
    sessions.current = shading;
    const periods = new SessionLayer();
    s.attachPrimitive(periods);
    economyShades.current = periods;
    const a = new AverageLayer();
    s.attachPrimitive(a);
    const found = new DrawingLayer();
    s.attachPrimitive(found);
    rear.attachPrimitive(found.behind());
    levelLayer.current = found;
    const l = new DrawingLayer();
    s.attachPrimitive(l);
    const behind = new DrawingLayer();
    s.attachPrimitive(behind);
    rear.attachPrimitive(l.behind());
    rear.attachPrimitive(behind.behind());
    for (const x of [s, closeLine.current]) x.applyOptions({ autoscaleInfoProvider: fitPrices });
    const future = new FutureLabel();
    s.attachPrimitive(future);
    const earned = new EarningsLayer();
    s.attachPrimitive(earned);
    earningsLayer.current = earned;
    const swung = new SwingsLayer();
    s.attachPrimitive(swung);
    swingsLayer.current = swung;
    const futureTime = (logical: number) => aheadAt(Math.round(logical) - (candles.current.length - 1));
    // Called whenever the chart is drawn, also when it is moved or resized
    s.attachPrimitive({ updateAllViews: placeMarks });
    closeLayer.current = behind;
    closeMarkers.current = createSeriesMarkers(s, []);
    const closeAt = (param: MouseEventParams) => {
      const id = typeof param.hoveredObjectId === 'string' && param.hoveredObjectId.startsWith(CLOSE_PREFIX) ? param.hoveredObjectId.slice(CLOSE_PREFIX.length) : null;
      return id && param.point ? { id, x: param.point.x, y: param.point.y } : null;
    };
    const measurer = document.createElement('canvas').getContext('2d')!;
    // The library doesn't tell where its date label is: centred on the bar, but kept inside the time axis
    const labelEnd = ({ point, logical }: MouseEventParams, time: number | null) => {
      const center = point && time !== null && logical !== undefined ? c.timeScale().logicalToCoordinate(logical) : null;
      if (center === null) return null;
      const { fontSize, fontFamily } = c.options().layout;
      measurer.font = `${fontSize}px ${fontFamily}`;
      // Measured as the library does: all digits as wide as 0, and its padding on both sides
      const width = measurer.measureText(dateLabel(time!, latest.current.interval).replace(/[1-9]/g, '0')).width + (18 * fontSize) / 12;
      return Math.max(width, Math.min(c.timeScale().width(), center + width / 2));
    };
    let friday = false;
    c.subscribeCrosshairMove((param) => {
      const later = param.point && param.time === undefined && param.logical !== undefined ? futureTime(param.logical) : null;
      const time = param.time !== undefined ? (param.time as number) : later;
      const { interval, theme } = latest.current;
      future.set(later === null ? null : {
        logical: Math.round(param.logical!), text: dateLabel(later, interval),
        color: isFirstFriday(later, interval) ? resolveColor(styleOf('firstFriday').color, theme) : DAY_LABEL,
      });
      const end = labelEnd(param, time);
      // A pixel more for the library's rounding
      setCovering(end !== null && !!scaleButtons.current && end + 1 >= scaleButtons.current.offsetLeft);
      const bar = param.point && param.time !== undefined ? barAt(candles.current, param.time as number) : null;
      setPointed(bar);
      const on = param.point && param.logical !== undefined && candles.current.length
        ? { index: Math.round(param.logical), pane: param.paneIndex ?? 0, spacing: c.timeScale().options().barSpacing } : null;
      hoveredBar.current = on;
      setMouseY(param.point && (param.paneIndex ?? 0) === 0 ? Math.round(param.point.y) : null);
      earningsLayer.current?.hover(on && on.pane === 0 && param.point ? { index: on.index, y: param.point.y } : null);
      studies.current?.hover(on);
      setHovered(on?.index ?? null);
      const red = bar !== null && isFirstFriday(param.time as number, latest.current.interval);
      if (red !== friday) {
        friday = red;
        c.applyOptions({ crosshair: { vertLine: { labelBackgroundColor: red ? resolveColor(styleOf('firstFriday').color, latest.current.theme) : DAY_LABEL } } });
      }
      const at = closeAt(param);
      setCloseTip((old) => (at ? (old?.id === at.id ? old : at) : null));
    });
    c.subscribeClick((param) => {
      const at = latest.current.tool === 'cursor' ? closeAt(param) : null;
      const g = at && groupsRef.current.find((x) => x.key === at.id);
      if (!g) { setChosenClose(null); return; }
      const kept = isKept(g);
      latest.current.onKeepClose(ids(g), !kept);
      setChosenClose(kept ? null : g.key);
    });
    chart.current = c;
    price.current = s;
    layer.current = l;
    averages.current = a;
    return () => {
      chart.current = null;
      closeMarkers.current = null;
      price.current = null;
      closeLine.current = null;
      rearmost.current = null;
      layer.current = null;
      closeLayer.current = null;
      levelLayer.current = null;
      averages.current = null;
      c.remove();
    };
  }, []);

  useEffect(() => {
    const t = CHART_COLORS[theme];
    chart.current!.applyOptions({
      layout: { background: { color: t.background }, textColor: t.text, panes: { separatorColor: t.line } },
      grid: { vertLines: { color: css('grid'), style: DASH[styleOf('grid').line] }, horzLines: { color: css('grid'), style: DASH[styleOf('grid').line] } },
      crosshair: Object.fromEntries(['vertLine', 'horzLine'].map((k) => [k, { color: css('crosshair'), width: lineWidth(styleOf('crosshair').width), style: DASH[styleOf('crosshair').line], labelBackgroundColor: DAY_LABEL }])),
      rightPriceScale: { borderColor: t.line }, timeScale: { borderColor: t.line },
    });
    for (const each of [layer, closeLayer, levelLayer]) each.current!.setTheme(theme);
    const [line, at] = [styleOf('line'), styleOf('priceLine')];
    closeLine.current!.applyOptions({ color: css('line'), lineWidth: lineWidth(line.width), lineStyle: DASH[line.line] });
    for (const x of [price.current!, closeLine.current!]) x.applyOptions({ priceLineWidth: lineWidth(at.width), priceLineStyle: DASH[at.line] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme, styles]);

  // The legend follows by itself, what is painted below the chart doesn't
  useEffect(() => { studies.current?.rewrite(); }, [props.hiddenValues]);
  // The chart below the prices gets its days, weeks or valuation later
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (props.below) refill(); }, [props.belowData, props.valuationView]);
  // Fear & Greed is read from the service, hourly, while it is shown
  const fearGreed = useRef<{ symbol: string; value: FearGreed } | null>(null);
  const wantsFear = lower.includes('feargreed');
  useEffect(() => {
    if (!wantsFear) return;
    let current = true;
    const get = () => api<FearGreed>('GET', `/fear-greed?symbol=${encodeURIComponent(symbol)}`).then((value) => {
      if (!current) return;
      fearGreed.current = { symbol, value };
      refill();
    }, () => {});
    get();
    const timer = setInterval(get, 3_600_000);
    return () => { current = false; clearInterval(timer); };
  }, [symbol, wantsFear]); // eslint-disable-line react-hooks/exhaustive-deps
  // Indicators: those below the chart have a pane each
  const higher = asLine ? null : higherOf(interval);
  const indicatorKey = JSON.stringify([indicators, lower, indicatorLabels, theme, asLine, styles, higher?.interval, props.below ?? null]);
  useEffect(() => {
    const c = chart.current!;
    const decimals = () => Math.round(-Math.log10(exactMove.current));
    const most = () => latest.current.maxDecimals(latest.current.symbol);
    const own = addIndicators(c, {
      settings: indicators, lower, valueLabels: indicatorLabels, saysValues: (key) => !latest.current.hiddenValues.includes(key), theme, styles, asLine, rear: rearmost.current!, averages: averages.current!,
      interval: () => latest.current.interval,
      priceFormat: () => priceFormat.current,
      formatPrice: (n) => tiny(n.toFixed(shownDecimals(decimals(), most(), [n]))),
      precisionOf: (values) => shownDecimals(decimals(), most(), values),
      higher: () => {
        const p = latest.current;
        const [wanted, have] = [higherOf(p.interval), higherBars.current];
        return wanted && have?.symbol === p.symbol && have.interval === wanted.interval ? without(have.list, INTERVALS[wanted.interval].seconds) : [];
      },
      hours: hoursFor,
      below: props.below ?? null,
      belowData: () => latest.current.belowData ?? null,
      valuationView: () => latest.current.valuationView,
      fearGreed: () => (fearGreed.current?.symbol === latest.current.symbol ? fearGreed.current.value : null),
      coinVolume: (bars) => {
        const p = latest.current;
        if (!p.coin) return null;
        const have = coinBars.current?.symbol === p.symbol && coinBars.current.interval === p.interval ? coinBars.current : null;
        if (have?.volume) {
          const { exchange, base, quote } = have.volume;
          return { values: volumePerBar(bars, p.interval, have.volume), note: have.failed ? `${exchange} doesn't answer: trying again` : '', from: `${exchange} ${base}/${quote}, in USD` };
        }
        const names = EXCHANGES.map((x) => x.name).join(', ');
        const note = have?.volume === null ? `No volume: ${shownTicker(p.symbol)} isn't on ${names} at this price`
          : have?.failed ? 'The exchanges for the volume don\'t answer: trying again' : bars.length ? 'Reading the volume…' : '';
        return { values: bars.map(() => null), note, from: '' };
      },
    });
    studies.current = own;
    // The newest series is drawn on top, so bring the candles back in front of the indicators
    price.current!.setSeriesOrder(c.panes()[0].getSeries().length - 1);
    own.fill(candles.current);
    own.hover(hoveredBar.current);
    // For what the legend says of them
    setShownVersion((v) => v + 1);
    // The new panes have their place after the next drawing
    const frame = requestAnimationFrame(() => requestAnimationFrame(placePanes));
    return () => {
      cancelAnimationFrame(frame);
      studies.current = null;
      if (chart.current) own.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [indicatorKey]);

  const wantsHigher = higher && (indicators.bbHigh || indicators.smaHigh) ? higher.interval : null;
  useEffect(() => {
    if (!wantsHigher) return;
    let current = true;
    let told = false;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      let wait = HIGHER_EVERY;
      try {
        const list = await api<Candle[]>('GET', `/candles?symbol=${encodeURIComponent(symbol)}&interval=${wantsHigher}&count=1000`);
        if (!current) return;
        higherBars.current = { symbol, interval: wantsHigher, list };
        refill();
      } catch (e) {
        if (!current) return;
        if (!told) latest.current.onNotice(`The ${wantsHigher === 'OneDay' ? 'days' : wantsHigher === 'OneWeek' ? 'weeks' : 'months'} for the indicators on higher timeframe could not be read, trying again. ${(e as Error).message}`);
        told = true;
        wait = 30_000;
      }
      timer = setTimeout(load, wait);
    };
    // After the bars themselves
    timer = setTimeout(load, 300);
    return () => { current = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, wantsHigher, version]);

  const wantsVolume = props.coin && ((!!indicators.volume && lower.includes('volume')) || tool === 'avwap' || items.some((i) => i.type === 'avwap'));
  useEffect(() => { weigh(); }, [props.coin]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!wantsVolume) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    let asked = { at: 0, from: Infinity };
    const look = async () => {
      const bars = candles.current;
      const now = Date.now();
      // As soon as there are older bars, otherwise now and then
      if (bars.length && (bars[0].time < asked.from || now - asked.at >= VOLUME_EVERY)) {
        asked = { at: now, from: bars[0].time };
        const before = coinBars.current?.symbol === symbol && coinBars.current.interval === interval ? coinBars.current.volume : undefined;
        let next: { volume?: CoinVolume | null; failed?: boolean };
        try {
          next = { volume: await volumeSource.load(symbol, interval, bars.at(-1)!.close, bars[0].time, before) };
        } catch {
          next = { volume: before, failed: true };
        }
        if (!current) return;
        coinBars.current = { symbol, interval, ...next };
        weigh();
        // A VWAP counts for the scale
        price.current?.applyOptions({});
        refill();
      }
      timer = setTimeout(look, 1000);
    };
    timer = setTimeout(look, 300);
    return () => { current = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, interval, wantsVolume, version]);

  /** The closes are marked on the bar they happened in: one marker per bar and side */
  const markCloses = () => {
    const bars = candles.current;
    if (!closeMarkers.current) return;
    const groups = new Map<string, CloseGroup>();
    if (bars.length) for (const m of latest.current.closes) {
      if (m.time < bars[0].time) continue;
      const lo = barAt(bars, m.time);
      const key = `${bars[lo].time}:${m.side}`;
      const g = groups.get(key) ?? { key, time: bars[lo].time, side: m.side, members: [], price: 0, profit: 0, high: bars[lo].high, low: bars[lo].low };
      g.members.push(m);
      groups.set(key, g);
    }
    const list = [...groups.values()].sort((a, b) => a.time - b.time);
    for (const g of list) {
      const units = g.members.reduce((t, m) => t + m.units, 0);
      g.price = units ? g.members.reduce((t, m) => t + m.price * m.units, 0) / units : g.members[0].price;
      g.profit = g.members.reduce((t, m) => t + m.profit, 0);
    }
    const old = groupsRef.current;
    const same = JSON.stringify(old.map((g) => [g.key, g.profit, ids(g)])) === JSON.stringify(list.map((g) => [g.key, g.profit, ids(g)]));
    const shown = same ? old : list;
    if (!same) { groupsRef.current = list; setCloseGroups(list); }
    // A typical bar height: the median of the newest bars
    const ranges = bars.slice(-200).map((b) => b.high - b.low).sort((a, b) => a - b);
    const gap = (ranges[Math.floor(ranges.length / 2)] ?? 0) * CLOSE_GAP;
    closeMarkers.current.setMarkers(!latest.current.showCloses ? [] : shown.map((g) => {
      const long = g.side === 'buy';
      return {
        id: CLOSE_PREFIX + g.key, time: g.time as UTCTimestamp,
        ...(long ? { position: 'atPriceTop' as const, price: g.high + gap } : { position: 'atPriceBottom' as const, price: g.low - gap }),
        shape: long ? 'arrowDown' as const : 'arrowUp' as const, color: css(`${g.side}.close.${isStopped(g) ? 'stopped' : g.profit >= 0 ? 'profit' : 'loss'}`),
        size: g.key === chosenRef.current || isKept(g) ? 2 : 1, // Only how many, never the P/L (the user's wish, 2026-12-19): that is in the hint
        text: g.members.length > 1 ? String(g.members.length) : undefined,
      };
    }));
  };

  const without = (list: Candle[], seconds: number) => {
    const p = latest.current;
    return p.adjusted && p.canAdjust && dividends.current?.symbol === p.symbol ? withoutDividends(list, dividends.current.list, seconds) : list;
  };
  const findTops = () => {
    const p = latest.current;
    const older = weeks.current?.symbol === p.symbol && INTERVALS[p.interval].seconds < INTERVALS.OneWeek.seconds ? weeks.current.list : [];
    tops.current = peaks(candles.current, without(older, INTERVALS.OneWeek.seconds));
  };
  const show = (given: Candle[]) => {
    if (!price.current) return;
    loaded.current = given;
    const next = without(given, INTERVALS[interval].seconds);
    drawn.current = heikin && !asLine ? heikinAshi(next) : next;
    const recent = next.slice(-200).flatMap((c) => [c.open, c.close]);
    // 200 bars of months reach back to other sources and adjusted prices with longer fractions, which orders would be rounded to
    const decimals = decimalsOf(INTERVALS[interval].seconds < INTERVALS.OneMonth.seconds ? recent : next.slice(-2).flatMap((c) => [c.open, c.high, c.low, c.close]));
    const shown = shownDecimals(decimals, latest.current.maxDecimals(symbol), recent);
    candles.current = next;
    weigh();
    findTops();
    setShownVersion((v) => v + 1);
    findLeftOut();
    if (next.length) exactMove.current = 10 ** -decimals;
    if (next.length && shown !== priceFormat.current.precision) {
      priceFormat.current = axisFormat(shown);
      [price.current, closeLine.current!, ...(compared.current.length ? [] : [rearmost.current!]), ...(studies.current?.inPrices ?? [])].forEach((s) => s.applyOptions({ priceFormat: priceFormat.current }));
    }
    const tones = new Map<string, string>();
    const toneColor = (key: string) => {
      if (!tones.has(key)) { const s = styleOf(key); tones.set(key, withOpacity(s.color, s.opacity, theme)); }
      return tones.get(key)!;
    };
    const barColor = (i: number, weekend = false) => {
      const c = drawn.current[i];
      const tone = heikin ? (c.close >= c.open ? 'heikin.up' : 'heikin.down') : candleTone(c, next[i - 1]);
      return toneColor(weekend ? `weekend.${tone}` : heikin ? tone : `bar.${tone}`);
    };
    price.current.setData(drawn.current.map((c, i) => {
      // Drawings and the scale belong to the candles, so they stay, but can't be seen
      const color = asLine ? 'transparent' : barColor(i, interval === 'OneDay' && isWeekend(c.time));
      return { ...c, time: c.time as UTCTimestamp, color, wickColor: color };
    }));
    // With Heikin-Ashi the line itself can't be seen, but it has the label with the real price
    closeLine.current!.applyOptions({ lineVisible: asLine });
    closeLine.current!.setData(asLine || heikin ? next.map((c, i) => ({ time: c.time as UTCTimestamp, value: c.close, ...(asLine ? {} : { color: barColor(i) }) })) : []);
    const times = next.map((c) => c.time);
    barPlaces.current = { times, step: INTERVALS[interval].seconds, pace: { average: averagePace(times, INTERVALS[interval].seconds), ahead: aheadAt } };
    placeEarnings();
    placeSwings();
    studies.current?.fill(next);
    fillCompared();
    markCloses();
    sessions.current!.set(extended && !asLine && INTERVALS[interval].seconds < INTERVALS.OneDay.seconds ? extendedParts(next.map((c) => c.time), INTERVALS[interval].seconds) : [],
      { pre: css('session.pre'), post: css('session.post'), night: css('session.night') });
    shadeEconomy();
    for (const each of [layer, closeLayer, levelLayer]) each.current!.setCandles(next, INTERVALS[interval].seconds, aheadAt);
    if (next.length) latest.current.onDecimals(decimals);
  };

  // Load the history, then keep refreshing the newest bars
  const key = `${symbol}|${interval}|${version}`;
  useEffect(() => {
    stretches.current.clear();
    show([]);
    setPointed(null);
    hoveredBar.current = null;
    studies.current?.hover(null);
    setHovered(null);
    setAskingDate(false);
    setLoading(true);
    clearPlaced();
    resumePath();
    clearMeasure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  usePoll(async (isCurrent) => {
    const get = (count: number) => api<Candle[]>('GET', `/candles?symbol=${encodeURIComponent(symbol)}&interval=${interval}&count=${count}`);
    try {
      const first = loaded.current.length === 0;
      let next = await get(first ? 1000 : 10);
      if (!isCurrent()) return;
      if (!first && next.length) {
        // If the newest bars don't overlap what we have (the computer slept), load everything again
        const overlaps = next[0].time <= loaded.current.at(-1)!.time;
        next = overlaps ? [...loaded.current.filter((c) => c.time < next[0].time), ...next] : await get(1000);
        if (!isCurrent()) return;
      }
      if (next.length) show(next);
      if (first && next.length) {
        changeAuto(true);
        // Quarters and years are few: they would be a narrow strip among 150
        const bars = INTERVALS[interval].seconds > INTERVALS.OneMonth.seconds ? Math.min(150, Math.max(30, next.length)) : 150;
        chart.current?.timeScale().setVisibleLogicalRange({ from: next.length - bars, to: next.length + Math.round(bars / 6) });
      }
      setLoading(false);
      latest.current.onError(null);
    } catch (e) {
      if (isCurrent()) latest.current.onError((e as Error).message);
    }
  }, 5000, key);

  // The same prices, shown in another way
  const lookKey = JSON.stringify([heikin, asLine, styles, theme, adjusted && canAdjust, extended]);
  useEffect(() => {
    if (loaded.current.length) show(loaded.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lookKey]);
  useEffect(() => {
    if (!adjusted || !canAdjust || dividends.current?.symbol === symbol) return;
    let current = true;
    api<Dividend[]>('GET', `/dividends?symbol=${encodeURIComponent(symbol)}`).then((list) => {
      if (!current) return;
      dividends.current = { symbol, list };
      // Shown by the newest version of this function: the interval can be another one by now
      setDividendsVersion((v) => v + 1);
    }, (e) => { if (current) latest.current.onNotice(`The dividends of ${shownTicker(symbol)} could not be read, so the prices are as they were traded. ${(e as Error).message}`); });
    return () => { current = false; };
  }, [symbol, adjusted, canAdjust]);
  const [dividendsVersion, setDividendsVersion] = useState(0);
  /** E below the bar of each report, and of the next one after the newest bar (by the date label's calendar, as drawings) */
  const placeEarnings = () => {
    const layer = earningsLayer.current;
    if (!layer) return;
    const { symbol: open, theme: look } = latest.current;
    const e = earnings.current?.symbol === open ? earnings.current.data : null;
    const bars = candles.current;
    const { times, step, pace } = barPlaces.current;
    const line = styleOf('earnings.line');
    const colors = {
      past: css('earnings'), next: css('earnings.next'), line: css('earnings.line'), lineWidth: line.width, dash: dash(line.line, line.width),
      text: look === 'light' ? '#1a2233' : '#dde3ee', halo: CHART_COLORS[look].background,
    };
    if (!e || !bars.length || times.length !== bars.length) { layer.set([], colors); return; }
    const end = times[times.length - 1] + step;
    const at = (t: number) => (t >= end ? Math.round(timeToIndex(times, t, step, pace)) : barAt(bars, t));
    const day = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    const when = { before: 'before the open', during: 'during the session', after: 'after the close', unknown: 'time unknown' };
    const marks = e.past.filter((r) => r.time / 1000 >= times[0]).map((r) => ({ index: at(r.time / 1000), text: `Earnings ${day.format(r.time)}, ${when[r.when]}`, next: false }));
    if (e.next) {
      const t = Date.parse(`${e.next.day}T14:30:00Z`);
      if (t / 1000 >= times[0]) marks.push({ index: at(t / 1000), text: `Next earnings ${day.format(t)} (${e.next.confirmed ? 'confirmed' : 'estimated'})`, next: true });
    }
    layer.set(marks, colors);
  };
  /**
   * The swing highs and lows of the W column (weekly closes): on weekly and longer bars at the bar of that week, on shorter
   * ones at the week's last bar, whose close is the week's. Above its high or below its low; hollow while tentative. In the
   * colour of the W icon in its own week (swingsOf()), circled where it was a fakeout, with the icon and its text under the mouse.
   */
  const placeSwings = () => {
    const layer = swingsLayer.current;
    if (!layer) return;
    const list = swings.current?.symbol === latest.current.symbol ? swings.current.list : [];
    const bars = candles.current;
    if (!list.length || !bars.length) { layer.set([]); return; }
    const week = 7 * 86_400;
    const short = INTERVALS[latest.current.interval].seconds < INTERVALS.OneWeek.seconds;
    const grey = css('swings');
    const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    const look = (sw: Swing) => {
      const t = sw.trend ? trendMark(sw.trend) : null;
      // Title and description apart, in the hints' two fonts (the user's wish, 2026-12-18)
      const lines = t ? [t.title, t.text] : ['No clear trend'];
      if (sw.fakeout) {
        const high = sw.kind === 'high';
        lines.push(`Fakeout: closed ${high ? 'above' : 'below'} the swing ${sw.kind} of ${bold(day.format(sw.fakeout.time * 1000))} (${bold(tiny(sw.fakeout.price.toFixed(shownDecimals(Math.round(-Math.log10(exactMove.current)), latest.current.maxDecimals(latest.current.symbol), [sw.fakeout.price]))))}), back ${high ? 'below' : 'above'} it the next week`);
      }
      return { color: t?.color || grey, path: t?.path, lines, fakeout: !!sw.fakeout, hollow: !!sw.tentative };
    };
    const marks = list.flatMap((sw) => {
      const high = sw.kind === 'high';
      if (!short) {
        if (sw.time < bars[0].time) return [];
        const index = barAt(bars, sw.time);
        return [{ index, price: high ? bars[index].high : bars[index].low, high, ...look(sw) }];
      }
      // eToro dates some old weeks on Sunday
      let last = -1;
      for (let i = 0; i < bars.length; i++) {
        const t = bars[i].time;
        if (t < sw.time - 86_400) continue;
        if (t >= sw.time + week) break;
        last = i;
      }
      return last < 0 ? [] : [{ index: last, price: high ? bars[last].high : bars[last].low, high, ...look(sw) }];
    });
    layer.set(marks);
  };
  const [swingsVersion, setSwingsVersion] = useState(0);
  const [trendShown, setTrendShown] = useState(trendColumnShown);
  /** Changes of how swings are found (the W column's header): its marks are read again and the RSI's divergences worked out again */
  const [swingParamsVersion, setSwingParamsVersion] = useState(0);
  useEffect(() => {
    const changed = () => setTrendShown(trendColumnShown());
    const swung = () => { setSwingParamsVersion((v) => v + 1); studies.current?.fill(candles.current); };
    window.addEventListener(WATCH_COLUMNS_EVENT, changed);
    window.addEventListener(SWING_PARAMS_EVENT, swung);
    return () => { window.removeEventListener(WATCH_COLUMNS_EVENT, changed); window.removeEventListener(SWING_PARAMS_EVENT, swung); };
  }, []);
  useEffect(() => {
    if (!trendShown || asLine) { swings.current = null; setSwingsVersion((v) => v + 1); return; }
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // null while the service reads the weeks: asked again
    const get = (tries: number) => api<Swing[] | null>('GET', `/swings?symbol=${encodeURIComponent(symbol)}`).then((list) => {
      if (!current) return;
      if (list === null) { if (tries > 0) timer = setTimeout(() => get(tries - 1), 20_000); return; }
      swings.current = { symbol, list };
      setSwingsVersion((v) => v + 1);
    }, () => {});
    get(6);
    return () => { current = false; clearTimeout(timer); };
  }, [symbol, asLine, trendShown, swingParamsVersion]);
  useEffect(() => {
    placeSwings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [swingsVersion, theme, styles]);
  const [earningsVersion, setEarningsVersion] = useState(0);
  useEffect(() => {
    if (asLine || earnings.current?.symbol === symbol) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The first look at a share starts reading them: asked once more a little later
    const get = (again: boolean) => api<Earnings | null>('GET', `/earnings?symbol=${encodeURIComponent(symbol)}`).then((data) => {
      if (!current) return;
      earnings.current = { symbol, data };
      setEarningsVersion((v) => v + 1);
      if (!data && again) timer = setTimeout(() => get(false), 20_000);
    }, () => {});
    get(true);
    return () => { current = false; clearTimeout(timer); };
  }, [symbol, asLine]);
  useEffect(() => {
    placeEarnings();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [earningsVersion, theme, styles]);
  useEffect(() => {
    if (dividendsVersion && loaded.current.length) show(loaded.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dividendsVersion]);
  const wantsWeeks = !asLine && INTERVALS[interval].seconds < INTERVALS.OneWeek.seconds;
  useEffect(() => {
    if (!wantsWeeks || weeks.current?.symbol === symbol) return;
    let current = true;
    // After the bars themselves
    const timer = setTimeout(async () => {
      try {
        const list = await api<Candle[]>('GET', `/candles?symbol=${encodeURIComponent(symbol)}&interval=OneWeek&count=1000`);
        if (!current) return;
        weeks.current = { symbol, list };
        findTops();
        setShownVersion((v) => v + 1);
      } catch { /* then the highest price of the bars counts */ }
    }, 1000);
    return () => { current = false; clearTimeout(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, wantsWeeks]);


  useEffect(() => {
    const c = chart.current!;
    if (!othersKey) return;
    let current = true;
    const list = othersKey.split('|').map((name, i) => {
      const s = styleOf(`compare.${(i % 6) + 1}`);
      return {
        symbol: name, list: [] as Candle[], values: [] as (number | null)[], closes: [] as (number | null)[], decimals: 2, problem: undefined as string | undefined,
        series: c.addSeries(LineSeries, { color: css(`compare.${(i % 6) + 1}`), lineWidth: lineWidth(s.width), lineStyle: DASH[s.line], priceLineVisible: false, title: shownTicker(name), crosshairMarkerVisible: false, visible: !latest.current.hiddenCompare.includes(name), priceScaleId: 'right' }),
      };
    });
    compared.current = list;
    list.forEach(refit);
    arrangeCompared();
    const load = async () => {
      for (const x of list) {
        try {
          const get = (count: number) => api<Candle[]>('GET', `/candles?symbol=${encodeURIComponent(x.symbol)}&interval=${interval}&count=${count}`);
          const next = await get(x.list.length ? 10 : 1000);
          if (!current) return;
          x.list = !x.list.length || (next.length && next[0].time > x.list.at(-1)!.time) ? (x.list.length ? await get(1000) : next) : [...x.list.filter((b) => b.time < next[0]?.time), ...next];
          x.problem = undefined;
        } catch (e) { x.problem = (e as Error).message; }
        if (!current) return;
        fillCompared();
        setShownVersion((v) => v + 1);
      }
      if (current) timer = setTimeout(load, 10_000);
    };
    let timer = setTimeout(load, 300);
    const moved = () => {
      if (!current) return;
      const left = base.current.index;
      fillCompared(false);
      // The corner's numbers count from the left edge too
      if (base.current.index !== left) setShownVersion((v) => v + 1);
    };
    c.timeScale().subscribeVisibleLogicalRangeChange(moved);
    return () => {
      current = false;
      clearTimeout(timer);
      compared.current = [];
      base.current = { index: -1, price: 1 };
      if (!chart.current) return;
      c.timeScale().unsubscribeVisibleLogicalRangeChange(moved);
      list.forEach((x) => c.removeSeries(x.series));
      arrangeCompared();
      rearmost.current?.applyOptions({ priceFormat: priceFormat.current });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [othersKey, interval, styles, theme]);
  // Not a reason to load them again
  const hiddenKey = props.hiddenCompare.join('|');
  useEffect(() => {
    arrangeCompared();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hiddenKey]);

  const outliersKey = JSON.stringify(props.outliers);
  const firstOutliers = useRef(outliersKey);
  useEffect(() => {
    findLeftOut();
    // Also fits the scale again
    if (firstOutliers.current !== outliersKey) changeAuto(true);
    firstOutliers.current = outliersKey;
    placeMarks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outliersKey, asLine]);

  const closesKey = JSON.stringify(props.closes.map((m) => [m.id, m.time, m.profit]));
  useEffect(() => {
    markCloses();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [closesKey]);
  useEffect(() => {
    setCloseTip((old) => (old && closeGroups.some((g) => g.key === old.id) ? old : null));
    setChosenClose((old) => (old && closeGroups.some((g) => g.key === old) ? old : null));
  }, [closeGroups]);
  useEffect(() => {
    setCloseTip(null); setChosenClose(null);
    // The mouse may not move when the chart changes (ticker window, keys), so what was under it is forgotten here
    setLineTip(null);
    latest.current.onHover(null);
    box.current!.style.cursor = '';
  }, [key]);
  /** The economic periods, at the bars' places */
  const shadeEconomy = () => {
    const kinds: EconomyKind[] = ['recession', 'hike', 'cut', 'rising', 'flat', 'falling'];
    economyShades.current?.set(shadesOf(latest.current.economy ?? [], barPlaces.current.times), Object.fromEntries(kinds.map((k) => [k, css(`economy.${k}`)])));
  };
  useEffect(shadeEconomy, [props.economy, styles, theme]); // eslint-disable-line react-hooks/exhaustive-deps
  const keptKey = props.keptCloses.join();
  useEffect(() => { markCloses(); /* kept ones are bigger */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenClose, keptKey, props.showCloses, styles]);

  // The average closing price of the marker under the mouse, and of the kept ones: a ray from the marker
  const tipped = closeTip ? closeGroups.find((g) => g.key === closeTip.id) : undefined;
  const tipBox = useRef<HTMLDivElement>(null);
  // Its size is only known once it is there
  useLayoutEffect(() => {
    const [el, area] = [tipBox.current, box.current];
    if (!el || !area || !closeTip || !tipped) return;
    const { left, top } = placeTip({ x: closeTip.x, y: closeTip.y }, { width: el.offsetWidth, height: el.offsetHeight }, { width: area.clientWidth, height: area.clientHeight }, price.current?.priceToCoordinate(tipped.price) ?? null);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  });
  // The hint of a line or swing mark, placed by its size like the close marker's, so it never reaches beyond the chart
  const lineTipBox = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const [el, area] = [lineTipBox.current, box.current];
    if (!el || !area || !lineTip) return;
    const { left, top } = placeTip({ x: lineTip.x, y: lineTip.y }, { width: el.offsetWidth, height: el.offsetHeight }, { width: area.clientWidth, height: area.clientHeight }, null);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
  });
  const keptGroups = closeGroups.filter((g) => g.members.some((m) => props.keptCloses.includes(m.id)));
  useEffect(() => { latest.current.onCloseCount(closeGroups.length + keptGroups.length); }, [closeGroups.length, keptGroups.length]);
  const closeLines = useMemo(() => {
    if (!props.showCloses) return [];
    const kept = keptGroups;
    return [...kept, ...(tipped && !kept.includes(tipped) ? [tipped] : [])].map((g): LayerItem => ({
      key: CLOSE_PREFIX + g.key, type: 'hray', points: [{ time: g.time, price: g.price }], draggable: false, axis: true,
      text: props.closeLabels.units ? units(g) : undefined,
      style: { ...defaultStyle('hray'), ...elementStyle(styles, `${g.side}.closeRay${isStopped(g) ? '.stopped' : ''}`), textV: 'middle', textH: 'center', textSize: 12 },
    }));
  }, [closeGroups, keptKey, tipped, props.closeLabels.units, props.showCloses, styles]); // eslint-disable-line react-hooks/exhaustive-deps
  // The newest bar is still running, so they only change with a new one
  const bars = candles.current;
  const barsKey = bars.length ? [bars.length, bars[0].time, bars[0].close, bars[bars.length - 1].time, bars[bars.length - 2]?.close].join() : '';
  const levels = useMemo(() => (asLine || !barsKey ? [] : findLevels(candles.current, log)), [barsKey, log, asLine]);
  // SPX's bars of this interval, for divergences from it (read again every minute: the newest swing can change)
  const [spxBars, setSpxBars] = useState<{ key: string; list: Candle[] } | null>(null);
  const spxKey = props.spxDivergence && !asLine ? `${interval}` : '';
  useEffect(() => {
    if (!spxKey) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const get = async () => {
      try {
        const list = await api<Candle[]>('GET', `/candles?symbol=SPX500&interval=${interval}&count=1000`);
        if (current) setSpxBars((old) => (old?.key === spxKey && old.list.length === list.length && old.list.at(-1)?.close === list.at(-1)?.close ? old : { key: spxKey, list }));
      } catch { /* none this time */ }
      if (current) timer = setTimeout(get, 60_000);
    };
    get();
    return () => { current = false; clearTimeout(timer); };
  }, [spxKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const divergences = useMemo(() => {
    if (!spxKey || spxBars?.key !== spxKey || !barsKey) return [];
    const list = candles.current;
    return spxDivergences(list, spxAligned(list, spxBars.list, INTERVALS[interval].seconds));
  }, [spxKey, spxBars, barsKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const levelKey = (v: (typeof levels)[number]) => `${LEVEL_PREFIX}${v.kind}:${v.shape}:${v.ahead}:${candles.current[v.from.index]?.time}:${v.from.price}`;
  const divergenceKey = (d: (typeof divergences)[number]) => `${LEVEL_PREFIX}spx:${d.kind}:${candles.current[d.from]?.time}:${candles.current[d.to]?.time}`;
  const foundKeys = [...levels.map(levelKey), ...divergences.map(divergenceKey)].join('\n');
  useEffect(() => { latest.current.onLevelKeys(foundKeys ? foundKeys.split('\n') : []); }, [foundKeys]);
  const hidden = props.hiddenLines;
  const restoring = !!props.restoringLevels;
  /** Shown as usual, or deleted and previewed */
  const wanted = (key: string) => (hidden?.has(key) ? restoring : !!props.showLevels);
  const asGhost = (i: LayerItem) => (hidden?.has(i.key) ? ghostOf(i) : i);
  const divergenceItems = useMemo(() => divergences.filter((d) => wanted(divergenceKey(d))).map((d): LayerItem => {
    const list = candles.current;
    const high = d.kind === 'bearish';
    // In log prices on a log chart, so that the gap looks the same everywhere
    const [f, back] = log ? [Math.log, Math.exp] : [(n: number) => n, (n: number) => n];
    const range = list.slice(Math.max(0, d.to - 20), d.to + 1);
    const gap = 1.5 * range.reduce((s, b) => s + f(b.high) - f(b.low), 0) / Math.max(1, range.length);
    const edge = (i: number) => (high ? f(list[i].high) + gap : f(list[i].low) - gap);
    let [a, b] = [edge(d.from), edge(d.to)];
    // Kept away from the bars between
    let worst = 0;
    for (let i = d.from + 1; i < d.to; i++) {
      const line = a + ((b - a) * (i - d.from)) / (d.to - d.from);
      const off = high ? f(list[i].high) + gap / 2 - line : line - (f(list[i].low) - gap / 2);
      worst = Math.max(worst, off);
    }
    if (worst) [a, b] = high ? [a + worst, b + worst] : [a - worst, b - worst];
    const digits = (n: number) => tiny(n.toFixed(shownDecimals(decimalsOf([n]), props.maxDecimals(symbol), [n])));
    const name = shownTicker(symbol);
    return {
      key: divergenceKey(d), type: 'path', draggable: false,
      points: [{ time: list[d.from].time, price: back(a) }, { time: list[d.to].time, price: back(b) }],
      style: { ...defaultStyle('path'), ...elementStyle(styles, 'levels.spx') },
      tip: [
        high ? 'Bearish divergence from SPX' : 'Bullish divergence from SPX',
        high
          ? `SPX made a higher high (${bold(digits(d.spx[0]))} to ${bold(digits(d.spx[1]))}), ${name} a lower high (${bold(digits(d.closes[0]))} to ${bold(digits(d.closes[1]))})`
          : `SPX made a lower low (${bold(digits(d.spx[0]))} to ${bold(digits(d.spx[1]))}), ${name} a higher low (${bold(digits(d.closes[0]))} to ${bold(digits(d.closes[1]))})`,
        FOUND_HINT,
      ],
    };
  }).map(asGhost), [divergences, props.showLevels, styles, log, symbol, hidden, restoring]); // eslint-disable-line react-hooks/exhaustive-deps
  const levelItems = useMemo(() => levels.filter((v) => wanted(levelKey(v))).map((v): LayerItem => {
    const time = (index: number) => candles.current[index].time;
    const flat = v.shape === 'horizontal';
    const type = !v.ahead ? 'trend' : flat ? 'hray' : 'ray';
    return {
      key: levelKey(v), type, draggable: false,
      points: type === 'hray' ? [{ time: time(v.from.index), price: v.from.price }] : [{ time: time(v.from.index), price: v.from.price }, { time: time(v.to.index), price: v.to.price }],
      style: { ...defaultStyle(type), ...elementStyle(styles, v.ahead ? 'levels.ahead' : 'levels') },
      tip: [`${v.kind === 'support' ? 'Support' : 'Resistance'}, ${v.shape}${v.ahead ? ', projected' : ''} · ${v.touches} touches`, ...(v.fan?.length ? ['Its other rays show while the mouse is on it'] : []), FOUND_HINT],
    };
  }).map(asGhost), [levels, props.showLevels, styles, hidden, restoring]); // eslint-disable-line react-hooks/exhaustive-deps
  // While a diagonal level (or a line of its fan) is under the mouse, the other lines of its fan (the user's wish, 2026-12-19)
  const tipKey = lineTip?.key ?? '';
  const fanOf = tipKey.startsWith(FAN_PREFIX) ? fanParent(tipKey) : tipKey.startsWith(LEVEL_PREFIX) ? tipKey : '';
  const fanItems = useMemo(() => {
    const level = fanOf ? levels.find((v) => levelKey(v) === fanOf && !hidden?.has(fanOf)) : undefined;
    if (!level?.fan || !props.showLevels) return [];
    const time = (index: number) => candles.current[index].time;
    const name = level.kind === 'support' ? 'Support' : 'Resistance';
    return level.fan.map((f, i): LayerItem => ({
      key: `${FAN_PREFIX}${fanOf}#${i}`, type: 'ray', draggable: false, noScale: true,
      points: [{ time: time(f.from.index), price: f.from.price }, { time: time(f.to.index), price: f.to.price }],
      style: { ...defaultStyle('ray'), ...elementStyle(styles, 'levels.fan') },
      tip: [`${name} fan: another of its rays`],
    }));
  }, [fanOf, levels, props.showLevels, styles, hidden]); // eslint-disable-line react-hooks/exhaustive-deps
  const levelSelected = selected?.startsWith(LEVEL_PREFIX) ? selected : null;
  useEffect(() => { levelLayer.current!.setItems([...fanItems, ...levelItems, ...divergenceItems], levelSelected); }, [fanItems, levelItems, divergenceItems, levelSelected]);
  useEffect(() => {
    if (dragging.current) return;
    // Of the rays of closed positions the kept ones, not the one that is only under the mouse
    const kept = new Set(keptGroups.map((g) => CLOSE_PREFIX + g.key));
    scaled.current = [...items.filter((i) => !i.noScale), ...closeLines.filter((i) => kept.has(i.key)), ...levelItems.filter((i) => !i.noScale)];
    // Fits the scale again
    price.current?.applyOptions({});
  }, [items, closeLines, levelItems, drops]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { layer.current!.setItems(items, selected); }, [items, selected]);
  const alarmedLines = (props.alarmedLines ?? []).join();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { studies.current?.mark(selected, props.alarmedLines ?? []); }, [selected, alarmedLines, indicatorKey]);
  useEffect(() => { closeLayer.current!.setItems(closeLines, null); }, [closeLines]);
  // Nor does it when the line under it goes: deleted, closed, hidden
  useEffect(() => { setLineTip((old) => (old && (old.key.startsWith(SWING_PREFIX) || old.key.startsWith(FAN_PREFIX) || [...items, ...closeLines, ...levelItems].some((i) => i.key === old.key)) ? old : null)); }, [items, closeLines, levelItems]);


  useEffect(() => {
    chart.current!.applyOptions(tool === 'cursor' ? PANNING_ON : PANNING_OFF);
    clearPlaced();
    resumePath();
    // A finished measure stays when the tool goes back to the cursor
    if (tool !== 'cursor' || !measuring.current?.done) clearMeasure();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tool]);

  useEffect(() => {
    const [on, off] = [{ lastValueVisible: priceLabel, priceLineVisible: priceLabel }, { lastValueVisible: false, priceLineVisible: false }];
    price.current!.applyOptions(asLine || heikin ? off : on);
    closeLine.current!.applyOptions(asLine || heikin ? on : off);
  }, [priceLabel, asLine, heikin]);
  useEffect(() => {
    chart.current!.priceScale('right').applyOptions({ mode: log ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal });
    if (!compared.current.length) return;
    arrangeCompared();
    fillCompared();
    setShownVersion((v) => v + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [log]);

  // Mouse: place new drawings, or select and drag existing ones
  useEffect(() => {
    const el = box.current!;
    /** Where the mouse is over the prices */
    let over: number | null = null;
    let drag: { hit: Hit; from: Point; x: number; y: number; moved: boolean; points: Point[]; copy?: boolean } | null = null;
    /** What an arrow key is moving: saved once it is let go, as a drag */
    let nudge: { item: LayerItem; points: Point[] } | null = null;
    /** The arrow keys only move what is selected while the last click was in the chart: they scroll a list that was clicked since */
    let clickedHere = false;

    const finish = (points: Point[], bars?: number[][], source?: PatternSource) => {
      clearPlaced();
      latest.current.onDraw(points, bars, source);
    };
    /** The nearest open, high, low or close of the bar at the mouse */
    const snap = (x: number, y: number, point: Point | null): Point | null => {
      const at = chart.current?.timeScale().coordinateToLogical(x) ?? null;
      const bar = at === null ? undefined : drawn.current[Math.round(at)];
      if (!bar) return point;
      const prices = latest.current.line ? [bar.close] : [bar.open, bar.high, bar.low, bar.close];
      const away = (p: number) => Math.abs((price.current?.priceToCoordinate(p) ?? Infinity) - y);
      return { time: bar.time, price: prices.reduce((best, p) => (away(p) < away(best) ? p : best)) };
    };
    /** Where the mouse is; with Ctrl it snaps to the bars, as on TradingView */
    const pointAt = (e: PointerEvent, x: number, y: number) => {
      const point = layer.current!.toPoint(x, y);
      return e.ctrlKey || e.metaKey ? snap(x, y, point) : point;
    };
    const preview = (type: Shape['type'], to: Point, style: Style): Shape => (type === 'triangle' && placed.current.length === 1
      ? { type, points: layer.current!.triangle([placed.current[0], to]), style } : previewShape(type, placed.current, to, style));
    /** The third step of a bars pattern: the copied bars, starting at the mouse */
    const patternAt = (at: Point): Shape | null => {
      const bars = makePattern(candles.current, placed.current[0].time, placed.current[1].time);
      const { style } = latest.current;
      return bars.length ? { type: 'bars', points: barsPlaced(at, layer.current!.later(at, Math.max(1, bars.length - 1)), bars, style), bars, style } : null;
    };
    const near = (p: Point | undefined, x: number, y: number, distance: number) => {
      const at = p && layer.current!.toScreen(p);
      return !!at && Math.hypot(at[0] - x, at[1] - y) <= distance;
    };

    const locate = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      const x = e.clientX - r.left;
      const y = e.clientY - r.top;
      const inside = !!chart.current && x >= 0 && y >= 0 && x < chart.current.timeScale().width() && y < chart.current.panes()[0].getHeight();
      return { x, y, inside };
    };

    const down = (e: PointerEvent) => {
      const { x, y, inside } = locate(e);
      const l = layer.current;
      if (e.button !== 0 || !inside || !l) return;
      // Take over what was typed in a field first: selecting something else removes the field
      if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur();
      const { tool, onSelect, onNotice } = latest.current;
      const point = tool === 'cursor' ? l.toPoint(x, y) : pointAt(e, x, y);
      if (measuring.current && !measuring.current.done) {
        if (!point) return;
        l.setMeasure(measureOf(measuring.current.from, point));
        measuring.current.done = true;
        if (tool === 'cursor') chart.current!.applyOptions(PANNING_ON); else latest.current.onMeasured();
        return;
      }
      if (measuring.current) clearMeasure();
      // Shift also keeps a triangle symmetrical
      const corner = tool === 'cursor' && e.shiftKey ? l.itemAt(x, y) : null;
      if (tool === 'measure' || (tool === 'cursor' && e.shiftKey && !(corner?.item.type === 'triangle' && corner.handle >= 0))) {
        if (!point) return;
        onSelect(null);
        measuring.current = { from: point, done: false };
        chart.current!.applyOptions(PANNING_OFF);
        return;
      }
      if (tool === 'cursor') {
        const hit = l.itemAt(x, y);
        // A deleted line shown faintly: a click brings it back
        const ghost = hit?.item.ghost ? hit : levelLayer.current?.itemAt(x, y);
        if (ghost?.item.ghost) { latest.current.onRestore(ghost.item.key); return; }
        const ray = hit ? null : closeLayer.current?.itemAt(x, y);
        if (ray) {
          const g = groupsRef.current.find((x) => CLOSE_PREFIX + x.key === ray.item.key);
          if (g && isKept(g)) latest.current.onKeepClose(ids(g), false);
          return;
        }
        // Support, resistance and SPX divergences: selected, so that Delete takes them off the chart
        const found = hit || ray ? null : levelLayer.current?.itemAt(x, y);
        if (found) {
          // A line of a fan selects its level
          onSelect(found.item.key.startsWith(FAN_PREFIX) ? fanParent(found.item.key) : found.item.key);
          return;
        }
        // Else a line of an indicator over the bars, for an alarm on it
        const logical = hit ? null : chart.current?.timeScale().coordinateToLogical(x);
        onSelect(hit?.item.key ?? (logical === null || logical === undefined ? null : studies.current?.lineAt(logical, y) ?? null));
        if (hit?.item.draggable && point) {
          drag = { hit, from: point, x, y, moved: false, points: hit.item.points };
          chart.current!.applyOptions(PANNING_OFF);
        }
        return;
      }
      if (!point) return;
      if (!isDrawing(tool)) { finish([point]); return; }
      const points = placed.current;
      // Clicking the last point of a path again ends it. Otherwise a second click in the same place is a slip.
      if (tool === 'path' && near(points.at(-1), x, y, 8)) {
        if (points.length > 1) finish(points);
        return;
      }
      if (near(points.at(-1), x, y, 3) && !(tool === 'bars' && points.length === 2)) return;
      if (tool === 'bars' && points.length === 2) {
        const pattern = patternAt(point)!;
        const [from, to] = [Math.min(points[0].time, points[1].time), Math.max(points[0].time, points[1].time)];
        const copied = candles.current.filter((c) => c.time >= from && c.time <= to).slice(0, pattern.bars!.length);
        finish(pattern.points, pattern.bars, { symbol: latest.current.symbol, interval: latest.current.interval, from: copied[0].time, to: copied.at(-1)!.time });
        return;
      }
      placed.current = [...points, point];
      if (tool === 'bars' && placed.current.length === 2 && !patternAt(point)) {
        onNotice('There are no bars in that range. Click the first bar again.');
        clearPlaced();
        return;
      }
      if (placed.current.length === CLICKS[tool] || placed.current.length === MAX_PATH_POINTS) finish(tool === 'triangle' ? l.triangle(placed.current) : placed.current);
    };

    const move = (e: PointerEvent) => {
      const { x, y, inside } = locate(e);
      over = inside && el.contains(e.target as Node) ? x : null;
      const l = layer.current;
      if (!l) return;
      const { tool, style, onMove } = latest.current;
      if (measuring.current && !measuring.current.done) {
        const to = inside ? l.toPoint(x, y) : null;
        setLineTip(null);
        if (to) l.setMeasure(measureOf(measuring.current.from, to));
      } else if (drag) {
        setLineTip(null);
        const { item, handle } = drag.hit;
        // A whole shape keeps its form, so it has no single point that could snap
        const single = handle >= 0 || !!item.level;
        const to = inside ? (single ? pointAt(e, x, y) : l.toPoint(x, y)) : null;
        if (!to || (!drag.moved && Math.hypot(x - drag.x, y - drag.y) < 3)) return;
        drag.moved = true;
        dragging.current = true;
        drag.points = l.move(item.points, handle, item.level && (e.ctrlKey || e.metaKey) ? item.points[0] : drag.from, to, item);
        // A whole drawing dragged with Ctrl is copied (lines of orders and alarms aren't drawings: there Ctrl does as before)
        drag.copy = !item.level && handle < 0 && (e.ctrlKey || e.metaKey);
        if (item.type === 'triangle' && handle >= 0 && e.shiftKey) drag.points = l.symmetrical(drag.points, handle);
        onMove(drag.hit.item.key, drag.points, false);
        // The price label shows the dragged ray's price, not the mouse's (the user's wish, 2026-12-19): after the library's own
        // handling of this move, which puts the crosshair at the mouse; also for drawings of one point (horizontal line and ray)
        const at = handle >= 0 ? drag.points[handle] : drag.points.length === 1 ? drag.points[0] : null;
        const time = chart.current?.timeScale().coordinateToTime(x) ?? null;
        if (at && time !== null) requestAnimationFrame(() => { if (drag && price.current) chart.current?.setCrosshairPosition(at.price, time, price.current); });
      } else if (placed.current.length && isDrawing(tool)) {
        setLineTip(null);
        const to = inside ? pointAt(e, x, y) : null;
        if (to) l.setPreview(tool === 'bars' && placed.current.length === 2 ? patternAt(to) : preview(tool, to, (tool === 'path' && latest.current.continued?.style) || style));
      } else if (tool === 'cursor') {
        // Not under the buttons that lie over the chart
        // A swing marker's hint comes before all others (the user's wish, 2026-12-18)
        const logical = over !== null ? chart.current?.timeScale().coordinateToLogical(x) : null;
        const swing = logical != null ? swingsLayer.current?.markAt(Math.round(logical), y) ?? null : null;
        if (swing) {
          setLineTip({ key: `${SWING_PREFIX}${swing.index}`, lines: swing.lines, x, y, icon: { path: swing.path, color: swing.color } });
          latest.current.onHover(null);
          el.style.cursor = '';
          return;
        }
        const hit = over !== null ? l.itemAt(x, y) ?? closeLayer.current?.itemAt(x, y) ?? levelLayer.current?.itemAt(x, y) ?? null : null;
        const lines = hit?.item.tip ?? (hit?.item.key.startsWith(CLOSE_PREFIX) ? closeTipLines(hit.item.key.slice(CLOSE_PREFIX.length)) : undefined);
        setLineTip(hit && lines ? { key: hit.item.key, lines, x, y } : null);
        latest.current.onHover(hit?.item.key ?? null);
        el.style.cursor = hit ? (!hit.item.draggable ? 'pointer' : hit.item.level ? 'ns-resize' : 'grab') : '';
      }
    };

    const up = () => {
      syncAuto();
      if (!drag) return;
      const { hit, moved, points, copy } = drag;
      drag = null;
      chart.current?.applyOptions(PANNING_ON);
      dragging.current = false;
      if (!moved) return;
      latest.current.onMove(hit.item.key, points, true, copy);
      setDrops((n) => n + 1);
    };

    const endNudge = () => {
      if (!nudge) return;
      const { item, points } = nudge;
      nudge = null;
      dragging.current = false;
      latest.current.onMove(item.key, points, true);
      setDrops((n) => n + 1);
    };
    const letGo = (e: KeyboardEvent) => { if (e.key.startsWith('Arrow')) endNudge(); };
    const pressed = (e: PointerEvent) => {
      endNudge();
      clickedHere = el.contains(e.target as Node);
    };
    /** Whether the key moved the selected line or drawing */
    const moveByKey = (e: KeyboardEvent): boolean => {
      const { selected, items, tool, onMove } = latest.current;
      if (!e.key.startsWith('Arrow')) {
        if (!['Shift', 'Control'].includes(e.key)) endNudge();
        return false;
      }
      if (e.altKey || e.metaKey || !selected || tool !== 'cursor' || drag || !clickedHere) return false;
      if (document.querySelector('dialog[open]') || (e.target as HTMLElement).closest('input, select, textarea, [contenteditable], [role="separator"]')) return false;
      if (nudge && nudge.item.key !== selected) endNudge();
      // While it is held, the line can have given way to its ticket's
      const item = nudge?.item ?? items.find((i) => i.key === selected);
      if (!item?.draggable) return false;
      const from = nudge?.points ?? item.points;
      const by = e.shiftKey ? 10 : 1;
      let points: Point[];
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        // The lines of orders and alarms begin when those were made
        if (item.level) return false;
        points = from.map((p) => layer.current!.later(p, e.key === 'ArrowRight' ? by : -by));
      } else {
        if (item.type === 'vline') return false;
        const first = from[0].price;
        const y = price.current?.priceToCoordinate(first) ?? null;
        const above = y === null ? null : price.current!.coordinateToPrice(y - 1);
        if (above === null) return false;
        const next = nudged(first, e.key === 'ArrowUp', Math.abs(above - first), exactMove.current, { fine: e.ctrlKey, fast: e.shiftKey });
        points = from.map((p, n) => ({ ...p, price: n ? p.price + next - first : next }));
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      nudge = { item, points };
      dragging.current = true;
      setLineTip(null);
      onMove(item.key, points, false);
      return true;
    };

    /** Dragging the price axis turns automatic scaling off, double-clicking it turns it on again */
    const syncAuto = () => setTimeout(showAuto, 0);
    const onKey = (e: KeyboardEvent) => {
      if (moveByKey(e)) return;
      if (e.key === 'Escape') clearMeasure();
      const id = chosenRef.current;
      if (id && !(e.target as HTMLElement).closest('input, select, textarea')) {
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault(); e.stopImmediatePropagation();
          const g = groupsRef.current.find((x) => x.key === id);
          setChosenClose(null); setCloseTip(null);
          // With Shift also every older one of the ticker, long or short, even those from before the oldest bar
          const until = g ? Math.max(...g.members.map((m) => m.time)) : 0;
          if (g) latest.current.onRemoveClose(e.shiftKey ? [...new Set([...ids(g), ...latest.current.closes.filter((m) => m.time <= until).map((m) => m.id)])] : ids(g));
          return;
        }
      }
      if (e.key === 'Delete' && over !== null && !latest.current.selected && latest.current.tool === 'cursor' && !(e.target as HTMLElement).closest('input, select, textarea, [contenteditable]')) {
        e.preventDefault();
        leaveOut(over);
        return;
      }
      if (e.key !== 'Enter' || latest.current.tool !== 'path' || placed.current.length < 2 || (e.target as HTMLElement).closest('input, select, textarea')) return;
      e.preventDefault(); // the tool button may still have the focus
      finish(placed.current);
    };

    el.addEventListener('pointerdown', down, true);
    const dblclick = (e: MouseEvent) => {
      syncAuto();
      const { x, y, inside } = locate(e as PointerEvent);
      const hit = inside && latest.current.tool === 'cursor' ? layer.current?.itemAt(x, y) : null;
      if (!hit) return;
      // What it says may no longer be true
      setLineTip(null);
      latest.current.onItemDoubleClick?.(hit.item.key);
    };
    el.addEventListener('dblclick', dblclick);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', letGo, true);
    window.addEventListener('pointerdown', pressed, true);
    window.addEventListener('blur', endNudge);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      el.removeEventListener('pointerdown', down, true);
      el.removeEventListener('dblclick', dblclick);
      endNudge();
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('keyup', letGo, true);
      window.removeEventListener('pointerdown', pressed, true);
      window.removeEventListener('blur', endNudge);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, []);

  // What the bar under the mouse did, or the newest one
  const at = pointed !== null && pointed < candles.current.length ? pointed : candles.current.length - 1;
  const bar = candles.current[at];
  // Each value by its own size, as bars on both sides of 10 can be in view. The change has the decimals of its close.
  const most = props.maxDecimals(symbol);
  const exact = Math.round(-Math.log10(exactMove.current));
  const fixed = (n: number, of = n) => tiny(n.toFixed(shownDecimals(exact, most, [of])));
  const changeOf = (list: Candle[], i: number) => {
    if (!list[i] || !list[i - 1]) return null;
    const [close, from] = [list[i].close, list[i - 1].close];
    const n = close - from;
    const amount = fixed(Math.abs(n), close);
    // Without a sign when no shown decimal changed, as in the tables
    const sign = Number(amount) === 0 ? '' : n > 0 ? '+' : '−';
    return { up: n >= 0, amount: `${sign}${amount}`, percent: from ? `${n >= 0 ? '+' : '−'}${Math.abs((n / Math.abs(from)) * 100).toFixed(2)}%` : '' };
  };
  const athOf = (list: Candle[], i: number) => {
    const below = list[i] && tops.current[i] > 0 ? (list[i].close / tops.current[i] - 1) * 100 : null;
    return below === null ? '–' : below > -0.005 ? '0.00%' : `−${Math.abs(below).toFixed(2)}%`;
  };
  const change = changeOf(candles.current, at);
  /** The widest of every bar's texts keep their room, so that nothing moves with the mouse */
  const widest = useMemo(() => {
    const room = { high: '', low: '', amount: '', percent: '', ath: '' };
    const fit = (key: keyof typeof room, text: string) => { if (text.length > room[key].length) room[key] = text; };
    const list = candles.current;
    list.forEach((c, i) => {
      // A line has only its value
      fit('high', fixed(asLine ? c.close : c.high));
      if (asLine) return;
      fit('low', fixed(c.low));
      fit('ath', athOf(list, i));
    });
    list.forEach((_, i) => {
      const moved = changeOf(list, i);
      if (moved) { fit('amount', moved.amount); fit('percent', moved.percent); }
    });
    return room;
  }, [candles.current, tops.current, exact, most, asLine]);
  const sinceEdge = others.length > 0 && base.current.index >= 0 && bar;
  let edgeRoom = '';
  if (sinceEdge) {
    let [low, high] = [Infinity, -Infinity];
    for (const c of candles.current) [low, high] = [Math.min(low, c.close), Math.max(high, c.close)];
    edgeRoom = [low, high].map((n) => asPercent(n / base.current.price - 1)).reduce((a, b) => (b.length > a.length ? b : a));
  }
  /** Digits are equally wide, so zeros in place of them and of a hyphen take the room */
  const slot = (text: string, room: string) => <span className="slot" data-room={room.replace(/[\d-]/g, '0')}><span>{text}</span></span>;
  const studied = hovered === null ? [] : studies.current?.valuesAt(hovered) ?? [];
  const legend = bar && (
    <div className="legend" role="group" aria-label="Prices of the bar">
      <div className="values">
        {asLine ? <span>{slot(fixed(bar.close), widest.high)}</span> : (['high', 'low'] as const).map((k) => <span key={k}><i>{k[0].toUpperCase()}</i>{slot(fixed(bar[k]), widest[k])}</span>)}
        {widest.amount && (
          <span className={change ? (change.up ? 'up' : 'down') : undefined}>
            {slot(change ? `${change.amount}${change.percent ? ` (${change.percent})` : ''}` : '–', `${widest.amount}${widest.percent ? ` (${widest.percent})` : ''}`)}
          </span>
        )}
        {!asLine && <span><i>from ATH</i>{slot(athOf(candles.current, at), widest.ath)}</span>}
        {props.ext != null && <span className={tone(shownPercent(props.ext)) || undefined} title="Ext: change since the close, in extended hours"><i>Ext</i>{slot(signed(props.ext, '%', PERCENT_DECIMALS), '+000.0%')}</span>}
        {sinceEdge && <span><i>since the left edge</i>{slot(asPercent(bar.close / base.current.price - 1), edgeRoom)}</span>}
      </div>
      {/* Below a line whose height doesn't change with the bar, and with the buttons first, so that those don't move away from the mouse */}
      {compared.current.map((x, i) => {
        const n = x.values[at];
        const own = log ? x.closes[at] : null;
        const name = shownTicker(x.symbol);
        const hidden = props.hiddenCompare.includes(x.symbol);
        const eyeTitle = `${hidden ? 'Show' : 'Hide'} the line of ${name}`;
        return (
          <div key={x.symbol} className="compared" style={{ color: resolveColor(styleOf(`compare.${(i % 6) + 1}`).color, theme) }} title={x.problem}>
            <button className="plain" aria-label={eyeTitle} title={eyeTitle} onClick={() => props.onHideCompared(x.symbol, !hidden)}><EyeIcon shut={hidden} /></button>
            <button className="plain" aria-label={`Stop comparing with ${name}`} title={`Stop comparing with ${name}`} onClick={() => props.onUncompare(x.symbol)}>✕</button>
            <span className={hidden ? 'hidden-line' : ''}>{name}{hidden ? '' : `${own === null || own === undefined ? '' : ` ${own.toFixed(x.decimals)}`} ${x.problem ? 'no prices' : n === null || n === undefined ? '…' : asPercent(n - 1)}`}</span>
          </div>
        );
      })}
      {/* Last, as it's only there with the mouse */}
      {hovered !== null && !!studied.length && (
        <div className="studied">
          {studied.map((v) => <span key={v.name}><i>{v.name}</i>{slot(v.text, v.room)}</span>)}
        </div>
      )}
    </div>
  );

  return (
    <>
      <div ref={box} className={`chart ${tool === 'cursor' ? '' : 'drawing'}`} style={axesWidth ? { right: axesWidth } : undefined} data-testid="chart" />
      {!!axes.length && (
        <CompareAxes axes={axes} mouseY={mouseY}
          factorOf={(symbol) => stretches.current.get(symbol) ?? 1} onStretch={stretch}
          colorOf={(name) => resolveColor(styleOf(`compare.${(compared.current.findIndex((x) => x.symbol === name) % 6) + 1}`).color, theme)}
          priceAt={(name, y) => compared.current.find((x) => x.symbol === name)?.series.coordinateToPrice(y) ?? null} />
      )}
      {legend}
      <div ref={scaleButtons} className={`scale ${covering ? 'covering' : ''}`} style={axesWidth ? { right: axesWidth + 3 } : undefined} role="group" aria-label="Scales">
        {askingDate && (
          <form className="go-to" onSubmit={(e) => { e.preventDefault(); toDate(String(new FormData(e.currentTarget).get('date'))); }}>
            <input name="date" autoFocus required type={INTERVALS[interval].seconds >= 86400 ? 'date' : 'datetime-local'} aria-label="Date to scroll to" onKeyDown={(e) => { if (e.key === 'Escape') setAskingDate(false); }} />
            <button>Go</button>
          </form>
        )}
        <button title="Scroll to the beginning" aria-label="Scroll to the beginning" onClick={() => scrollTo(() => -5)}>⇤</button>
        <button title="Scroll to a date" aria-label="Scroll to a date" aria-expanded={askingDate} onClick={() => setAskingDate(!askingDate)}>
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" aria-hidden="true"><path d="M1.5 2.5h9v8h-9zM1.5 5h9M4 1v2.5M8 1v2.5" /></svg>
        </button>
        <button title="Scroll to the end" aria-label="Scroll to the end" onClick={() => scrollTo((width, bars) => bars + Math.min(25, width / 6) - width)}>⇥</button>
        <button className="adj" disabled={!canAdjust} aria-label={adjusted && canAdjust ? 'Adjusted for dividends' : 'As traded'} onClick={() => props.onAdjusted(!adjusted)}
          title={!canAdjust ? 'TRD: prices as they were traded. Only shares and funds can be adjusted for dividends.' : adjusted ? 'ADJ: older prices are lower by the dividends paid since. Click for TRD, the prices as they were traded.' : 'TRD: prices as they were traded. Click for ADJ, where older prices are lower by the dividends paid since.'}>{adjusted && canAdjust ? 'ADJ' : 'TRD'}</button>
        <button aria-pressed={auto} title="Auto scale (fit the price axis to the data)" aria-label="Auto scale" onClick={() => changeAuto(!auto)}>A</button>
        <button aria-pressed={log} title="Logarithmic scale" aria-label="Logarithmic scale" onClick={() => props.onLog(!log)}>L</button>
      </div>
      {marks.map((m) => (
        <button key={`${m.side}:${m.bars[0].time}`} className="outlier" style={{ left: m.x - MARK_SIZE / 2, top: m.y }} aria-label={`Count ${m.bars.length === 1 ? 'the point' : `${m.bars.length} points`} in the auto scale again`}
          title={`Left out of the auto scale:\n${m.bars.map(({ time, outlier }) => `${INTERVALS[interval].seconds >= 86400 ? new Date(time * 1000).toLocaleDateString('en-GB', { dateStyle: 'medium', timeZone: 'UTC' }) : new Date(time * 1000).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}: ${bold(outlier.price.toFixed(priceFormat.current.precision))}`).join('\n')}\nClick to count ${m.bars.length === 1 ? 'it' : 'them'} again`}
          onClick={(e) => { e.currentTarget.blur(); props.onOutliers(m.bars.map((b) => b.outlier), false); }}>
          {m.bars.length > 1 ? m.bars.length : ''}{m.side === 'high' ? '↑' : '↓'}
        </button>
      ))}
      {lower.length === paneTops.tops.length && lower.map((id, i) => {
        const name = INDICATORS.find((x) => x.key === id)!.name;
        return (
          <div key={id} className="pane-buttons" style={{ top: paneTops.tops[i] + 3, right: paneTops.right + 4 }} role="group" aria-label={name}>
            <button disabled={i === 0} aria-label={`Move ${name} up`} title={`Move ${name} up`} onClick={(e) => { e.currentTarget.blur(); props.onMoveLower(id, -1); }}>↑</button>
            <button disabled={i === lower.length - 1} aria-label={`Move ${name} down`} title={`Move ${name} down`} onClick={(e) => { e.currentTarget.blur(); props.onMoveLower(id, 1); }}>↓</button>
            <button aria-label={`Hide ${name}`} title={`Hide ${name}`} onClick={() => props.onCloseLower(id)}>✕</button>
          </div>
        );
      })}
      {props.below && !lower.length && paneTops.tops.length === 1 && (() => {
        const name = BELOW_CHARTS.find((x) => x.key === props.below)!.name;
        return (
          <>
          {props.below === 'valuation' && props.belowData?.valuation?.kind === 'figures' && (
            <div className="valuation-pick" style={{ top: paneTops.tops[0] + 3, right: paneTops.right + 30 }} role="group" aria-label="Valuation measure">
              {(['Value', 'Growth'] as const).map((group) => (
                <span key={group}>
                  <i>{group}</i>
                  {VALUATION_VIEWS.filter((v) => v.group === group).map((v) => (
                    <button key={v.key} aria-pressed={props.valuationView === v.key} title={v.hint} onClick={(e) => { e.currentTarget.blur(); props.onValuationView(v.key); }}>{v.name}</button>
                  ))}
                </span>
              ))}
            </div>
          )}
          <div className="pane-buttons" style={{ top: paneTops.tops[0] + 3, right: paneTops.right + 4 }} role="group" aria-label={name}>
            <button aria-label={`Hide ${name}`} title={`Hide ${name}: the indicators come back below the chart`} onClick={() => props.onCloseBelow?.()}>✕</button>
          </div>
          </>
        );
      })()}
      {!!props.hiddenGroups?.length && (
        <button className="plain hidden-groups" style={{ top: 3, right: paneTops.right + 4 }} aria-label="Show the hidden drawing groups"
          title={`Hidden drawing groups on ${shownTicker(symbol)}\n${props.hiddenGroups.map((n) => bold(n)).join('\n')}\nClick to show them.`}
          onClick={(e) => { e.currentTarget.blur(); props.onShowGroups?.(); }}><EyeIcon shut /><span>{props.hiddenGroups.length}</span></button>
      )}
      {loading && <div className="empty">Loading {shownTicker(symbol)}…</div>}
      {lineTip && !(tipped && closeTip) && (
        <div ref={lineTipBox} className="close-tip" role="tooltip" aria-label="Details of the line">
          {lineTip.lines.map((t, i) => (
            <Fragment key={i}>
            {i > 0 && isActionLine(t) && !isActionLine(lineTip.lines[i - 1]) && <hr className="hint-sep" />}
            <div className={i === 0 ? 'title' : isActionLine(t) ? 'muted' : ''}>
              {i === 0 && lineTip.icon?.path && (
                <svg className="tip-icon" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                  <path d={lineTip.icon.path} fill="none" stroke={lineTip.icon.color} strokeWidth="1.6" strokeLinejoin="miter" strokeMiterlimit="10" />
                </svg>
              )}
              <HintText text={t} />
            </div>
            </Fragment>
          ))}
          {lineTip.key.startsWith(CLOSE_PREFIX) && <><hr className="hint-sep" /><div className="muted">Click to hide the ray</div></>}
        </div>
      )}
      {tipped && closeTip && (
        <div ref={tipBox} className="close-tip" role="tooltip" aria-label="Closed position">
          {tipped.members.length === 1 ? tipped.members[0].lines.map((t, i) => <div key={i} className={i === 0 ? 'title' : ''}><HintText text={t} /></div>) : (
            <>
              <div className="title">{tipped.members.length} positions closed · P/L {signed(tipped.profit, '$')}</div>
              <div>Average closing price <b>{tiny(tipped.price.toFixed(priceFormat.current.precision))}</b></div>
              {tipped.members.map((m) => <div key={m.id} className="muted"><HintText text={m.brief} /></div>)}
            </>
          )}
          <hr className="hint-sep" />
          <div className="muted">{chosenClose === tipped.key ? 'Delete removes the marker, Shift+Delete also all older ones' : tipped.members.some((m) => props.keptCloses.includes(m.id)) ? 'Click to hide its line' : 'Click to keep its line, then Delete removes it'}</div>
        </div>
      )}
    </>
  );
}
