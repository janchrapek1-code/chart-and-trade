'use client';

import { useRef, useState } from 'react';
import { dateLabel } from '@/shared/bars';
import { barsTurned, CAN_EXTEND, FIB_TREND, fibLevels, HAS_FILL, HAS_TEXT, TEXT_CENTRED, withFibLevels } from '@/shared/drawings';
import { shownTicker } from '@/shared/names';
import { INTERVALS, type Drawing, type FibLevel, type Group, type Interval, type LineStyle, type Point, type Side, type Style, type Template } from '@/shared/types';
import { PriceField, TimeField } from './fields';
import { TOOL_NAMES } from './icons';
import { resolveColor, type Theme } from './theme';

interface Props {
  drawing: Drawing;
  hidden: boolean;
  theme: Theme;
  decimals: number;
  /** The chart shows daily or longer bars, which have a date but no time */
  daily: boolean;
  groups: Group[];
  templates: Template[];
  onChange: (d: Drawing) => void;
  onStyle: (style: Partial<Style>) => void;
  onTemplate: (t: Template) => void;
  onSaveTemplate: (name: string) => void;
  onDeleteTemplate: (id: string) => void;
  /** Missing for a formula */
  onTrade?: (side: Side) => void;
  onDelete: () => void;
}

const TENS = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];

export default function DrawingToolbar({ drawing, hidden, theme, decimals, daily, groups, templates, onChange, onStyle, onTemplate, onSaveTemplate, onDeleteTemplate, onTrade, onDelete }: Props) {
  const { type, style } = drawing;
  const [more, setMore] = useState(false);
  /** The background's opacity before it was switched off */
  const lastFill = useRef(style.fillOpacity || 20);
  /** The position of the text was chosen, or the drawing came with a text */
  const [placed, setPlaced] = useState(!!drawing.text);
  const [templateId, setTemplateId] = useState('');
  const [templateName, setTemplateName] = useState('');

  const colour = (label: string, name: 'color' | 'fill') => (
    <>
      <input type="color" aria-label={label} title={label} value={resolveColor(style[name], theme)} onChange={(e) => onStyle({ [name]: e.target.value })} />
      <button aria-pressed={style[name] === 'auto'} aria-label={`${label}: auto`} title="Black in light mode, white in dark mode"
        onClick={() => onStyle({ [name]: style[name] === 'auto' ? '#5b9dff' : 'auto' })}>Auto</button>
    </>
  );
  const setPoint = (i: number, change: Partial<Point>) => onChange({ ...drawing, points: drawing.points.map((p, k) => (k === i ? { ...p, ...change } : p)) });
  const hasTime = type !== 'hline';
  const hasPrice = (i: number) => type !== 'vline' && type !== 'avwap' && type !== 'regression' && !(type === 'bars' && i > 0);
  const coordinates = drawing.points.map((p, i) => {
    const name = drawing.points.length > 1 ? `Point ${i + 1}: ` : '';
    return (
      <span key={i} className="point">
        {name && <span className="muted">{i + 1}</span>}
        {hasTime && <TimeField label={`${name}${daily ? 'date' : 'date and time'}`} value={p.time} daily={daily} onChange={(time) => setPoint(i, { time })} />}
        {hasPrice(i) && <PriceField label={`${name}price`} value={p.price} decimals={decimals} onChange={(price) => setPoint(i, { price })} />}
      </span>
    );
  });
  const percent = (label: string, name: 'opacity' | 'fillOpacity', options: number[]) => (
    <select aria-label={label} title={label} value={style[name]} onChange={(e) => onStyle({ [name]: Number(e.target.value) })}>
      {options.map((n) => <option key={n} value={n}>{n}%</option>)}
    </select>
  );
  const check = (label: string, name: 'extendRight' | 'levelLabels' | 'trendLine' | 'reverse' | 'prices' | 'percents', value = !!style[name]) => (
    <label><input type="checkbox" checked={value} onChange={(e) => onStyle({ [name]: e.target.checked })} /> {label}</label>
  );
  const dash = (label: string, value: LineStyle, set: (line: LineStyle) => void) => (
    <select aria-label={label} title={label} value={value} onChange={(e) => set(e.target.value as LineStyle)}>
      <option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option>
    </select>
  );
  // Fib retracement: the levels carry their own colours and transparency, so the drawing's own opacity stays full
  const fib = fibLevels(style);
  const setFib = (list: FibLevel[]) => onStyle({ ...withFibLevels(list), opacity: 100 });
  const setSlot = (i: number, change: Partial<FibLevel>) => setFib(fib.map((l, k) => (k === i ? { ...l, ...change } : l)));
  const extend = style.extendLeft ? (style.extendRight ? 'both' : 'left') : style.extendRight ? 'right' : 'none';
  /** The first text of a line goes to its middle, wherever the last one was */
  const setText = (text: string) => {
    const centre = text && !placed && type !== 'rect';
    if (text) setPlaced(true);
    onChange({ ...drawing, text: text || undefined, ...(centre ? { style: { ...style, textH: 'center', textV: 'middle' } } : {}) });
  };
  const place = (change: Partial<Style>) => { setPlaced(true); onStyle(change); };
  const vertical = ([top, middle, bottom]: string[]) => (
    <select aria-label="Text position, vertical" title="Where the text stands" value={style.textV} onChange={(e) => place({ textV: e.target.value as Style['textV'] })}>
      <option value="top">{top}</option><option value="middle">{middle}</option><option value="bottom">{bottom}</option>
    </select>
  );
  const applyTemplate = (id: string) => {
    setTemplateId(id);
    const t = templates.find((x) => x.id === id);
    if (!t) return;
    setTemplateName(t.name);
    setPlaced(true);
    onTemplate(t);
  };

  const width = (
    <select aria-label="Line width" title="Line width" value={style.width} onChange={(e) => onStyle({ width: Number(e.target.value) })}>
      {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} px</option>)}
    </select>
  );
  /** A pattern turned around keeps its height (its second point holds the scale) */
  const turn = (change: Partial<Style>) => onChange({ ...drawing, style: { ...style, ...change }, points: barsTurned(drawing, change) });
  const canTrade = onTrade && ['hline', 'hray', 'target'].includes(type);
  return (
    <div className="floating" role="toolbar" aria-label="Selected drawing">
      <div className="set">
        <b>{TOOL_NAMES.find(([t]) => t === type)![1]}</b>
        {/* A Fib retracement's colours, widths and lines are with its levels under More */}
        {type !== 'fib' && <>
          {colour('Line colour', 'color')}
          {percent('Line opacity', 'opacity', TENS)}
          {width}
        </>}
        {HAS_TEXT.has(type) && (
          <input className="text" aria-label="Text" placeholder="Text" maxLength={200} value={drawing.text ?? ''} onChange={(e) => setText(e.target.value)} />
        )}
        {type === 'rect' && vertical(['Text above', 'Text inside', 'Text below'])}
        {type === 'bars' && <>
          <button aria-pressed={style.mirror} title="The first bar becomes the last one" onClick={() => turn({ mirror: !style.mirror })}>Flip horizontally</button>
          <button aria-pressed={style.flip} title="Upside down" onClick={() => turn({ flip: !style.flip })}>Flip vertically</button>
          <span className="muted">{drawing.source
            ? `Copied from ${shownTicker(drawing.source.symbol)}, ${INTERVALS[drawing.source.interval].label}, ${dateLabel(drawing.source.from, drawing.source.interval)} to ${dateLabel(drawing.source.to, drawing.source.interval)} (${drawing.bars?.length} bars)`
            : `${drawing.bars?.length} bars. Where they were copied from isn't known: that is saved only since 14 December 2026.`}</span>
        </>}
        {type !== 'path' && type !== 'channel' && coordinates}
        {/* A channel's points are under More, on a line of their own, and extending it needs no More (the user's wishes, 2026-12-19) */}
        {type === 'channel' && check('Extend right', 'extendRight')}
        {hidden && <span className="warn">Hidden on this interval</span>}
        <button aria-expanded={more} onClick={() => setMore(!more)}>{more ? 'Less' : 'More'}</button>
        {canTrade && <button className="buy" onClick={() => onTrade('buy')}>Buy</button>}
        {canTrade && <button className="sell" onClick={() => onTrade('sellShort')}>Short</button>}
        <button onClick={onDelete}>Delete</button>
      </div>
      {more && (
        <div className="more">
          <div className="set">
            {type !== 'fib' && <><span className="name">Line</span>{dash('Line style', style.line, (line) => onStyle({ line }))}</>}
            <span className="muted">Visible on</span>
            <select aria-label="Longest interval on which it is visible" value={drawing.upTo} onChange={(e) => onChange({ ...drawing, upTo: e.target.value as Interval })}>
              {(Object.keys(INTERVALS) as Interval[]).map((i) => <option key={i} value={i}>{INTERVALS[i].label}{i === 'OneMinute' ? '' : ' and lower'}</option>)}
            </select>
            <span className="muted">Group</span>
            <select aria-label="Drawing group" value={drawing.groupId} onChange={(e) => onChange({ ...drawing, groupId: e.target.value })}>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </div>
          {(type === 'path' || type === 'channel') && <div className="set"><span className="name">Points</span><div className="points">{coordinates}</div></div>}
          {HAS_TEXT.has(type) && type !== 'avwap' && (
            <div className="set">
              <span className="name">Text</span>
              <select aria-label="Text size" title="Text size" value={style.textSize} onChange={(e) => onStyle({ textSize: Number(e.target.value) })}>
                {[10, 11, 12, 13, 14, 16, 20, 24, 28, 40].map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
              {!TEXT_CENTRED.has(type) && (
                <select aria-label="Text position, horizontal" value={style.textH} onChange={(e) => place({ textH: e.target.value as Style['textH'] })}>
                  <option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option>
                </select>
              )}
              {type !== 'rect' && vertical(type === 'vline' ? ['Top', 'Middle', 'Bottom'] : ['Above the line', 'On the line', 'Below the line'])}
            </div>
          )}
          {HAS_FILL.has(type) && type !== 'fib' && (
            <div className="set"><span className="name">Fill</span>{colour('Fill colour', 'fill')}{percent('Fill opacity', 'fillOpacity', [0, ...TENS])}</div>
          )}
          {type === 'fib' && <>
            <div className="set">
              <span className="name">Trend</span>
              {check('Trend line', 'trendLine')}
              <input type="color" aria-label="Trend line colour" title="Trend line colour" value={style.trendColor ?? FIB_TREND} onChange={(e) => onStyle({ trendColor: e.target.value })} />
              <select aria-label="Trend line width" title="Trend line width" value={style.trendWidth ?? 1} onChange={(e) => onStyle({ trendWidth: Number(e.target.value) })}>
                {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n} px</option>)}
              </select>
              {dash('Trend line style', style.trendStyle ?? 'dashed', (trendStyle) => onStyle({ trendStyle }))}
              <select aria-label="Trend line opacity" title="Trend line opacity" value={style.trendOpacity ?? 100} onChange={(e) => onStyle({ trendOpacity: Number(e.target.value) })}>
                {TENS.map((n) => <option key={n} value={n}>{n}%</option>)}
              </select>
            </div>
            <div className="set">
              <span className="name">Levels</span>
              {width}
              {dash('Levels line style', style.line, (line) => onStyle({ line }))}
              <select aria-label="Extend the levels" title="Extend the levels" value={extend}
                onChange={(e) => onStyle({ extendLeft: e.target.value === 'left' || e.target.value === 'both', extendRight: e.target.value === 'right' || e.target.value === 'both' })}>
                <option value="none">Don't extend</option><option value="left">Extend left</option><option value="right">Extend right</option><option value="both">Extend both</option>
              </select>
            </div>
            <div className="fib-levels" role="group" aria-label="Fib levels" title="A level at 0% has no line or label, but still limits the background in its colour">
              {fib.map((l, i) => (
                <span key={i} className="fib-level">
                  <input type="checkbox" aria-label={`Level ${l.value}`} checked={l.on} onChange={(e) => setSlot(i, { on: e.target.checked })} />
                  <FibValue value={l.value} onChange={(value) => setSlot(i, { value })} />
                  <input type="color" aria-label={`Colour of level ${l.value}`} title={`Colour of level ${l.value}`} value={l.color} onChange={(e) => setSlot(i, { color: e.target.value })} />
                  <select aria-label={`Opacity of level ${l.value}`} title="Opacity of the line: at 0% it has none" value={l.opacity} onChange={(e) => setSlot(i, { opacity: Number(e.target.value) })}>
                    {[0, ...TENS].map((n) => <option key={n} value={n}>{n}%</option>)}
                  </select>
                </span>
              ))}
              {fib.length < 24 && (
                <button title="Add a level" onClick={() => setFib([...fib, { value: Math.max(...fib.map((l) => l.value)) + 1, color: fib.at(-1)?.color ?? FIB_TREND, opacity: 100, on: true }])}>+ Level</button>
              )}
            </div>
            <div className="set">
              <span className="name">Show</span>
              <label><input type="checkbox" checked={style.fillOpacity > 0}
                onChange={(e) => onStyle({ fillOpacity: e.target.checked ? lastFill.current : 0 })} /> Background</label>
              <input type="range" className="fib-fill" aria-label="Background opacity" min={10} max={100} step={10} disabled={!style.fillOpacity}
                title={`Background opacity: ${style.fillOpacity || lastFill.current}%`} value={style.fillOpacity || lastFill.current}
                onChange={(e) => { lastFill.current = Number(e.target.value); onStyle({ fillOpacity: lastFill.current }); }} />
            </div>
            <div className="set">
              <span className="name" />
              {check('Reverse', 'reverse')}
              {check('Prices', 'prices', style.prices ?? style.levelLabels)}
              <span className="nowrap">{check('Levels', 'levelLabels')}
              <select aria-label="Levels as" title="Levels as values (0.618) or percents (61.8%)" disabled={!style.levelLabels} value={style.percents ? 'percents' : 'values'}
                onChange={(e) => onStyle({ percents: e.target.value === 'percents' })}>
                <option value="values">Values</option><option value="percents">Percents</option>
              </select></span>
            </div>
          </>}
          {type === 'regression' && (
            <div className="set">
              <span className="name">Width</span>
              <select aria-label="Channel width in standard deviations" value={style.deviations} onChange={(e) => onStyle({ deviations: Number(e.target.value) })}>
                {[1, 1.5, 2, 2.5, 3].map((n) => <option key={n} value={n}>{n} standard deviation{n === 1 ? '' : 's'}</option>)}
              </select>
            </div>
          )}
          {CAN_EXTEND.has(type) && type !== 'channel' && type !== 'fib' && <div className="set"><span className="name" />{check('Extend right', 'extendRight')}</div>}
          <div className="set">
            <span className="name">Template</span>
            <select aria-label="Apply a template" value={templates.some((t) => t.id === templateId) ? templateId : ''} onChange={(e) => applyTemplate(e.target.value)}>
              <option value="" disabled>{templates.length ? 'Apply…' : 'None saved'}</option>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            <button disabled={!templates.some((t) => t.id === templateId)} onClick={() => onDeleteTemplate(templateId)}>Delete template</button>
          <form className="set grow" onSubmit={(e) => { e.preventDefault(); if (templateName.trim()) onSaveTemplate(templateName.trim()); }}>
            <input className="grow" aria-label="Template name" placeholder="Template name" maxLength={40} value={templateName} onChange={(e) => setTemplateName(e.target.value)} />
            <button disabled={!templateName.trim()}>{templates.some((t) => t.name === templateName.trim()) ? 'Replace template' : 'Save as template'}</button>
          </form>
          </div>
        </div>
      )}
    </div>
  );
}

/** A level's value, applied when the field is left or Enter is pressed */
function FibValue({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const [text, setText] = useState(String(value));
  const [shown, setShown] = useState(value);
  if (shown !== value) { setShown(value); setText(String(value)); }
  const apply = () => {
    const n = Number(text.replace(',', '.'));
    if (text.trim() && Number.isFinite(n) && Math.abs(n) <= 20) onChange(n);
    else setText(String(value));
  };
  return (
    <input className="fib-value" inputMode="decimal" aria-label="Level" value={text} onChange={(e) => setText(e.target.value)} onBlur={apply}
      onKeyDown={(e) => { if (e.key === 'Enter') apply(); }} />
  );
}
