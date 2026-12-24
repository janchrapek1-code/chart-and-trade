'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { TOOL_NAMES, ToolIcon, type Tool } from './icons';

/** The views of the right panel, one at a time (the user's wish, 2026-12-21) */
export const SIDE_TABS = [
  ['watchlist', 'Watchlist', 'The watchlists'], ['notes', 'Notes', 'Notes of the ticker and favourites'], ['drawings', 'Drawings', 'Drawing groups'],
  ['zacks', 'Zacks ranks', 'How the Zacks rank of the ticker changed'], ['etoro', 'eToro lists', 'Your watchlists at eToro'], ['about', 'ⓘ', 'About the company'],
] as const;
export type SideTab = (typeof SIDE_TABS)[number][0];
/** tab = the view of the right panel that shows */
/** view = the app as two tabs, and which is shown (the user's wish, 2026-12-21): chart with the side panel, or the lower panel alone */
export interface Panels { side: boolean; bottom: boolean; sideWidth: number; bottomHeight: number; tab?: SideTab; view?: 'chart' | 'trading' | null }
export const PANELS: Panels = { side: true, bottom: true, sideWidth: 300, bottomHeight: 170 };

/** Folds a section, such as the order ticket; with a title, the title can be clicked too */
export function Fold({ folded, onFold, name, children }: { folded: boolean; onFold: () => void; name: string; children?: ReactNode }) {
  return (
    <button className="plain fold" aria-expanded={!folded} aria-label={children ? undefined : name} title={`${folded ? 'Unfold' : 'Fold'} ${name.toLowerCase()}`} onClick={onFold}>
      <span aria-hidden="true">{folded ? '▸' : '▾'}</span>{children && <> {children}</>}
    </button>
  );
}

/** Border between the chart and a panel to its right or below it; drag it, or use the arrow keys */
export function Splitter({ name, side, size, onSize }: { name: string; side: 'right' | 'bottom'; size: number; onSize: (size: number) => void }) {
  const start = useRef<{ at: number; size: number } | null>(null);
  const right = side === 'right';
  const set = (n: number) => onSize(Math.round(Math.max(right ? 220 : 80, Math.min(n, right ? window.innerWidth * 0.6 : window.innerHeight * 0.6))));
  return (
    <div className={`splitter ${side}`} role="separator" tabIndex={0} aria-label={`Resize the ${name}`} title="Drag to resize"
      aria-orientation={right ? 'vertical' : 'horizontal'} aria-valuenow={size}
      onPointerDown={(e) => { if (e.button === 0) { e.currentTarget.setPointerCapture(e.pointerId); start.current = { at: right ? e.clientX : e.clientY, size }; } }}
      onPointerMove={(e) => { if (start.current) set(start.current.size + start.current.at - (right ? e.clientX : e.clientY)); }}
      onLostPointerCapture={() => { start.current = null; }}
      onKeyDown={(e) => {
        const step = { [right ? 'ArrowLeft' : 'ArrowUp']: 20, [right ? 'ArrowRight' : 'ArrowDown']: -20 }[e.key];
        if (step) { e.preventDefault(); set(size + step); }
      }} />
  );
}

const TRADING = new Set<Tool>(['buy', 'sellShort', 'stopLoss', 'takeProfit']);

/** One column, with slightly lower buttons if needed; more columns only when they still don't fit */
/** readOnly = the real account is shown, and the key may not trade with it */
/** The Alarm button also sets alarms on a selected line (the user's wish, 2026-12-19) */
const ALARM_HINT = 'Alarm: click the price at which you want to be told.\nWith a trend line, ray or indicator line selected: an alarm when the price reaches that line. Again: takes it off.';

export function Tools({ tool, disabled, untradable, readOnly, onTool }: { tool: Tool; disabled: boolean; /** Why it can't be traded, such as "not for formulas" */ untradable?: string; readOnly?: boolean; onTool: (t: Tool) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(1000);
  useEffect(() => {
    const parent = box.current!.parentElement!;
    const watch = new ResizeObserver(() => setHeight(parent.clientHeight));
    watch.observe(parent);
    return () => watch.disconnect();
  }, []);
  const space = Math.max(60, height - 8);
  const columns = space / TOOL_NAMES.length >= 24 ? 1 : Math.ceil(TOOL_NAMES.length / Math.floor(space / 28));
  const row = Math.min(32, Math.floor(space / Math.ceil(TOOL_NAMES.length / columns)));
  return (
    <div ref={box} className="tools" role="toolbar" aria-label="Drawing tools" aria-orientation="vertical"
      style={{ gridTemplateColumns: `repeat(${columns}, 32px)`, gridAutoRows: row }}>
      {TOOL_NAMES.map(([t, name]) => (
        <button key={t} aria-pressed={tool === t} disabled={disabled || ((!!untradable || readOnly) && TRADING.has(t))} aria-label={name}
          title={TRADING.has(t) && untradable ? `${name}: ${untradable}` : TRADING.has(t) && readOnly ? `${name}: the real account is read only, because your key has no write permission for it. Switch to Demo below.` : t === 'alarm' ? ALARM_HINT : name} onClick={() => onTool(t)} className={`tool-${t}`}><ToolIcon tool={t} /></button>
      ))}
    </div>
  );
}
