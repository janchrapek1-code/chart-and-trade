'use client';

import { CandlestickSeries, createChart, LineSeries, PriceScaleMode, type AutoscaleInfo, type IChartApi, type ISeriesApi, type UTCTimestamp } from 'lightweight-charts';
import { useEffect, useRef, useState } from 'react';
import { assetOf } from '@/shared/assets';
import { heikinAshi, isWeekend } from '@/shared/bars';
import { elementStyle, type ChartStyles } from '@/shared/chartStyles';
import { shownDecimals, tiny } from '@/shared/decimals';
import { defaultStyle } from '@/shared/drawings';
import { isEconomic, isLine } from '@/shared/external';
import { averagePace, decimalsOf } from '@/shared/geometry';
import { higherOf, INDICATORS, isLower, SWITCHES, type IndicatorKey, type IndicatorSettings } from '@/shared/indicatorList';
import { candleTone } from '@/shared/indicators';
import { MINI_PARTS, miniShows } from '@/shared/miniCharts';
import { indicatorKey } from '@/shared/lineAlarms';
import { shownTicker } from '@/shared/names';
import { withDrawings } from '@/shared/scale';
import { INTERVALS, type AccountView, type Alarm, type Candle, type Drawing, type Interval, type MarketQuote } from '@/shared/types';
import { periodChange } from '@/shared/watchlist';
import { api } from './api';
import { AverageLayer } from './averageLayer';
import { DrawingLayer, type LayerItem } from './drawingLayer';
import { addIndicators, axisFormat, type Indicators } from './indicatorSeries';
import Logo from './Logo';
import { MARGIN_COLOR_FROM } from './nearLevels';
import { signed, tone, watchPrice } from './numbers';
import { CHART_COLORS, resolveColor, withOpacity, type Theme } from './theme';
import { useTickerTip } from './WatchColumns';

/** Bars in view, and the room after them for where the averages go */
const [SHOWN, AHEAD] = [120, 10];
/** Enough for the 200-bar average over the bars in view */
const COUNT = 400;
/** Bars are read again after this long; the price of the newest one comes with the quotes meanwhile */
const KEPT = 5 * 60_000;
/** Between two requests, as eToro allows 120 a minute for everything */
const PAUSE = 600;

const cache = new Map<string, { at: number; bars: Candle[] }>();
let queue: Promise<unknown> = Promise.resolve();
/** One after the other, and not for a chart that was scrolled away meanwhile. null = not read. */
function readBars(symbol: string, interval: Interval, wanted: () => boolean): Promise<Candle[] | null> {
  const key = `${symbol}|${interval}`;
  const next = queue.then(async () => {
    const have = cache.get(key);
    if (have && Date.now() - have.at < KEPT) return have.bars;
    if (!wanted()) return null;
    try {
      const bars = await api<Candle[]>('GET', `/candles?symbol=${encodeURIComponent(symbol)}&interval=${interval}&count=${COUNT}`);
      cache.set(key, { at: Date.now(), bars });
      return bars;
    } finally {
      await new Promise((r) => setTimeout(r, PAUSE));
    }
  });
  queue = next.catch(() => {});
  return next;
}

interface Shared {
  interval: Interval;
  /** The indicators that are on for all charts, and each ticker's pinned ones on this timeframe */
  indicators: IndicatorSettings;
  pins: Record<string, IndicatorKey[]>;
  overlays: boolean;
  heikin: boolean;
  styles: ChartStyles;
  theme: Theme;
  log: boolean;
  economicLog: boolean;
  alarms: Alarm[];
  account: AccountView | null;
  hiddenGroups: Record<string, string[]>;
  /** Lines that were deleted from the chart, as "symbol|key" */
  hiddenLines: string[];
  maxDecimals: (symbol: string) => number;
  /** Changes when drawings may have changed */
  version: number;
  chosen: Record<string, boolean> | undefined;
  quotes: Record<string, MarketQuote>;
  onOpen: (symbol: string) => void;
}

/** The lines of one ticker's alarms, drawings, positions and orders, as far as they are switched on */
function linesOf(symbol: string, drawings: Drawing[], p: Shared): LayerItem[] {
  const asset = assetOf(symbol);
  const on = (key: string) => miniShows(p.chosen, key);
  const gone = new Set(p.hiddenLines.filter((e) => assetOf(e.slice(0, e.indexOf('|'))) === asset).map((e) => e.slice(e.indexOf('|') + 1)));
  const level = (key: string, time: number, price: number, look: string): LayerItem => ({
    key, type: 'hray', level: true, points: [{ time, price }], draggable: false, axis: true, style: { ...defaultStyle('hline'), ...elementStyle(p.styles, look) },
  });
  const out: LayerItem[] = [];
  if (on('drawings')) {
    const hidden = new Set(p.hiddenGroups[asset] ?? []);
    const alarmed = new Set(p.alarms.flatMap((a) => (a.line?.drawing && !a.triggered ? [a.line.drawing] : [])));
    for (const d of drawings) {
      if (hidden.has(d.groupId) || INTERVALS[d.upTo].seconds < INTERVALS[p.interval].seconds) continue;
      out.push({ ...d, key: d.id, draggable: false, axis: false, ...(on('alarms') && alarmed.has(d.id) ? { style: { ...d.style, line: 'dashed' as const } } : {}) });
    }
  }
  const at = (date: string | undefined) => (Date.parse(date ?? '') || 0) / 1000;
  const levels = (kind: 'position' | 'order' | 'waiting', id: string, time: number, price: number, row: { side: string; stopLoss?: number; takeProfit?: number; addedMargin?: number }, own: boolean) => {
    if (on('takeProfit') && row.takeProfit !== undefined) out.push(level(`${kind}:takeProfit:${id}`, time, row.takeProfit, `${row.side}.${kind}.takeProfit`));
    const margin = (row.addedMargin ?? 0) > MARGIN_COLOR_FROM;
    if (on('stopLoss') && row.stopLoss !== undefined) out.push(level(`${kind}:stopLoss:${id}`, time, row.stopLoss, `${row.side}.${kind}.${margin ? 'marginStop' : 'stopLoss'}`));
    if (own) out.push(level(`${kind}:trigger:${id}`, time, price, `${row.side}.${kind}`));
  };
  for (const x of p.account?.positions ?? []) if (assetOf(x.symbol) === asset && !x.staking) levels('position', x.positionId, at(x.opened), x.openRate, x, on('positions'));
  // Their stop losses and take profits only with their own line
  if (on('orders')) for (const x of p.account?.orders ?? []) if (assetOf(x.symbol) === asset) levels('order', x.orderId, at(x.created), x.triggerRate, x, true);
  if (on('waiting')) for (const x of p.account?.waiting ?? []) if (assetOf(x.symbol) === asset) levels('waiting', x.id, at(x.created), x.triggerRate, x, true);
  if (on('alarms')) for (const a of p.alarms) if (assetOf(a.symbol) === asset && !a.triggered && !a.line) out.push(level(`alarm:${a.id}`, a.created / 1000, a.price, 'alarm'));
  return out.filter((i) => !gone.has(i.key));
}

/** The indicators over the bars that this ticker's chart has: those on for all and its own pinned ones, less those switched off here */
function indicatorsOf(symbol: string, p: Shared): { settings: IndicatorSettings; heikin: boolean } {
  const pinned = p.pins[`${assetOf(symbol)}|${p.interval}`] ?? [];
  const settings = { ...p.indicators };
  for (const key of SWITCHES) {
    settings[key] = !isLower(key) && p.overlays && (p.indicators[key] || pinned.includes(key)) && miniShows(p.chosen, key) && !(isLine(symbol) && key !== 'sma');
  }
  return { settings, heikin: !isLine(symbol) && (p.heikin || pinned.includes('heikin')) && miniShows(p.chosen, 'heikin') };
}

function MiniChart({ symbol, shared: p }: { symbol: string; shared: Shared }) {
  const tile = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [bars, setBars] = useState<Candle[] | null>(null);
  const [higher, setHigher] = useState<Candle[]>([]);
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [problem, setProblem] = useState('');
  const [again, setAgain] = useState(0);
  const tip = useTickerTip('above');
  const { settings, heikin } = indicatorsOf(symbol, p);
  const wantsHigher = settings.bbHigh || settings.smaHigh ? higherOf(p.interval)?.interval : undefined;

  useEffect(() => {
    const watch = new IntersectionObserver(([e]) => setNear(e.isIntersecting), { rootMargin: '150px' });
    watch.observe(tile.current!);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (!near) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      let wait = 60_000;
      try {
        const next = await readBars(symbol, p.interval, () => current);
        if (!current || !next) return;
        setBars(next);
        setProblem('');
        if (wantsHigher) {
          const more = await readBars(symbol, wantsHigher, () => current);
          if (current && more) setHigher(more);
        }
      } catch (e) {
        if (!current) return;
        setProblem((e as Error).message);
        wait = 30_000;
      }
      timer = setTimeout(load, wait);
    };
    load();
    return () => { current = false; clearTimeout(timer); };
  }, [near, symbol, p.interval, wantsHigher, again]);

  useEffect(() => {
    if (!near) return;
    let current = true;
    api<Drawing[]>('GET', `/drawings?symbol=${encodeURIComponent(assetOf(symbol))}`).then((d) => { if (current) setDrawings(d); }, () => {});
    return () => { current = false; };
  }, [near, symbol, p.version]);

  const items = linesOf(symbol, drawings, p);
  const itemsKey = JSON.stringify(items);
  const chartRef = useRef<{ layer: DrawingLayer; series: ISeriesApi<'Candlestick'>; line: ISeriesApi<'Line'> } | null>(null);
  const scaled = useRef<LayerItem[]>([]);
  scaled.current = items;
  const price = p.quotes[symbol]?.last;
  const drawn = near && !!bars?.length;

  // The chart itself, anew when what it is made of changes
  useEffect(() => {
    if (!drawn) return;
    const { theme, styles, interval } = p;
    const colors = CHART_COLORS[theme];
    const css = (key: string) => { const s = elementStyle(styles, key); return withOpacity(s.color, s.opacity, theme); };
    const asLine = isLine(symbol);
    const log = isEconomic(symbol) || asLine ? p.economicLog : p.log;
    const c: IChartApi = createChart(box.current!, {
      autoSize: true, handleScroll: false, handleScale: false,
      layout: { background: { color: colors.background }, textColor: colors.text, fontSize: 10, attributionLogo: false },
      grid: { vertLines: { color: css('grid') }, horzLines: { color: css('grid') } },
      crosshair: { vertLine: { visible: false, labelVisible: false }, horzLine: { visible: false, labelVisible: false } },
      rightPriceScale: { borderColor: colors.line, mode: log ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal },
      timeScale: { borderColor: colors.line },
    });
    const list = heikin ? heikinAshi(bars!) : bars!;
    const recent = bars!.slice(-200).flatMap((b) => [b.open, b.close]);
    const exact = decimalsOf(recent);
    const format = axisFormat(shownDecimals(exact, p.maxDecimals(symbol), recent));
    const rear = c.addSeries(LineSeries, { lastValueVisible: false, priceLineVisible: false, crosshairMarkerVisible: false, autoscaleInfoProvider: () => null });
    const series = c.addSeries(CandlestickSeries, { borderVisible: false, priceLineVisible: false, priceFormat: format });
    const line = c.addSeries(LineSeries, { priceLineVisible: false, lastValueVisible: asLine, lineVisible: asLine, color: css('line'), priceFormat: format });
    const averages = new AverageLayer();
    series.attachPrimitive(averages);
    const layer = new DrawingLayer();
    series.attachPrimitive(layer);
    rear.attachPrimitive(layer.behind());
    layer.setTheme(theme);
    const times = bars!.map((b) => b.time);
    const step = INTERVALS[interval].seconds;
    // Lines of the ticker count for the scale, as on the chart
    const fit = (original: () => AutoscaleInfo | null): AutoscaleInfo | null => {
      const info = original();
      const view = c.timeScale().getVisibleLogicalRange();
      if (!info?.priceRange || !view || !scaled.current.length) return info;
      const found = withDrawings({ low: info.priceRange.minValue, high: info.priceRange.maxValue }, scaled.current,
        { candles: bars!, weights: null, times, step, pace: { average: averagePace(times, step) }, from: view.from, to: view.to, log, usable: 0.8 });
      return { ...info, priceRange: { minValue: found.low, maxValue: found.high } };
    };
    for (const s of [series, line]) s.applyOptions({ autoscaleInfoProvider: fit });
    series.setData(list.map((b, i) => {
      const weekend = interval === 'OneDay' && isWeekend(b.time) ? 'weekend' : 'bar';
      const name = heikin ? (b.close >= b.open ? 'heikin.up' : 'heikin.down') : candleTone(b, bars![i - 1]);
      const color = asLine ? 'transparent' : css(weekend === 'weekend' ? `weekend.${name}` : heikin ? name : `bar.${name}`);
      return { ...b, time: b.time as UTCTimestamp, color, wickColor: color };
    }));
    line.setData(asLine ? bars!.map((b) => ({ time: b.time as UTCTimestamp, value: b.close })) : []);
    layer.setCandles(bars!, step);
    let studies: Indicators | null = null;
    studies = addIndicators(c, {
      settings, lower: [], small: true, valueLabels: false, saysValues: () => false, theme, styles, asLine, rear, averages,
      interval: () => interval,
      priceFormat: () => format,
      formatPrice: (n) => tiny(n.toFixed(shownDecimals(exact, p.maxDecimals(symbol), [n]))),
      precisionOf: (values) => shownDecimals(exact, p.maxDecimals(symbol), values),
      higher: () => higher,
      hours: (shown) => shown,
      below: null, belowData: () => null, valuationView: () => 'pe', fearGreed: () => null, coinVolume: () => null,
    });
    series.setSeriesOrder(c.panes()[0].getSeries().length - 1);
    studies.fill(bars!);
    studies.mark(null, miniShows(p.chosen, 'alarms') ? p.alarms.flatMap((a) => (a.line?.indicator && !a.triggered && a.line.interval === interval && assetOf(a.symbol) === assetOf(symbol) ? [indicatorKey(a.line.indicator)] : [])) : []);
    const fitTime = () => c.timeScale().setVisibleLogicalRange({ from: Math.max(-1, bars!.length - SHOWN), to: bars!.length + AHEAD });
    c.timeScale().subscribeSizeChange(fitTime);
    fitTime();
    chartRef.current = { layer, series, line };
    return () => {
      chartRef.current = null;
      c.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawn, bars, higher, JSON.stringify(settings), heikin, p.theme, p.styles, p.log, p.economicLog]);

  useEffect(() => {
    const c = chartRef.current;
    if (!c) return;
    c.layer.setItems(items, null);
    // Fits the scale again
    c.series.applyOptions({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemsKey, drawn, bars, higher, JSON.stringify(settings), heikin, p.theme, p.styles, p.log, p.economicLog]);

  // The newest bar goes with the price
  useEffect(() => {
    const c = chartRef.current;
    const last = bars?.at(-1);
    if (!c || !last || !price || heikin) return;
    const asLine = isLine(symbol);
    if (asLine) { c.line.update({ time: last.time as UTCTimestamp, value: price }); return; }
    const old = c.series.data().at(-1) as { color?: string; wickColor?: string };
    c.series.update({ ...last, ...old, time: last.time as UTCTimestamp, open: last.open, close: price, high: Math.max(last.high, price), low: Math.min(last.low, price) });
  }, [price, bars, heikin, symbol]);

  const q = p.quotes[symbol];
  const change = isEconomic(symbol) ? null : periodChange(q, 'D').change;
  return (
    <div ref={tile} className="mini" data-symbol={symbol} onClick={() => p.onOpen(symbol)}>
      <div className="mini-head">
        <button className="plain ticker" {...tip.props(symbol)}><Logo symbol={symbol} /><span className="label">{shownTicker(symbol)}</span></button>
        <span className="num">{q ? watchPrice(q.last, p.maxDecimals(symbol)) : ''}</span>
        <span className={`num ${tone(change)}`}>{change == null ? '' : signed(change, '%', 1)}</span>
      </div>
      <div className="mini-plot">
        {drawn && <div ref={box} className="mini-canvas" />}
        {!bars && <span className="muted">{problem || 'Reading…'}</span>}
        {bars && !bars.length && <span className="muted">No bars</span>}
      </div>
      {!bars && problem && <button className="plain mini-again" onClick={(e) => { e.stopPropagation(); setAgain((n) => n + 1); }}>Try again</button>}
      {tip.box}
    </div>
  );
}

interface Props extends Shared {
  title: string;
  rows: { symbol: string; section?: string }[];
  onChoose: (key: string, on: boolean) => void;
  onClose: () => void;
}

export default function MiniCharts({ title, rows, onChoose, onClose, ...shared }: Props) {
  // The indicators over the bars that any of these charts can have
  const pinned = new Set(rows.flatMap((r) => shared.pins[`${assetOf(r.symbol)}|${shared.interval}`] ?? []));
  const active = INDICATORS.filter((i) => (i.key === 'heikin'
    ? shared.heikin || pinned.has(i.key)
    : i.area === 'chart' && shared.overlays && (shared.indicators[i.key] || pinned.has(i.key))));
  const box = (key: string, name: string) => (
    <label key={key}><input type="checkbox" checked={miniShows(shared.chosen, key)} onChange={(e) => onChoose(key, e.target.checked)} /> {name}</label>
  );
  return (
    <section className="mini-charts" aria-label="Mini charts">
      <div className="mini-bar">
        <b>{title}</b>
        {active.map((i) => box(i.key, i.button))}
        {MINI_PARTS.map((part) => box(part.key, part.name))}
        <button className="plain" aria-label="Back to the chart" title="Turn the mini charts off" onClick={onClose}>✕</button>
      </div>
      {rows.length ? (
        <div className="mini-grid">
          {rows.map((r, i) => [
            r.section !== undefined && r.section !== rows[i - 1]?.section ? <h3 key={`section:${i}`}>{r.section}</h3> : null,
            <MiniChart key={r.symbol} symbol={r.symbol} shared={shared} />,
          ])}
        </div>
      ) : <div className="empty">This list shows no tickers.</div>}
    </section>
  );
}
