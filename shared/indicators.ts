/** Every function returns an array aligned with its input; null where there isn't enough data yet. */
export type Series = (number | null)[];

export function sma(values: number[], period: number): Series {
  let sum = 0;
  return values.map((v, i) => {
    sum += v;
    if (i >= period) sum -= values[i - period];
    return i >= period - 1 ? sum / period : null;
  });
}

/** Bars after the newest that the averages' projection and other look-aheads reach */
export const BARS_AHEAD = 50;

/** The average for the next bars if the price stays where it is: old prices drop out, the last one takes their place. */
export function smaAhead(values: number[], period: number, bars: number): number[] {
  if (values.length < period) return [];
  const last = values[values.length - 1];
  return sma([...values.slice(-period), ...Array<number>(bars).fill(last)], period).slice(period) as number[];
}

// Adding and subtracting prices leaves tiny errors, which are no difference
const same = (a: number, b: number) => Math.abs(a - b) <= Math.abs(b) * 1e-9;

/** Where `fast` crosses `slow`: between the bar before `index` and `index`. up = fast is above afterwards. */
export function crosses(fast: Series, slow: Series): { index: number; up: boolean }[] {
  const found: { index: number; up: boolean }[] = [];
  let side = 0;
  fast.forEach((f, index) => {
    const s = slow[index];
    if (f === null || s === null) return;
    const now = same(f, s) ? 0 : Math.sign(f - s);
    if (now && side && now !== side) found.push({ index, up: now > 0 });
    side = now || side;
  });
  return found;
}

/**
 * A projection up to where it becomes flat for good, as it then has only the last price in it. That part isn't drawn, so it
 * has no crosses either. newest = the average at the newest bar.
 */
export function untilFlat(ahead: number[], newest: number): number[] {
  let end = ahead.length;
  while (end > 1 && same(ahead[end - 2], ahead[end - 1])) end--;
  return end === 1 && same(newest, ahead[0]) ? [] : ahead.slice(0, end);
}

/**
 * The first cross of the fast average over the slow one that the projection expects (the chart's dots on the dotted part):
 * up = the fast one goes above, bars = how many bars after the newest. null if none is expected within `ahead` bars.
 */
export function crossAhead(closes: number[], fast: number, slow: number, ahead = BARS_AHEAD): { up: boolean; bars: number } | null {
  const whole = (period: number): Series => {
    const average = sma(closes, period);
    const next = smaAhead(closes, period, ahead);
    const moving = next.length ? untilFlat(next, average[average.length - 1]!) : [];
    return [...average, ...moving, ...Array<null>(ahead - moving.length).fill(null)];
  };
  const found = crosses(whole(fast), whole(slow)).find((c) => c.index >= closes.length);
  return found ? { up: found.up, bars: found.index - closes.length + 1 } : null;
}

/** How many bars in a row closed higher (3) or lower (-3) than the one before. An unchanged close is 0 and ends the row. */
export function streaks(closes: number[]): Series {
  let count = 0;
  return closes.map((close, i) => {
    if (i === 0) return null;
    const step = Math.sign(close - closes[i - 1]);
    count = step && Math.sign(count) === step ? count + step : step;
    return count;
  });
}

/**
 * Bars like the newest worth telling, as the watchlist's streak column has them: a row of 3 or more (every row that became
 * as long, in the same direction), or 1–2 the other way directly after such a row (every time that the same row was followed
 * by as many). ends = the bar that completed each, bars = all bars of each, the row before included. Nothing otherwise.
 */
export function streakEvents(values: Series): { ends: number[]; bars: number[] } {
  const now = values.at(-1) ?? 0;
  const ends: number[] = [];
  const bars: number[] = [];
  if (Math.abs(now) >= 3) {
    values.forEach((v, i) => { if (v === now) { ends.push(i); for (let n = 0; n < Math.abs(now); n++) bars.push(i - n); } });
  } else if (Math.abs(now) >= 1) {
    const k = Math.abs(now);
    const before = values.at(-1 - k) ?? 0;
    if (Math.abs(before) >= 3 && Math.sign(before) !== Math.sign(now)) {
      values.forEach((v, i) => {
        if (v !== now || values[i - k] !== before) return;
        ends.push(i);
        for (let n = 0; n < k + Math.abs(before); n++) bars.push(i - n);
      });
    }
  }
  return { ends, bars };
}

/**
 * What hollow candles tell, in four colours. Closed higher than the bar before: green, or blue if it fell since its open.
 * Closed lower: red, or orange if it rose since its open.
 */
export function candleTone(c: { open: number; close: number }, before?: { close: number }): 'green' | 'blue' | 'orange' | 'red' {
  const rose = c.close >= c.open;
  const higher = before ? c.close >= before.close : rose;
  return higher ? (rose ? 'green' : 'blue') : rose ? 'orange' : 'red';
}

/** Whether each bar of a histogram is on its way back to zero: closer to it than the one before, on the same side */
export const shrinking = (values: Series): boolean[] => values.map((v, i) => {
  const before = values[i - 1];
  return v !== null && before !== null && before !== undefined && v >= 0 === before >= 0 && Math.abs(v) < Math.abs(before);
});

/**
 * Stretches in which the RSI was at least as far from 50 as it is now, on the same side, including the newest one.
 * `peak` is the farthest bar of each. Values count as equal when they look equal with two decimals.
 */
export function rsiExtremes(values: Series): { over: boolean; stretches: { from: number; to: number; peak: number }[] } {
  const cents = values.map((v) => (v === null ? null : Math.round(v * 100) - 5000));
  const now = cents.at(-1) ?? 0;
  const side = Math.sign(now);
  const stretches: { from: number; to: number; peak: number }[] = [];
  if (side) cents.forEach((v, i) => {
    if (v === null || v * side < now * side) return;
    const last = stretches.at(-1);
    if (last?.to !== i - 1) stretches.push({ from: i, to: i, peak: i });
    else {
      last.to = i;
      if (v * side > cents[last.peak]! * side) last.peak = i;
    }
  });
  return { over: side > 0, stretches };
}

/** Standard deviation of the last `period` values around their average (as TradingView's Bollinger Bands use it). */
export function deviation(values: number[], period: number): Series {
  const average = sma(values, period);
  return values.map((_, i) => {
    const m = average[i];
    if (m === null) return null;
    let sum = 0;
    for (let k = i - period + 1; k <= i; k++) sum += (values[k] - m) ** 2;
    return Math.sqrt(sum / period);
  });
}

/** Line width by period: 1 px for 20, 2 px for 50, 3 px for 100, 4 px above that. */
export const smaWidth = (period: number): 1 | 2 | 3 | 4 => (period <= 20 ? 1 : period <= 50 ? 2 : period <= 100 ? 3 : 4);

/** EMA seeded with the SMA of the first `period` values. */
export function ema(values: number[], period: number): Series {
  const k = 2 / (period + 1);
  let prev: number | null = null;
  let sum = 0;
  return values.map((v, i) => {
    if (prev === null) {
      sum += v;
      if (i === period - 1) prev = sum / period;
    } else {
      prev = v * k + prev * (1 - k);
    }
    return prev;
  });
}

/** RSI with Wilder's smoothing. */
export function rsi(values: number[], period = 14): Series {
  let gain = 0;
  let loss = 0;
  return values.map((v, i) => {
    if (i === 0) return null;
    const change = v - values[i - 1];
    const up = Math.max(change, 0);
    const down = Math.max(-change, 0);
    if (i <= period) {
      gain += up / period;
      loss += down / period;
      if (i < period) return null;
    } else {
      gain = (gain * (period - 1) + up) / period;
      loss = (loss * (period - 1) + down) / period;
    }
    if (loss === 0) return gain === 0 ? 50 : 100;
    return 100 - 100 / (1 + gain / loss);
  });
}

export function macd(values: number[], fast = 12, slow = 26, signalPeriod = 9) {
  const f = ema(values, fast);
  const s = ema(values, slow);
  const line: Series = values.map((_, i) => (f[i] !== null && s[i] !== null ? f[i]! - s[i]! : null));
  const start = line.findIndex((v) => v !== null);
  const signal: Series = values.map(() => null);
  if (start >= 0) ema(line.slice(start) as number[], signalPeriod).forEach((v, i) => { signal[start + i] = v; });
  const histogram: Series = line.map((v, i) => (v !== null && signal[i] !== null ? v - signal[i]! : null));
  return { line, signal, histogram };
}
