'use client';

import { useEffect, useRef, useState } from 'react';
import { changeElement, CHART_ELEMENTS, colorIn, elementStyle, smaOpacity, STYLE_SECTIONS, stylesIn, type ChartStyles, type CustomStyle } from '@/shared/chartStyles';
import { smaWidth } from '@/shared/indicators';
import type { LineStyle } from '@/shared/types';
import { dash } from './drawingLayer';
import { CHART_COLORS, resolveColor, withOpacity, type Theme } from './theme';

/** Drawn by the chart library, which has other dashes than the drawing layer */
const BY_LIBRARY = /^(line|priceLine|grid|crosshair|sma\.\d|smaHigh|bb\.\d|bbHigh\.\d|ema21|gaussian|keltner(\.middle)?|guppy\.\w+|rsi(\.levels|\.now)?|macd(\.signal)?|disparity(\.base)?|volatility|feargreed(\.levels)?|compare\.\d|yoy(\.zero)?|pe|fpe|growth|cbbi|onchain|season\.(year|current|average))$/;
/** Of those, the ones that get whole pixels of the screen */
const WHOLE_PIXELS = /^(priceLine|grid|crosshair|rsi\.levels|rsi\.now|disparity\.base|yoy\.zero|feargreed\.levels)$/;

/** A line as it is on the chart, in that mode. styles = with that mode's colours. */
function LinePreview({ id, name, styles, theme, thinnest }: { id: string; name: string; styles: ChartStyles; theme: Theme; thinnest: number }) {
  const s = elementStyle(styles, id);
  // The line at the current price has the colour of the newest bar, the RSI's level that of where it is
  const paint = id === 'priceLine' ? elementStyle(styles, 'bar.green') : id === 'rsi.now' ? { ...elementStyle(styles, 'rsi.under'), opacity: s.opacity } : s;
  const opacity = id.startsWith('sma.') ? smaOpacity(styles, Number(id.slice(4)), thinnest) : paint.opacity;
  const ratio = window.devicePixelRatio || 1;
  // The grid can't have another width
  const wanted = id === 'grid' ? 1 : s.width;
  const width = WHOLE_PIXELS.test(id) ? Math.max(1, Math.floor(wanted * ratio)) / ratio : wanted;
  const gaps = !BY_LIBRARY.test(id) ? dash(s.line, width) : s.line === 'dashed' ? [2 * width, 2 * width] : s.line === 'dotted' ? [width, width] : [];
  const y = Math.round(width) % 2 ? 10.5 : 10;
  return (
    <svg role="img" aria-label={`${name}: preview in ${theme} mode`} style={{ background: CHART_COLORS[theme].background }}>
      <title>{`In ${theme} mode${id === 'priceLine' ? ', after a green bar: it has the colour of the newest bar' : ''}`}</title>
      <line x1="0" x2="100%" y1={y} y2={y} stroke={withOpacity(paint.color, opacity, theme)} strokeWidth={width} strokeDasharray={gaps.join(' ') || undefined} />
    </svg>
  );
}

interface Props {
  styles: ChartStyles;
  theme: Theme;
  smaPeriods: number[];
  onChange: (next: ChartStyles) => void;
  onClose: () => void;
}

/** How everything on the chart looks that isn't a drawing. Changes are seen at once. */
export default function StyleDialog({ styles, theme, smaPeriods, onChange, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [section, setSection] = useState(STYLE_SECTIONS[0]);
  /** Whether dark and light mode have their own colours */
  const [apart, setApart] = useState(() => Object.values(styles).some((s) => s.light));
  const join = () => {
    const different = Object.keys(styles).filter((k) => styles[k].light);
    if (different.length && !window.confirm(`Use the colours of ${theme} mode in both modes?`)) return;
    // The colours that are seen now stay
    onChange(different.reduce((n, k) => changeElement(n, k, { color: elementStyle(stylesIn(styles, theme), k).color, light: undefined }), styles));
    setApart(false);
  };
  useEffect(() => { if (!dialog.current!.open) dialog.current!.showModal(); }, []);
  const shown = CHART_ELEMENTS.filter((e) => e.section === section);
  const modes = apart ? ['dark', 'light'] as const : [theme];
  const thinnest = Math.min(...smaPeriods.map(smaWidth));
  const set = (key: string, change: CustomStyle | null) => onChange(changeElement(styles, key, change));
  return (
    <dialog ref={dialog} className="tickers styles" aria-label="Chart styles" onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) dialog.current!.close(); }}>
      <div className="tickers-body">
        <div className="panel-head">
          <h2>Chart styles</h2>
          <button className="plain" aria-label="Close" onClick={() => dialog.current!.close()}>✕</button>
        </div>
        <div className="set" role="group" aria-label="Show">
          {STYLE_SECTIONS.map((s) => <button key={s} aria-pressed={s === section} onClick={() => setSection(s)}>{s}</button>)}
        </div>
        <label className="set"><input type="checkbox" checked={apart} onChange={() => (apart ? join() : setApart(true))} /> Different colours in dark and light mode</label>
        <div className="grow table-wrap">
          <table>
            <thead><tr><th>Element</th>{apart ? <><th>Dark mode</th><th>Light mode</th></> : <th>Colour</th>}<th>Opacity %</th><th>Width</th><th>Line</th><th>Preview{apart && ': dark, light'}</th><th /></tr></thead>
            <tbody>
              {shown.map(({ key, name, def }) => {
                const s = elementStyle(styles, key);
                return (
                  <tr key={key}>
                    <td>{name}</td>
                    {modes.map((t) => (
                      <td key={apart ? t : 'both'}>{'color' in def && (
                        <input type="color" aria-label={`${name}: colour${apart ? ` in ${t} mode` : ''}`} value={resolveColor(elementStyle(stylesIn(styles, t), key).color, t)}
                          onChange={(e) => set(key, apart ? colorIn(styles, key, t, e.target.value) : { color: e.target.value, light: undefined })} />
                      )}</td>
                    ))}
                    <td>{'opacity' in def && <input type="number" min={0} max={100} step={5} aria-label={`${name}: opacity in percent`} value={s.opacity}
                      onChange={(e) => { const n = Number(e.target.value); if (e.target.value !== '' && n >= 0 && n <= 100) set(key, { opacity: Math.round(n) }); }} />}</td>
                    <td>{'width' in def && (
                      <select aria-label={`${name}: width`} value={s.width} onChange={(e) => set(key, { width: Number(e.target.value) })}>
                        {[1, 2, 3, 4, 5, 6].map((n) => <option key={n} value={n}>{n} px</option>)}
                      </select>
                    )}</td>
                    <td>{'line' in def && (
                      <select aria-label={`${name}: line`} value={s.line} onChange={(e) => set(key, { line: e.target.value as LineStyle })}>
                        <option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option>
                      </select>
                    )}</td>
                    <td className="preview">{'line' in def && (
                      <div>{modes.map((t) => <LinePreview key={t} id={key} name={name} styles={stylesIn(styles, t)} theme={t} thinnest={thinnest} />)}</div>
                    )}</td>
                    <td>{styles[key] && <button className="plain" title="As it was" aria-label={`Reset ${name}`} onClick={() => set(key, null)}>↺</button>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="set">
          <button disabled={!shown.some((e) => styles[e.key])} onClick={() => onChange(shown.reduce((n, e) => changeElement(n, e.key, null), styles))}>Reset “{section}”</button>
          <button disabled={!Object.keys(styles).length} onClick={() => { if (window.confirm('Reset the styles of everything on the chart?')) onChange({}); }}>Reset all</button>
          <span className="muted">Drawings have their own styles: click one on the chart.</span>
        </div>
      </div>
    </dialog>
  );
}
