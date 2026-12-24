'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { createChart, LineSeries, LineStyle, PriceScaleMode, type IChartApi, type ISeriesApi, type UTCTimestamp } from 'lightweight-charts';
import { seasonality, type SeasonPoint } from '@/shared/belowCharts';
import { elementStyle, type ChartStyles } from '@/shared/chartStyles';
import type { Candle } from '@/shared/types';
import { CHART_COLORS, withOpacity, type Theme } from './theme';

const DASH = { solid: LineStyle.Solid, dashed: LineStyle.Dashed, dotted: LineStyle.Dotted };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Days of the year are put on 2000, a leap year, so that every year has 29 February */
const BASE = Date.UTC(2000, 0, 1) / 1000;
const timeOf = (day: number) => (BASE + day * 86_400) as UTCTimestamp;
const dayOf = (time: number) => Math.round((time - BASE) / 86_400);
const dateText = (time: number) => { const d = new Date(time * 1000); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
const percent = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(1)}%`;
/** Lines are drawn as 100 + percent, so that a logarithmic scale can show them: +100% is 200, −50% is 50 */
const LEVEL = 100;
/** A logarithmic scale once a year rose or fell this far (Bitcoin's early years were thousands of percent) */
const WIDE = { up: 150, down: -60 };
/** The value of a line at a day: its last point up to then */
const valueAt = (points: SeasonPoint[], day: number) => { let v: number | null = null; for (const p of points) { if (p.day > day) break; v = p.value; } return v; };

interface Props {
  days: Candle[];
  weeks: Candle[];
  theme: Theme;
  styles: ChartStyles;
  note: string;
  onClose: () => void;
}

/**
 * Seasonality below the price chart (the user's wish, 2026-12-19, like intothecryptoverse.com's): each calendar year's change
 * since the last close of the year before, by the day of the year. The current year is thick, the average of the full years
 * dashed, earlier years grey, older ones fainter; the one nearest the mouse is drawn over the others and named first.
 */
export default function SeasonalityChart({ days, weeks, theme, styles, note, onClose }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const chart = useRef<IChartApi | null>(null);
  /** A line with values, to turn the mouse's height into percent */
  const reference = useRef<ISeriesApi<'Line'> | null>(null);
  const [hover, setHover] = useState<{ day: number; price: number | null } | null>(null);
  const found = useMemo(() => seasonality(days, weeks), [days, weeks]);
  const wide = useMemo(() => found.years.some((y) => y.points.some((p) => p.value > WIDE.up || p.value < WIDE.down)), [found]);
  const thisYear = new Date().getUTCFullYear();

  useEffect(() => {
    const c = createChart(box.current!, {
      autoSize: true,
      localization: { timeFormatter: (t: number) => dateText(t), priceFormatter: (n: number) => percent(n - LEVEL) },
      timeScale: { tickMarkFormatter: (t: number) => { const d = new Date(t * 1000); return d.getUTCDate() <= 3 ? MONTHS[d.getUTCMonth()] : ''; }, fixLeftEdge: true, fixRightEdge: true, borderVisible: true },
      handleScroll: false, handleScale: false,
      crosshair: { horzLine: { labelVisible: true }, vertLine: { labelVisible: true } },
    });
    chart.current = c;
    c.subscribeCrosshairMove((p) => {
      if (!p.time || !p.point) { setHover(null); return; }
      const s = reference.current;
      const at = s ? s.coordinateToPrice(p.point.y) : null;
      setHover({ day: dayOf(Number(p.time)), price: at === null ? null : at - LEVEL });
    });
    return () => { chart.current = null; c.remove(); };
  }, []);

  // The year nearest the mouse, of those with a value there
  const nearest = useMemo(() => {
    if (!hover || hover.price === null) return null;
    let best: { year: number; off: number } | null = null;
    for (const y of found.years) {
      const v = valueAt(y.points, hover.day);
      if (v === null) continue;
      const off = Math.abs(v - hover.price);
      if (!best || off < best.off) best = { year: y.year, off };
    }
    return best?.year ?? null;
  }, [hover, found]);

  // Each earlier year's line and how it is drawn when it isn't the one at the mouse
  const pastLines = useRef(new Map<number, { series: ISeriesApi<'Line'>; color: string; width: number }>());
  useEffect(() => {
    const c = chart.current!;
    const t = CHART_COLORS[theme];
    const grid = elementStyle(styles, 'grid');
    c.applyOptions({
      layout: { background: { color: t.background }, textColor: t.text, attributionLogo: false },
      grid: { vertLines: { color: withOpacity(grid.color, grid.opacity, theme) }, horzLines: { color: withOpacity(grid.color, grid.opacity, theme) } },
      rightPriceScale: { borderColor: t.line }, timeScale: { borderColor: t.line },
    });
    const [year, current, average] = (['season.year', 'season.current', 'season.average'] as const).map((k) => elementStyle(styles, k));
    c.priceScale('right').applyOptions({ mode: wide ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal });
    const added: ISeriesApi<'Line'>[] = [];
    const line = (points: SeasonPoint[], color: string, width: number, dash: LineStyle, label: boolean) => {
      const s = c.addSeries(LineSeries, { color, lineWidth: Math.min(4, Math.max(1, width)) as 1, lineStyle: dash, priceLineVisible: false, lastValueVisible: label, crosshairMarkerVisible: false });
      s.setData(points.map((p) => ({ time: timeOf(p.day), value: LEVEL + p.value })));
      added.push(s);
      return s;
    };
    // A line over the whole year first, so that the axis always shows January to December
    const frame = c.addSeries(LineSeries, { color: 'transparent', priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    frame.setData([{ time: timeOf(0) }, { time: timeOf(365) }]);
    added.push(frame);
    pastLines.current.clear();
    const past = found.years.filter((y) => y.year !== thisYear);
    past.forEach((y, i) => {
      const color = withOpacity(year.color, year.opacity * (0.35 + (0.65 * (i + 1)) / past.length), theme);
      pastLines.current.set(y.year, { series: line(y.points, color, year.width, DASH[year.line], false), color, width: year.width });
    });
    if (found.average.length) line(found.average, withOpacity(average.color, average.opacity, theme), average.width, DASH[average.line], true);
    const own = found.years.find((y) => y.year === thisYear);
    if (own) line(own.points, withOpacity(current.color, current.opacity, theme), current.width, DASH[current.line], true);
    reference.current = added.at(-1) ?? null;
    c.timeScale().fitContent();
    // The chart itself may be gone first (it is removed by the effect before this one)
    return () => { reference.current = null; pastLines.current.clear(); if (chart.current === c) for (const s of added) c.removeSeries(s); };
  }, [found, wide, theme, styles, thisYear]);
  // The earlier year nearest the mouse: black or white, thicker, over the others
  useEffect(() => {
    const lines = pastLines.current;
    const near = nearest === null ? undefined : lines.get(nearest);
    if (!near) return;
    near.series.applyOptions({ color: withOpacity('auto', 100, theme), lineWidth: Math.min(4, near.width + 1) as 1, lastValueVisible: true });
    const c = chart.current!;
    const order = near.series.seriesOrder();
    near.series.setSeriesOrder(c.panes()[0].getSeries().length - 1);
    return () => {
      if (chart.current !== c || !lines.has(nearest!)) return;
      near.series.applyOptions({ color: near.color, lineWidth: Math.min(4, near.width) as 1, lastValueVisible: false });
      near.series.setSeriesOrder(order);
    };
  }, [nearest, theme, found]);

  const day = hover?.day ?? null;
  const rows = day === null ? [] : [
    ...found.years.map((y) => ({ name: String(y.year), value: valueAt(y.points, day), year: y.year })),
    { name: 'Average', value: valueAt(found.average, day), year: 0 },
  ].filter((r) => r.value !== null).sort((a, b) => (a.year === nearest ? -1 : b.year === nearest ? 1 : b.year - a.year));
  const full = found.years.filter((y) => y.year < thisYear).length;
  const said = note || (found.years.length ? '' : 'No full year of prices yet');
  return (
    <div className="season" role="figure" aria-label="Seasonality">
      <div ref={box} className="season-chart" />
      <div className="season-legend">
        <b>Seasonality</b>
        <span className="muted"> {found.years.length ? `${found.years[0].year}–${found.years.at(-1)!.year}, average of ${full} full year${full === 1 ? '' : 's'}${wide ? ', logarithmic scale' : ''}` : ''}</span>
        {said && <span className="muted"> {said}</span>}
        {day !== null && <div className="season-values">{dateText(timeOf(day))}: {rows.slice(0, 12).map((r) => (
          <span key={r.name} className={r.year === nearest ? 'near' : r.year === thisYear ? 'now' : undefined}>{r.name} <b>{percent(r.value!)}</b></span>
        ))}</div>}
      </div>
      <div className="pane-buttons season-buttons" role="group" aria-label="Seasonality">
        <button aria-label="Hide Seasonality" title="Hide Seasonality: the indicators come back below the chart" onClick={onClose}>✕</button>
      </div>
    </div>
  );
}
