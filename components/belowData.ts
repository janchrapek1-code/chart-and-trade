'use client';

import { useEffect, useState } from 'react';
import type { BelowKey, Valuation } from '@/shared/belowCharts';
import type { Candle } from '@/shared/types';
import { api } from './api';

/** What the charts below the price need: long histories for year over year and seasonality, and the valuation */
export interface BelowData {
  symbol: string;
  days: Candle[];
  weeks: Candle[];
  valuation: Valuation | null;
  /** Still reading, or what went wrong */
  note: string;
}
/** Days and weeks again after this long, for the newest close */
const AGAIN = 5 * 60_000;

export function useBelowData(symbol: string, below: BelowKey | null): BelowData | null {
  const [data, setData] = useState<BelowData | null>(null);
  useEffect(() => {
    if (!symbol || !below) { setData(null); return; }
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const empty: BelowData = { symbol, days: [], weeks: [], valuation: null, note: 'Reading…' };
    setData((old) => (old?.symbol === symbol ? old : empty));
    const load = async () => {
      try {
        if (below === 'valuation') {
          const valuation = await api<Valuation>('GET', `/valuation?symbol=${encodeURIComponent(symbol)}`);
          if (current) setData({ ...empty, valuation, note: '' });
          timer = setTimeout(load, 60 * 60_000);
          return;
        }
        const [days, weeks] = await Promise.all((['OneDay', 'OneWeek'] as const).map((interval) =>
          api<Candle[]>('GET', `/candles?symbol=${encodeURIComponent(symbol)}&interval=${interval}&count=1000`)));
        if (current) setData({ ...empty, days, weeks, note: '' });
        timer = setTimeout(load, AGAIN);
      } catch (e) {
        if (!current) return;
        setData((old) => ({ ...(old?.symbol === symbol ? old : empty), note: `Could not be read, trying again: ${(e as Error).message}` }));
        timer = setTimeout(load, 30_000);
      }
    };
    void load();
    return () => { current = false; clearTimeout(timer); };
  }, [symbol, below]);
  return data?.symbol === symbol ? data : null;
}
