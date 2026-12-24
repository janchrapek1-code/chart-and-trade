import { SOURCES, type GaussianSettings, type Period } from './studies';
import type { Interval } from './types';

// Which indicators there are, and which of them are on the chart

/** area: chart = over the bars, lower = below the chart, bars = how the bars look */
/** noValues = says no values at the mouse, so it has no eye */
interface Entry { key: string; button: string; name: string; area: 'chart' | 'lower' | 'bars'; hint: string; line?: boolean; noValues?: boolean }
export const INDICATORS = [
  { key: 'sma', button: 'SMA', name: 'Moving averages', area: 'chart', line: true, hint: 'Moving averages. Dotted: how they go on if the price stays where it is. Green and red dots: 50/200 crosses (large) and 20/50 crosses (small), also those expected on the dotted part.' },
  { key: 'ema', button: 'EMA 21', name: '21-EMA', area: 'chart', hint: 'Exponential moving average of 21 bars. The space between it and the 20-SMA is filled while both are shown.' },
  { key: 'bb', button: 'BB', name: 'Bollinger bands', area: 'chart', hint: 'Bollinger Bands, 20 periods' },
  { key: 'bbHigh', button: 'HTF BB', name: 'Bollinger bands on higher timeframe', area: 'chart', hint: 'Bollinger bands on higher timeframe: those of days on 1h, of weeks on 1D, of months on 1W' },
  { key: 'smaHigh', button: 'HTF SMA', name: 'SMAs on higher timeframe', area: 'chart', hint: 'SMAs on higher timeframe: those of days on 1h, of weeks on 1D, of months on 1W, with the periods of the SMAs' },
  { key: 'gaussian', button: 'GC', name: 'Gaussian channel', area: 'chart', hint: 'Gaussian channel: the filtered price with the filtered true range above and below it' },
  { key: 'keltner', button: 'KC', name: 'Keltner channel', area: 'chart', hint: 'Keltner channel: the 20-bar exponential average, with 2 times the average true range of 10 bars above and below it' },
  { key: 'guppy', button: 'Guppy', name: 'SuperGuppy', area: 'chart', hint: 'SuperGuppy: 11 fast averages (EMA 3 to 23) and 16 slow ones (EMA 25 to 70). Slow ones: green while each is above the next slower one, red while each is below it, grey otherwise. Fast ones: aqua while both groups are green in that way, blue while both are red, grey otherwise.' },
  { key: 'gann', button: 'Swing', name: 'Gann swing line', area: 'chart', hint: 'Gann swing line on closes: it follows each higher close up and turns down after 2 lower closes in a row (and the other way). Its last leg can still move.', noValues: true },
  { key: 'heikin', button: 'HA', name: 'Heikin-Ashi', area: 'bars', hint: 'Heikin-Ashi: average candles, on which trends are easier to see. Indicators, closed positions and the price label go by the real prices.' },
  { key: 'rsi', button: 'RSI', name: 'RSI', area: 'lower', hint: 'RSI, 14 periods. Dotted: its level now. Filled: where it was at least as overbought or oversold as now; the mouse there marks those bars on the chart. Green and red lines: bullish and bearish divergences between swings of the closes, the same as the W column\'s (a lower close at a swing low with a higher low of the RSI, or the other way).' },
  { key: 'macd', button: 'MACD', name: 'MACD', area: 'lower', hint: 'MACD 12, 26, 9. The dot after the newest bar: where it will cross its signal if the price stays where it is.' },
  { key: 'squeeze', button: 'SQZ', name: 'Squeeze Momentum', area: 'lower', hint: 'Squeeze Momentum (LazyBear): the histogram is the momentum, green above zero and red below, bright while it moves away from zero and dark while it comes back. The crosses on the zero line: black (white in dark mode) while the Bollinger bands are inside the Keltner channel (a squeeze), grey while they are outside it, blue otherwise.' },
  { key: 'streak', button: 'Streak', name: 'Streak', area: 'lower', hint: 'Bars in a row that closed higher (green) or lower (red) than the one before. Bright, with dots: only while 3 or more are in a row, or 1–2 the other way right after 3 or more, every time that the same happened before.' },
  { key: 'volume', button: 'Vol', name: 'Volume', area: 'lower', hint: 'Volume, where eToro or the source of the prices has it. For crypto in USD, from the biggest exchange that has the coin.' },
  { key: 'disparity', button: 'DI', name: 'Disparity index', area: 'lower', hint: 'Disparity index: the price as a multiple of the moving averages that are chosen for it' },
  { key: 'feargreed', button: 'F&G', name: 'Fear & Greed', area: 'lower', hint: 'Fear & Greed, 0 (extreme fear) to 100 (extreme greed), daily. Coins: the Crypto Fear & Greed Index of alternative.me. Everything else: an estimate of CNN\'s index for US stocks by its method (S&P 500 momentum, 52-week highs and lows and breadth of its shares, junk bond spread, VIX, stocks against Treasury bonds; without the put/call ratio), as CNN\'s can\'t be read by apps.' },
  { key: 'volatility', button: 'RV', name: 'Realized volatility', area: 'lower', hint: 'Realized volatility: how much the price really moved, per year in percent, on the scale of the VIX. Yellow: more than 0.3 standard deviations above what is normal for it (as in most selloffs with extreme fear). Green: more than 2 (panic, euphoria).' },
] as const satisfies readonly Entry[];

export type IndicatorKey = (typeof INDICATORS)[number]['key'];
/** Heikin-Ashi is a setting of its own */
export type SwitchKey = Exclude<IndicatorKey, 'heikin'>;
export type LowerKey = Extract<(typeof INDICATORS)[number], { area: 'lower' }>['key'];
export const LOWER: readonly LowerKey[] = INDICATORS.flatMap((i) => (i.area === 'lower' ? [i.key] : []));
export const SWITCHES: readonly SwitchKey[] = INDICATORS.flatMap((i) => (i.key === 'heikin' ? [] : [i.key]));
export const isLower = (key: IndicatorKey): key is LowerKey => (LOWER as readonly string[]).includes(key);
/** Panes below the chart at once */
export const MAX_LOWER = 3;
export const MAX_SMAS = 6;
/** In the top bar until the user chooses */
export const STARRED: IndicatorKey[] = ['sma', 'heikin', 'bb', 'rsi', 'macd', 'streak'];

/** Whose averages and bands can be shown on this interval */
export const higherOf = (interval: Interval): { period: Period; interval: 'OneDay' | 'OneWeek' | 'OneMonth'; label: string } | null =>
  interval === 'OneHour' ? { period: 'day', interval: 'OneDay', label: '1D' }
    : interval === 'OneDay' ? { period: 'week', interval: 'OneWeek', label: '1W' }
      : interval === 'OneWeek' ? { period: 'month', interval: 'OneMonth', label: '1M' } : null;

/**
 * As the screenshot from the user (Close, 4 poles, reduced lag), with the period, multiplier and fast response that caught the swings of SPX, BTC, gas,
 * gold and USD/PLN best on 1W, 1D and 4h (4 poles, 144, 4.14 caught 23 % of them, these 88 %).
 */
export const GAUSSIAN: GaussianSettings = { source: 'close', poles: 4, period: 55, multiplier: 2, reducedLag: true, fast: true };
export const GAUSSIAN_LIMITS = { poles: [1, 9], period: [2, 1000], multiplier: [0.1, 20] } as const;

export interface IndicatorSettings extends Record<SwitchKey, boolean> {
  smaPeriods: number[];
  /** Those below the chart, from the top to the bottom */
  order: LowerKey[];
  /** Of the SMAs, those that the disparity index takes */
  disparityPeriods: number[];
  gaussianSettings: GaussianSettings;
}
export const DEFAULT_INDICATORS: IndicatorSettings = {
  sma: true, ema: false, bb: true, bbHigh: false, smaHigh: false, gaussian: false, keltner: false, guppy: false, gann: false,
  rsi: true, macd: true, squeeze: false, streak: true, volume: false, disparity: false, volatility: false, feargreed: false,
  smaPeriods: [20, 50, 100, 200], order: [...LOWER], disparityPeriods: [50, 200], gaussianSettings: GAUSSIAN,
};

/** The saved settings, or what can be used of them: they can come from a backup or another version */
export function readIndicators(saved: unknown): IndicatorSettings {
  const given = (typeof saved === 'object' && saved ? saved : {}) as Record<string, any>;
  const out: IndicatorSettings = { ...DEFAULT_INDICATORS };
  for (const key of SWITCHES) if (typeof given[key] === 'boolean') out[key] = given[key];
  const periods = (list: unknown): number[] | null =>
    (Array.isArray(list) ? [...new Set<number>(list.filter((n) => Number.isInteger(n) && n >= 2 && n <= 500))].slice(0, MAX_SMAS) : null);
  const smas = periods(given.smaPeriods);
  if (smas?.length) {
    // Settings from before Bollinger Bands existed: add the 20- and 100-period averages once
    out.smaPeriods = given.bb === undefined ? [...new Set([...smas, 20, 100])].sort((a, b) => a - b).slice(0, MAX_SMAS) : smas;
  }
  out.disparityPeriods = periods(given.disparityPeriods) ?? out.disparityPeriods;
  const order = Array.isArray(given.order) ? [...new Set<LowerKey>(given.order.filter((k: LowerKey) => LOWER.includes(k)))] : [];
  out.order = [...order, ...LOWER.filter((k) => !order.includes(k))];
  const g = given.gaussianSettings;
  if (typeof g === 'object' && g) {
    const next = { ...GAUSSIAN };
    if (Object.hasOwn(SOURCES, g.source)) next.source = g.source;
    for (const key of ['poles', 'period', 'multiplier'] as const) {
      const [least, most] = GAUSSIAN_LIMITS[key];
      if (g[key] >= least && g[key] <= most && (key === 'multiplier' || Number.isInteger(g[key]))) next[key] = g[key];
    }
    for (const key of ['reducedLag', 'fast'] as const) if (typeof g[key] === 'boolean') next[key] = g[key];
    out.gaussianSettings = next;
  }
  return out;
}

/** Those below the chart on a ticker and timeframe, from the top: the pinned ones always, the others as far as there is room */
export function lowerShown(settings: IndicatorSettings, pinned: readonly IndicatorKey[]): LowerKey[] {
  let room = MAX_LOWER - settings.order.filter((k) => pinned.includes(k)).length;
  return settings.order.filter((k) => pinned.includes(k) || (settings[k] && room-- > 0));
}

/**
 * Opens one below the others. If there are three, the lowest that isn't pinned is hidden, and so is what the pins keep off this chart
 * anyway, as it would take the new one's place. null = all three are pinned.
 */
export function openLower(settings: IndicatorSettings, key: LowerKey, pinned: readonly IndicatorKey[]): IndicatorSettings | null {
  const now = lowerShown(settings, pinned);
  if (now.includes(key)) return { ...settings, [key]: true };
  const next = { ...settings, [key]: true, order: [...settings.order.filter((k) => k !== key), key] };
  if (now.length >= MAX_LOWER) {
    const lowest = [...now].reverse().find((k) => !pinned.includes(k));
    if (!lowest) return null;
    next[lowest] = false;
  }
  for (const k of LOWER) if (k !== key && settings[k] && !now.includes(k)) next[k] = false;
  return next;
}

/** Changes places with the one shown above (-1) or below (1) */
export function moveLower(settings: IndicatorSettings, shown: readonly LowerKey[], key: LowerKey, by: -1 | 1): IndicatorSettings {
  const other = shown[shown.indexOf(key) + by];
  if (!other || !shown.includes(key)) return settings;
  return { ...settings, order: settings.order.map((k) => (k === key ? other : k === other ? key : k)) };
}
