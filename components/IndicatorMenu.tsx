'use client';

import { Fragment, type ReactNode } from 'react';
import { GAUSSIAN, GAUSSIAN_LIMITS, INDICATORS, MAX_SMAS, type IndicatorKey, type IndicatorSettings } from '@/shared/indicatorList';
import { SOURCES, type GaussianSettings } from '@/shared/studies';
import { useDragOrder } from './dragOrder';
import { EyeIcon } from './icons';

/** What the buttons need to know and can do */
export interface Switches {
  /** On the chart right now */
  on: (key: IndicatorKey) => boolean;
  pinned: (key: IndicatorKey) => boolean;
  starred: (key: IndicatorKey) => boolean;
  /** The starred ones in the top bar's order, which can be dragged */
  order: IndicatorKey[];
  reorder: (keys: IndicatorKey[]) => void;
  /** Its values are said at the mouse */
  saysValues: (key: IndicatorKey) => boolean;
  /** Why it can't be shown here */
  unavailable: (key: IndicatorKey) => string | null;
  /** The ticker and timeframe, as they are told about */
  here: string;
  toggle: (key: IndicatorKey) => void;
  pin: (key: IndicatorKey) => void;
  star: (key: IndicatorKey) => void;
  switchValues: (key: IndicatorKey) => void;
}

const named = (key: IndicatorKey) => INDICATORS.find((i) => i.key === key)!;

function Toggle({ id, switches, short }: { id: IndicatorKey; switches: Switches; short?: boolean }) {
  const { button, name, hint } = named(id);
  const why = switches.unavailable(id);
  // In the top bar they can be dragged into another order
  const title = `${why ? `${name}: ${why}` : hint}${short ? '\nDrag to move it.' : ''}`;
  return (
    <button className="switch" disabled={!!why} aria-pressed={switches.on(id)} aria-label={name} title={title} onClick={() => switches.toggle(id)}>
      {short ? button : name}
    </button>
  );
}

function Pin({ id, switches }: { id: IndicatorKey; switches: Switches }) {
  const { name } = named(id);
  const pinned = switches.pinned(id);
  const text = pinned ? `Unpin ${name} from ${switches.here}` : `Pin ${name}: always show it on ${switches.here}`;
  return (
    <button className="pin plain" disabled={!!switches.unavailable(id) && !pinned} aria-pressed={pinned} aria-label={text} title={text} onClick={() => switches.pin(id)}>
      <svg width="10" height="12" viewBox="0 0 10 12" fill={pinned ? 'currentColor' : 'none'} stroke="currentColor" aria-hidden="true"><path d="M3 .5h4v4l2.2 2.8H.8L3 4.5z" /><path d="M5 7.3v4.2" fill="none" /></svg>
    </button>
  );
}

/** Hides the values at the mouse, not the indicator. Heikin-Ashi and the swing line have none, but take the room, so that the columns stay straight. */
function Eye({ id, switches }: { id: IndicatorKey; switches: Switches }) {
  const entry = named(id);
  const { area, name } = entry;
  if (area === 'bars' || ('noValues' in entry && entry.noValues)) return <span className="eye" />;
  const says = switches.saysValues(id);
  const text = `${says ? 'Hide' : 'Show'} the values of ${name} at the mouse`;
  return <button className="eye plain" aria-pressed={!says} aria-label={text} title={text} onClick={() => switches.switchValues(id)}><EyeIcon shut={!says} /></button>;
}

/** For the top bar: the starred ones, as far as they fit */
export function IndicatorBar({ switches }: { switches: Switches }) {
  const keys = switches.order.filter((k) => INDICATORS.some((i) => i.key === k));
  const { start, swallow, classOf } = useDragOrder(keys, switches.reorder);
  return (
    <div className="set wide" role="group" aria-label="Indicators" onClickCapture={swallow}>
      {keys.map((key, i) => (
        <span key={key} data-order="" className={`indicator ${classOf(key, i)}`} onPointerDown={start(key)}><Toggle id={key} switches={switches} short /></span>
      ))}
    </div>
  );
}

interface MenuProps {
  switches: Switches;
  settings: IndicatorSettings;
  smaInput: ReactNode;
  onSettings: (change: Partial<IndicatorSettings>) => void;
}

/** All of them, in a menu of their own beside the starred ones (the user's wish, 2026-12-21) */
export function IndicatorGroup({ switches, settings, smaInput, onSettings }: MenuProps) {
  const rows = (lower: boolean) => INDICATORS.filter((i) => (i.area === 'lower') === lower).map(({ key, name }) => {
    const starred = switches.starred(key);
    const text = starred ? `Take ${name} out of the top bar` : `Show ${name} in the top bar, where there is room`;
    return (
      <Fragment key={key}>
        <span className="row-of-indicator">
          <Toggle id={key} switches={switches} />
          <Eye id={key} switches={switches} />
          <Pin id={key} switches={switches} />
          <button className="star plain" aria-pressed={starred} aria-label={text} title={text} onClick={() => switches.star(key)}>{starred ? '★' : '☆'}</button>
        </span>
        {key === 'sma' && <span className="setting">Periods {smaInput}</span>}
      </Fragment>
    );
  });
  const gaussian = settings.gaussianSettings;
  const change = (next: Partial<GaussianSettings>) => onSettings({ gaussianSettings: { ...gaussian, ...next } });
  const number = (key: keyof typeof GAUSSIAN_LIMITS, label: string) => {
    const [least, most] = GAUSSIAN_LIMITS[key];
    const commit = (field: HTMLInputElement) => {
      const n = Number(field.value);
      if (n >= least && n <= most && (key === 'multiplier' || Number.isInteger(n))) { if (n !== gaussian[key]) change({ [key]: n }); } else field.value = String(gaussian[key]);
    };
    return (
      <label className="setting" title={`${least} to ${most}`}>{label}
        <input key={gaussian[key]} defaultValue={gaussian[key]} inputMode="decimal" aria-label={`Gaussian channel: ${label}`}
          onBlur={(e) => commit(e.currentTarget)} onKeyDown={(e) => { if (e.key === 'Enter') commit(e.currentTarget); }} />
      </label>
    );
  };
  return (
    <div className="group" role="group" aria-label="Indicators">
      <b>Indicators</b>
      <div className="indicator-list">
        <div>
          <i>On the chart</i>
          {rows(false)}
          <i>Gaussian channel</i>
          <label className="setting">Source
            <select aria-label="Gaussian channel: source" value={gaussian.source} onChange={(e) => change({ source: e.target.value as GaussianSettings['source'] })}>
              {Object.entries(SOURCES).map(([s, label]) => <option key={s} value={s}>{label}</option>)}
            </select>
          </label>
          {number('poles', 'Poles')}
          {number('period', 'Sampling period')}
          {number('multiplier', 'True range multiplier')}
          <label><input type="checkbox" checked={gaussian.reducedLag} onChange={(e) => change({ reducedLag: e.target.checked })} /> Reduced lag mode</label>
          <label><input type="checkbox" checked={gaussian.fast} onChange={(e) => change({ fast: e.target.checked })} /> Fast response mode</label>
          <button disabled={JSON.stringify(gaussian) === JSON.stringify(GAUSSIAN)} onClick={() => onSettings({ gaussianSettings: GAUSSIAN })}>Default settings</button>
        </div>
        <div>
          <i>Below the chart (up to three)</i>
          {rows(true)}
          <i title={`Of the SMAs above, up to ${MAX_SMAS}`}>Disparity index of</i>
          {settings.smaPeriods.map((period) => {
            const chosen = settings.disparityPeriods.includes(period);
            return (
              <label key={period}>
                <input type="checkbox" checked={chosen} onChange={() => onSettings({ disparityPeriods: chosen ? settings.disparityPeriods.filter((p) => p !== period) : [...settings.disparityPeriods, period] })} /> SMA {period}
              </label>
            );
          })}
        </div>
      </div>
    </div>
  );
}
