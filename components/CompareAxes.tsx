'use client';

import type { ISeriesApi } from 'lightweight-charts';
import { useRef } from 'react';
import { shownTicker } from '@/shared/names';
import { draggedFactor } from '@/shared/scale';
import { axisFormat } from './indicatorSeries';
import { textOn } from './theme';

/** The axis of one compared ticker: heights are those of the chart's price pane */
export interface CompareAxis {
  symbol: string;
  decimals: number;
  width: number;
  /** Of the price pane */
  height: number;
  ticks: { y: number; text: string }[];
  last: { y: number; text: string } | null;
}

/** How far apart the numbers stand, and the least room between two of them */
const [APART, LEAST] = [42, 20];
/** The room kept for the ticker's name at the top */
const HEAD = 24;

const textOf = (price: number, decimals: number) => {
  const format = axisFormat(decimals);
  return format.type === 'custom' ? format.formatter(price) : price.toFixed(decimals);
};
/** 1, 2, 2.5 or 5 times a power of ten, at least as large */
const roundStep = (size: number) => {
  const power = 10 ** Math.floor(Math.log10(size));
  return [1, 2, 2.5, 5, 10].find((n) => n * power >= size)! * power;
};

/**
 * Round prices beside the pane. On a log scale the steps differ from bottom to top, so each place gets the step that suits it.
 * closes: beside each bar, of which the newest is marked.
 */
export function compareAxis(symbol: string, series: ISeriesApi<'Line'>, closes: (number | null)[], decimals: number, height: number): CompareAxis {
  const ticks: CompareAxis['ticks'] = [];
  for (let y = HEAD; y < height - 8; y += APART) {
    const [price, below] = [series.coordinateToPrice(y), series.coordinateToPrice(y + APART)];
    if (price === null || below === null || !(price > below)) continue;
    const step = Math.max(roundStep(price - below) / 2, 10 ** -decimals);
    const value = Math.round(price / step) * step;
    const at = series.priceToCoordinate(value);
    if (at === null || at < HEAD - 4 || at > height - 6 || (ticks.length && at - ticks.at(-1)!.y < LEAST)) continue;
    ticks.push({ y: Math.round(at), text: textOf(value, decimals) });
  }
  const newest = closes.findLast((n) => n !== null) ?? null;
  const y = newest === null ? null : series.priceToCoordinate(newest);
  const last = newest === null || y === null ? null : { y: Math.round(Math.min(height - 9, Math.max(HEAD, y))), text: textOf(newest, decimals) };
  const longest = Math.max(shownTicker(symbol).length, ...ticks.map((t) => t.text.length), last?.text.length ?? 0);
  return { symbol, decimals, width: Math.max(46, Math.ceil(longest * 7) + 10), height, ticks, last };
}

interface Props {
  axes: CompareAxis[];
  mouseY: number | null;
  colorOf: (symbol: string) => string;
  priceAt: (symbol: string, y: number) => number | null;
  factorOf: (symbol: string) => number;
  onStretch: (symbol: string, factor: number) => void;
}

export default function CompareAxes({ axes, mouseY, colorOf, priceAt, factorOf, onStretch }: Props) {
  const drag = useRef<{ symbol: string; y: number; factor: number } | null>(null);
  const heightOn = (e: React.PointerEvent) => e.clientY - e.currentTarget.getBoundingClientRect().top;
  const end = () => { drag.current = null; };
  return (
    <div className="compare-axes" aria-hidden="true">
      {axes.map((a) => {
        const color = colorOf(a.symbol);
        const at = mouseY === null ? null : priceAt(a.symbol, mouseY);
        return (
          <div key={a.symbol} className="compare-axis" data-symbol={a.symbol} style={{ width: a.width }}
            onPointerDown={(e) => {
              if (e.button) return;
              e.preventDefault();
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = { symbol: a.symbol, y: heightOn(e), factor: factorOf(a.symbol) };
            }}
            onPointerMove={(e) => {
              const from = drag.current;
              if (from?.symbol === a.symbol) onStretch(a.symbol, draggedFactor(from.factor, from.y, heightOn(e), a.height));
            }}
            onPointerUp={end} onPointerCancel={end} onLostPointerCapture={end}
            onDoubleClick={() => onStretch(a.symbol, 1)}>
            <span className="head" style={{ color }}>{shownTicker(a.symbol)}</span>
            {a.ticks.map((t) => <span key={t.y} style={{ top: t.y }}>{t.text}</span>)}
            {a.last && <span className="last" style={{ top: a.last.y, background: color, color: textOn(color) }}>{a.last.text}</span>}
            {at !== null && <span className="at" style={{ top: mouseY! }}>{textOf(at, a.decimals)}</span>}
          </div>
        );
      })}
    </div>
  );
}
