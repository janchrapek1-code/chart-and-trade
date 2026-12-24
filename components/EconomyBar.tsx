'use client';

import { useEffect, useMemo, useState } from 'react';
import { ECONOMY_LAYERS, type EconomyLayer, type EconomyPeriod, type EconomyPeriods } from '@/shared/economy';
import { api } from './api';

/** Which periods are shaded below economic charts: kept in the browser (etoro-trading-economy-layers), recessions on at first */
const KEY = 'etoro-trading-economy-layers';
const ORDER: EconomyLayer[] = ['balance', 'rates', 'recessions'];

function chosen(): EconomyLayer[] {
  const first = ECONOMY_LAYERS.filter((l) => l.on).map((l) => l.key);
  if (typeof localStorage === 'undefined') return first;
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? 'null') as EconomyLayer[] | null;
    return kept ? ECONOMY_LAYERS.map((l) => l.key).filter((k) => kept.includes(k)) : first;
  } catch { return first; }
}

/** The shaded periods of the chosen layers (balance sheet below, recessions on top), read once when an economic chart is open */
export function useEconomy(active: boolean): { periods: EconomyPeriod[]; layers: EconomyLayer[]; toggle: (key: EconomyLayer) => void } {
  const [layers, setLayers] = useState<EconomyLayer[]>(chosen);
  const [found, setFound] = useState<EconomyPeriods | null>(null);
  useEffect(() => {
    if (!active || found) return;
    let gone = false;
    api<EconomyPeriods>('GET', '/economy').then((p) => { if (!gone && p.recessions.length) setFound(p); }, () => {});
    return () => { gone = true; };
  }, [active, found]);
  const toggle = (key: EconomyLayer) => setLayers((old) => {
    const next = old.includes(key) ? old.filter((k) => k !== key) : [...old, key];
    localStorage.setItem(KEY, JSON.stringify(next));
    return next;
  });
  // With both of the Fed's, its rates take the upper half and its balance sheet the lower one
  const periods = useMemo(() => {
    if (!found) return [];
    const both = layers.includes('rates') && layers.includes('balance');
    return ORDER.filter((k) => layers.includes(k)).flatMap((k) => (both && k !== 'recessions' ? found[k].map((p) => ({ ...p, half: k === 'rates' ? 'upper' as const : 'lower' as const })) : found[k]));
  }, [found, layers]);
  return { periods, layers, toggle };
}

export function EconomyBar({ layers, onToggle }: { layers: EconomyLayer[]; onToggle: (key: EconomyLayer) => void }) {
  return (
    <div className="economy-bar" role="group" aria-label="Highlight periods">
      <span className="muted">Highlight</span>
      {ECONOMY_LAYERS.map((l) => (
        <label key={l.key} title={l.hint}>
          <input type="checkbox" checked={layers.includes(l.key)} onChange={() => onToggle(l.key)} /> {l.name}
        </label>
      ))}
    </div>
  );
}
