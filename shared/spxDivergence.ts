import { closeSwings, swingParams } from './columns';
import type { Candle } from './types';

/**
 * Divergences from the S&P 500 (the user's wish, 2026-12-19, with TradingView's arrows as the example): bearish where the
 * ticker's swing high is lower than its swing high before while SPX's close near it is higher than near the one before;
 * bullish, the mirror case, where the ticker makes a higher low while SPX makes a lower low. Swings are the ticker's swings of
 * closes (`closeSwings()`, the W column's settings); SPX's high (low) is its highest (lowest) close within as many bars on
 * each side as a swing needs after it.
 */
export interface SpxDivergence {
  kind: 'bearish' | 'bullish';
  from: number; to: number;
  /** The ticker's closes at the two swings */
  closes: [number, number];
  /** SPX's highest (lowest) closes near them */
  spx: [number, number];
}

/** SPX's close for each bar: of the last SPX bar that began before the bar ended, none before SPX's first */
export function spxAligned(bars: Pick<Candle, 'time'>[], spx: Pick<Candle, 'time' | 'close'>[], seconds: number): (number | null)[] {
  const sorted = [...spx].sort((a, b) => a.time - b.time);
  let j = -1;
  return bars.map((b) => {
    while (j + 1 < sorted.length && sorted[j + 1].time < b.time + seconds) j++;
    return j >= 0 ? sorted[j].close : null;
  });
}

export function spxDivergences(bars: Pick<Candle, 'time' | 'close'>[], spx: (number | null)[]): SpxDivergence[] {
  const reach = swingParams().right;
  const near = (index: number, high: boolean) => {
    const values = spx.slice(Math.max(0, index - reach), index + reach + 1).filter((v): v is number => v !== null);
    return values.length ? (high ? Math.max(...values) : Math.min(...values)) : null;
  };
  const out: SpxDivergence[] = [];
  const swings = closeSwings(bars);
  for (const kind of ['high', 'low'] as const) {
    const list = swings.filter((s) => s.kind === kind);
    for (let n = 1; n < list.length; n++) {
      const [a, b] = [list[n - 1].index, list[n].index];
      const [x, y] = [bars[a].close, bars[b].close];
      const [p, q] = [near(a, kind === 'high'), near(b, kind === 'high')];
      if (p === null || q === null) continue;
      if (kind === 'high' ? y < x && q > p : y > x && q < p) out.push({ kind: kind === 'high' ? 'bearish' : 'bullish', from: a, to: b, closes: [x, y], spx: [p, q] });
    }
  }
  return out.sort((m, n) => m.from - n.from);
}
