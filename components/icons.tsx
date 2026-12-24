import type { ReactNode } from 'react';
import { DRAWING_TYPES, type DrawingType } from '@/shared/types';

/** Placed with one click, and not drawings */
export type LevelTool = 'buy' | 'sellShort' | 'stopLoss' | 'takeProfit' | 'alarm';
export type Tool = 'cursor' | 'measure' | LevelTool | DrawingType;
export const isDrawing = (t: Tool): t is DrawingType => (DRAWING_TYPES as readonly string[]).includes(t);

const dot = (x: number, y: number) => <circle key={`${x},${y}`} cx={x} cy={y} r="2" />;
const letter = (s: string, size = 11) => <text x="14" y="11.5" textAnchor="middle" fontSize={size} fontWeight="700" fill="currentColor" stroke="none">{s}</text>;

const SHAPES: Record<Tool, ReactNode> = {
  cursor: <path d="M9 5v16l4-4 3 6 2.5-1.2-3-5.8H21z" />,
  measure: <path d="M4.5 19L19 4.5l4.5 4.5L9 23.5zM8 15.5l2 2M11 12.5l3 3M14 9.5l2 2M17 6.5l2 2" />,
  trend: <><path d="M8.5 19.5l11-11" />{dot(7, 21)}{dot(21, 7)}</>,
  ray: <><path d="M8.5 19.5l5-5M16.5 11.5L24 4" />{dot(7, 21)}{dot(15, 13)}</>,
  hline: <><path d="M4 14h8M16 14h8" />{dot(14, 14)}</>,
  hray: <><path d="M9 14h15" />{dot(7, 14)}</>,
  vline: <><path d="M14 4v8M14 16v8" />{dot(14, 14)}</>,
  channel: <><path d="M6.5 15.5l11-9M10.5 22.5l11-9" />{dot(5, 17)}{dot(19, 5)}{dot(9, 24)}</>,
  regression: <><path d="M4 16l18-9M6 24l18-9" /><path d="M5 20l18-9" strokeDasharray="2.5 2.5" />{dot(5, 20)}{dot(23, 11)}</>,
  path: <><path d="M6.3 20.5l3.4-8M12 12.5l3.5 4M18 16.5L23 7M18.5 8L23 6.5l1 4.5" />{dot(5.5, 22.5)}{dot(10.5, 11)}{dot(17, 18)}</>,
  curve: <><path d="M6 20C7 11 12 7 20 7" />{dot(6, 22)}{dot(22, 7)}{dot(10.5, 11)}</>,
  rect: <><path d="M8 7h12M8 21h12M6 9v10M22 9v10" />{dot(6, 7)}{dot(22, 7)}{dot(6, 21)}{dot(22, 21)}</>,
  triangle: <><path d="M13 8.5L7 20M15 8.5L21 20M8 22h12" />{dot(14, 6.5)}{dot(6, 22)}{dot(22, 22)}</>,
  fib: <><path d="M4 6h14M4 12h20M4 17h20M10 23h14" />{dot(20, 6)}{dot(8, 23)}</>,
  priceRange: <path d="M5 5h18M5 23h18M14 8v12M11 11l3-3 3 3M11 17l3 3 3-3" />,
  dateRange: <path d="M5 5v18M23 5v18M8 14h12M11 11l-3 3 3 3M17 11l3 3-3 3" />,
  bars: <path d="M8 8v14M5 18h3M8 11h3M15 5v13M12 14h3M15 8h3M22 9v14M19 12h3M22 19h3" />,
  avwap: <><path d="M5 19c4-9 7 1 11-5 2-3 4-5 8-6" /><path d="M5 5v11" strokeDasharray="2 2" />{dot(5, 20)}</>,
  buy: <>{letter('B')}<path d="M4 17h20M14 25v-5M11.5 22l2.5-2.5 2.5 2.5" /></>,
  sellShort: <>{letter('S')}<path d="M4 17h20M14 20v5M11.5 23l2.5 2.5 2.5-2.5" /></>,
  stopLoss: <>{letter('SL', 10)}<path d="M4 18h20" strokeWidth="2" /></>,
  takeProfit: <>{letter('TP', 10)}<path d="M4 18h20" strokeWidth="2" strokeDasharray="4 4" /></>,
  target: <><circle cx="14" cy="10" r="5.5" /><circle cx="14" cy="10" r="1.5" fill="currentColor" /><path d="M4 21h20" strokeWidth="2" strokeDasharray="2 2.5" /></>,
  alarm: <><circle cx="14" cy="15" r="7.5" /><path d="M14 10.5V15l3 2M5.5 9.5l4-4M22.5 9.5l-4-4M9 21l-2 2.5M19 21l2 2.5" /></>,
};

export const TOOL_NAMES: [Tool, string][] = [
  ['cursor', 'Select'], ['measure', 'Measure'],
  ['buy', 'Buy'], ['sellShort', 'Short'], ['stopLoss', 'Stop loss'], ['takeProfit', 'Take profit'], ['target', 'Target'], ['alarm', 'Alarm'],
  ['trend', 'Trend line'], ['ray', 'Ray'], ['hline', 'Horizontal line'], ['hray', 'Horizontal ray'], ['vline', 'Vertical line'],
  ['channel', 'Parallel channel'], ['regression', 'Regression channel'], ['path', 'Path'], ['curve', 'Curve'],
  ['rect', 'Rectangle'], ['triangle', 'Triangle'], ['fib', 'Fib retracement'], ['priceRange', 'Price range'],
  ['dateRange', 'Date range'], ['bars', 'Bars pattern'], ['avwap', 'Anchored VWAP'],
];

export const HINTS: Partial<Record<Tool, string>> = {
  path: 'Click each point. Click the last one again, or press Enter, to finish.',
  channel: 'Click the two ends of the first line, then set the width.',
  curve: 'Click the start and the end, then set the bend.',
  bars: 'Click the first and last bar to copy, then click where the pattern should start.',
  triangle: 'Click a corner and the tip. The third corner is on the other side; Shift keeps it symmetrical when you drag a corner later.',
  avwap: 'Click the bar to start from.',
  stopLoss: 'Click the price for the stop loss of an order or position.',
  takeProfit: 'Click the price for the take profit of an order or position.',
  target: 'Click the price you expect to be reached.',
  measure: 'Click where to start and where to end. Shift and a click starts it too.',
  alarm: 'Click the price at which you want to be told.',
};

/** shut = crossed out: what it belongs to is hidden */
export const EyeIcon = ({ shut }: { shut: boolean }) => (
  <svg className={shut ? 'eye-icon shut' : 'eye-icon'} width="14" height="12" viewBox="0 0 14 12" fill="none" stroke="currentColor" strokeWidth="1.2" aria-hidden="true">
    <path d="M1 6c3.5-5.5 8.5-5.5 12 0c-3.5 5.5-8.5 5.5-12 0z" />
    <circle cx="7" cy="6" r="1.8" />
    {shut && <path d="M2 11.5L12 0.5" />}
  </svg>
);

/** The top bar's switches: a line over bars, bars in a pane below, a pencil */
export const SHOWN_ICONS = {
  overlays: <path d="M4 7v6M8 8v5M12 5v8M1 7c3-6 6 1 8-1c2-1 3-4 6-5" />,
  lower: <path d="M1 1.5h14M1 5.5h14M3 13V9.5M6.3 13V8M9.6 13v-2.5M13 13V8.5" />,
  drawings: <path d="M2 13l1-3.5L11.5 1l2.5 2.5L5.5 12zM9.5 3l2.5 2.5" />,
};
export const ShownIcon = ({ of }: { of: keyof typeof SHOWN_ICONS }) => (
  <svg width="16" height="14" viewBox="0 0 16 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{SHOWN_ICONS[of]}</svg>
);
/** In a watchlist row: it has notes, or an alarm */
export const AddToListIcon = () => (
  <svg width="16" height="14" viewBox="0 0 16 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="M1 2h10M1 6h6M1 10h5M12 6v7M8.5 9.5h7" /></svg>
);
export const NoteMark = () => (
  <svg width="8" height="8" viewBox="0 0 9 9" fill="none" stroke="currentColor" strokeWidth="1" aria-hidden="true"><path d="M1.5 0.5h4l2 2v6h-6zM3 4.5h3M3 6.5h3" /></svg>
);
export const AlarmMark = () => (
  <svg width="8" height="8" viewBox="0 0 9 9" fill="currentColor" aria-hidden="true"><path d="M1 7V6L2 5V3.2a2.5 2.5 0 0 1 5 0V5L8 6v1zM3.4 7.6h2.2a1.1 1.1 0 0 1-2.2 0z" /></svg>
);

export const ToolIcon = ({ tool }: { tool: Tool }) => (
  <svg width="28" height="100%" viewBox="0 0 28 28" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" aria-hidden="true">{SHAPES[tool]}</svg>
);
