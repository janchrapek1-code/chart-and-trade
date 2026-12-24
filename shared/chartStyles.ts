import type { LineStyle, Side } from './types';

/** How one thing on the chart is drawn. color = "#rrggbb", "auto" (black or white) or "theme:…" (a colour of the light or dark theme); opacity in percent. */
export interface ElementStyle { color: string; opacity: number; width: number; line: LineStyle }
export type StyleProp = keyof ElementStyle;
/** What the user changed, by element. light = another colour in light mode; without it, color is for both. */
export type CustomStyle = Partial<ElementStyle> & { light?: string };
export type ChartStyles = Record<string, CustomStyle>;
/** follows = the element whose colour it has until it gets its own */
interface Element { key: string; name: string; section: string; def: Partial<ElementStyle>; follows?: string }

const BASE: ElementStyle = { color: '#5b9dff', opacity: 100, width: 1, line: 'solid' };
const GREEN = '#2fb380';
const RED = '#ef6461';

/** Of each side separately, though most start alike. An element can only be given what its default has. */
const trade = (side: Side, section: string): Element[] => {
  const own = side === 'buy' ? GREEN : RED;
  const levels = (key: string, name: string, line: LineStyle, stop: LineStyle): Element[] => [
    { key: `${side}.${key}`, name, section, def: { color: own, opacity: 100, width: 1, line } },
    { key: `${side}.${key}.stopLoss`, name: `${name}: stop loss`, section, def: { color: '#673ab7', opacity: 100, width: 4, line: stop } },
    ...(key === 'position' ? [{ key: `${side}.${key}.marginStop`, name: `${name}: stop loss with added margin`, section, def: { color: '#9c27b0', opacity: 100, width: 4, line: stop } }] : []),
    { key: `${side}.${key}.takeProfit`, name: `${name}: take profit`, section, def: { color: '#3b82f6', opacity: 100, width: 1, line: line === 'dotted' ? 'dotted' : 'dashed' } },
  ];
  return [
    ...levels('position', 'Open position', 'solid', 'solid'), ...levels('order', 'Order', 'dashed', 'dashed'), ...levels('waiting', 'Waiting list', 'dotted', 'dotted'),
    { key: `${side}.close.profit`, name: 'Closed in profit: arrow', section, def: { color: GREEN, opacity: 50 } },
    { key: `${side}.close.loss`, name: 'Closed at a loss: arrow', section, def: { color: RED, opacity: 50 } },
    { key: `${side}.close.stopped`, name: 'Closed by stop loss at a loss: arrow', section, def: { color: '#9c27b0', opacity: 50 } },
    { key: `${side}.closeRay`, name: 'Closed: ray', section, def: { color: '#3b82f6', opacity: 100, width: 1, line: 'solid' } },
    { key: `${side}.closeRay.stopped`, name: 'Closed by stop loss at a loss: ray', section, def: { color: '#3b82f6', opacity: 100, width: 3, line: 'solid' } },
  ];
};

export const CHART_ELEMENTS: Element[] = [
  ...([
    ['bar.green', 'Closed higher, rose since its open', GREEN], ['bar.blue', 'Closed higher, fell since its open', '#3b82f6'],
    ['bar.orange', 'Closed lower, rose since its open', '#ff9f2e'], ['bar.red', 'Closed lower, fell since its open', RED],
    ['heikin.up', 'Heikin-Ashi, rising', GREEN], ['heikin.down', 'Heikin-Ashi, falling', RED],
  ].map(([key, name, color]) => ({ key, name, section: 'Bars', def: { color, opacity: 100 } }))),
  // Their own settings (the user's wish, 2026-12-21), with the colours of the other bars until changed
  ...([
    ['green', 'bar.green', 'Closed higher, rose since its open', GREEN], ['blue', 'bar.blue', 'Closed higher, fell since its open', '#3b82f6'],
    ['orange', 'bar.orange', 'Closed lower, rose since its open', '#ff9f2e'], ['red', 'bar.red', 'Closed lower, fell since its open', RED],
    ['heikin.up', 'heikin.up', 'Heikin-Ashi, rising', GREEN], ['heikin.down', 'heikin.down', 'Heikin-Ashi, falling', RED],
  ].map(([key, follows, name, color]) => ({ key: `weekend.${key}`, name, section: 'Weekend bars (1D)', follows, def: { color, opacity: 50 } }))),
  { key: 'line', name: 'Line of economic data', section: 'Bars', def: { color: '#4dabf7', opacity: 100, width: 2, line: 'solid' } },
  { key: 'priceLine', name: 'Line at the current price', section: 'Bars', def: { width: 1, line: 'dashed' } },

  { key: 'grid', name: 'Grid', section: 'Chart', def: { color: 'theme:grid', opacity: 100, line: 'solid' } },
  { key: 'crosshair', name: 'Crosshair', section: 'Chart', def: { color: '#9598a1', opacity: 100, width: 1, line: 'dashed' } },
  { key: 'firstFriday', name: 'Date label on the first Friday of a month', section: 'Chart', def: { color: '#d32f2f' } },
  { key: 'session.pre', name: 'Before regular hours (US shares, up to 4h): background', section: 'Chart', def: { color: '#ff9800', opacity: 8 } },
  { key: 'session.post', name: 'After regular hours (US shares, up to 4h): background', section: 'Chart', def: { color: '#2962ff', opacity: 10 } },
  { key: 'economy.recession', name: 'Economic charts: recessions (background)', section: 'Chart', def: { color: '#9598a1', opacity: 22 } },
  { key: 'economy.hike', name: 'Economic charts: Fed hiking cycle (background)', section: 'Chart', def: { color: '#ef5350', opacity: 14 } },
  { key: 'economy.cut', name: 'Economic charts: Fed cutting cycle (background)', section: 'Chart', def: { color: '#26a69a', opacity: 14 } },
  { key: 'economy.rising', name: 'Economic charts: Fed balance sheet rising (background)', section: 'Chart', def: { color: '#26a69a', opacity: 12 } },
  { key: 'economy.flat', name: 'Economic charts: Fed balance sheet flat (background)', section: 'Chart', def: { color: '#ffc90e', opacity: 10 } },
  { key: 'economy.falling', name: 'Economic charts: Fed balance sheet falling (background)', section: 'Chart', def: { color: '#ef5350', opacity: 12 } },
  { key: 'session.night', name: 'Overnight, weekends and holidays (US shares, up to 4h): background', section: 'Chart', def: { color: '#7e57c2', opacity: 12 } },
  { key: 'alarm', name: 'Alarm', section: 'Chart', def: { color: '#f59e0b', opacity: 100, width: 1, line: 'dotted' } },
  { key: 'orderAlarm', name: 'Alarm that waits for its order', section: 'Chart', def: { color: '#f59e0b', opacity: 50, width: 1, line: 'dotted' } },
  { key: 'bep.open', name: 'Breakeven of the open positions', section: 'Chart', def: { color: '#facc15', opacity: 100, width: 2, line: 'dashed' } },
  { key: 'bep.all', name: 'Breakeven with the closed positions', section: 'Chart', def: { color: '#facc15', opacity: 100, width: 2, line: 'solid' } },
  { key: 'expiry', name: 'Expiry of the nearest future', section: 'Chart', def: { color: '#c77b30', opacity: 90, width: 1, line: 'dashed' } },
  { key: 'zacks', name: 'Day chosen in the Zacks tab', section: 'Chart', def: { color: '#9575cd', opacity: 45, width: 6, line: 'solid' } },
  { key: 'firstClose', name: 'First position for realized P/L', section: 'Chart', def: { color: '#9aa3b5', opacity: 100, width: 1, line: 'dashed' } },
  { key: 'gamma', name: 'S&P 500: gamma', section: 'Chart', def: { color: '#ff9800', opacity: 100, width: 2, line: 'dotted' } },
  { key: 'collar', name: 'S&P 500: JPM collar', section: 'Chart', def: { color: '#2196f3', opacity: 100, width: 2, line: 'dotted' } },

  ...['#ff9800', '#26c6da', '#ec407a', '#9ccc65', '#ab47bc', '#8d6e63'].map((color, i) => ({ key: `compare.${i + 1}`, name: `Compared symbol ${i + 1}`, section: 'Chart', def: { color, opacity: 100, width: 2, line: 'solid' as const } })),

  ...([['sma.1', 'SMA up to 20 periods', 1], ['sma.2', 'SMA of 21 to 50 periods', 2], ['sma.3', 'SMA of 51 to 100 periods', 3], ['sma.4', 'SMA of more than 100 periods', 4]] as const)
    .map(([key, name, width]) => ({ key, name, section: 'Indicators', def: { color: 'theme:sma', opacity: width === 1 ? 100 : 50, width, line: 'solid' as const } })),
  { key: 'smaHigh', name: 'SMAs on higher timeframe (as wide as the SMAs)', section: 'Indicators', def: { color: 'theme:sma', opacity: 50, line: 'dashed' } },
  { key: 'cross.up', name: 'SMA crosses upwards: dot', section: 'Indicators', def: { color: '#1f8a61', opacity: 100 } },
  { key: 'cross.down', name: 'SMA crosses downwards: dot', section: 'Indicators', def: { color: '#bd3936', opacity: 100 } },
  { key: 'bb.2', name: 'Bollinger Bands, 2 deviations', section: 'Indicators', def: { color: '#5b9dff', opacity: 100, width: 1, line: 'solid' } },
  { key: 'bb.1', name: 'Bollinger Bands, 1 deviation', section: 'Indicators', def: { color: '#5b9dff', opacity: 20, width: 1, line: 'solid' } },
  { key: 'bbHigh.2', name: 'Bollinger bands on higher timeframe, 2 deviations', section: 'Indicators', def: { color: '#5b9dff', opacity: 50, width: 1, line: 'dashed' } },
  { key: 'bbHigh.1', name: 'Bollinger bands on higher timeframe, 1 deviation', section: 'Indicators', def: { color: '#5b9dff', opacity: 10, width: 1, line: 'dashed' } },
  { key: 'ema21', name: '21-EMA', section: 'Indicators', def: { color: '#ff9800', opacity: 100, width: 1, line: 'solid' } },
  { key: 'ema21.fill', name: 'Between the 21-EMA and the 20-SMA', section: 'Indicators', def: { color: '#ff9800', opacity: 20 } },
  { key: 'gaussian', name: 'Gaussian channel', section: 'Indicators', def: { color: '#006064', opacity: 100, width: 2, line: 'solid' } },
  { key: 'keltner', name: 'Keltner channel: its bands', section: 'Indicators', def: { color: '#8e6bd8', opacity: 100, width: 1, line: 'solid' } },
  { key: 'keltner.middle', name: 'Keltner channel: middle', section: 'Indicators', def: { color: '#8e6bd8', opacity: 50, width: 1, line: 'solid' } },
  ...([['fastUp', 'fast, upwards', '#0097a7'], ['fastDown', 'fast, downwards', '#2962ff'], ['fastNone', 'fast, otherwise', '#808080'], ['slowUp', 'slow, upwards', '#2e9e44'], ['slowDown', 'slow, downwards', '#e53935'], ['slowNone', 'slow, otherwise', '#808080']]
    .map(([key, name, color]) => ({ key: `guppy.${key}`, name: `SuperGuppy: ${name}`, section: 'Indicators', def: { color, opacity: 80, width: 1, line: 'solid' as const } }))),
  { key: 'gann', name: 'Gann swing line', section: 'Indicators', def: { color: 'auto', opacity: 70, width: 1, line: 'solid' } },
  { key: 'rsi', name: 'RSI', section: 'Indicators', def: { color: '#c586e8', opacity: 100, width: 1, line: 'solid' } },
  { key: 'rsi.over', name: 'RSI as high as now', section: 'Indicators', def: { color: RED, opacity: 100 } },
  { key: 'rsi.under', name: 'RSI as low as now', section: 'Indicators', def: { color: GREEN, opacity: 100 } },
  { key: 'rsi.levels', name: 'RSI: lines at 30 and 70', section: 'Indicators', def: { color: '#7f8aa3', opacity: 100, width: 1, line: 'dashed' } },
  { key: 'rsi.now', name: 'RSI: its level now (red or green, as above)', section: 'Indicators', def: { opacity: 100, width: 1, line: 'dotted' } },
  { key: 'rsi.overFill', name: 'RSI as high as now: area', section: 'Indicators', def: { color: RED, opacity: 30 } },
  { key: 'rsi.underFill', name: 'RSI as low as now: area', section: 'Indicators', def: { color: GREEN, opacity: 30 } },
  { key: 'rsi.overRange', name: 'RSI as high as now: bars on the chart, on hover', section: 'Indicators', def: { color: RED, opacity: 18 } },
  { key: 'rsi.underRange', name: 'RSI as low as now: bars on the chart, on hover', section: 'Indicators', def: { color: GREEN, opacity: 18 } },
  { key: 'rsi.bullDivergence', name: 'RSI bullish divergence: lower low of the price, higher low of the RSI', section: 'Indicators', def: { color: GREEN, opacity: 50, width: 2, line: 'solid' } },
  { key: 'rsi.bearDivergence', name: 'RSI bearish divergence: higher high of the price, lower high of the RSI', section: 'Indicators', def: { color: RED, opacity: 50, width: 2, line: 'solid' } },
  { key: 'macd', name: 'MACD', section: 'Indicators', def: { color: '#5b9dff', opacity: 100, width: 1, line: 'solid' } },
  { key: 'macd.signal', name: 'MACD: signal', section: 'Indicators', def: { color: '#e5b454', opacity: 100, width: 1, line: 'solid' } },
  ...([['macd.up', 'above zero, growing', GREEN], ['macd.upBack', 'above zero, shrinking', '#a5dfc8'], ['macd.down', 'below zero, growing', RED], ['macd.downBack', 'below zero, shrinking', '#f8bcc6']]
    .map(([key, name, color]) => ({ key, name: `MACD bars ${name}`, section: 'Indicators', def: { color, opacity: 100 } }))),
  { key: 'macd.crossUp', name: 'MACD expected to cross upwards: dot', section: 'Indicators', def: { color: GREEN, opacity: 100 } },
  { key: 'macd.crossDown', name: 'MACD expected to cross downwards: dot', section: 'Indicators', def: { color: RED, opacity: 100 } },
  ...([['up', 'above zero, growing', '#2fbf4a'], ['upBack', 'above zero, shrinking', '#1f7a33'], ['down', 'below zero, growing', '#ef3d3d'], ['downBack', 'below zero, shrinking', '#9c3535']]
    .map(([key, name, color]) => ({ key: `squeeze.${key}`, name: `Squeeze Momentum ${name}`, section: 'Indicators', def: { color, opacity: 100 } }))),
  { key: 'squeeze.on', name: 'Squeeze Momentum: in a squeeze', section: 'Indicators', def: { color: 'auto', opacity: 100 } },
  { key: 'squeeze.off', name: 'Squeeze Momentum: squeeze over', section: 'Indicators', def: { color: '#808080', opacity: 100 } },
  { key: 'squeeze.none', name: 'Squeeze Momentum: neither', section: 'Indicators', def: { color: '#2962ff', opacity: 100 } },
  { key: 'streak.up', name: 'Streak of higher closes', section: 'Indicators', def: { color: GREEN, opacity: 100 } },
  { key: 'streak.down', name: 'Streak of lower closes', section: 'Indicators', def: { color: RED, opacity: 100 } },
  { key: 'volume.up', name: 'Volume of a higher close', section: 'Indicators', def: { color: GREEN, opacity: 60 } },
  { key: 'volume.down', name: 'Volume of a lower close', section: 'Indicators', def: { color: RED, opacity: 60 } },
  { key: 'disparity', name: 'Disparity index (as wide as the SMAs)', section: 'Indicators', def: { color: 'auto', opacity: 100, line: 'solid' } },
  { key: 'disparity.base', name: 'Disparity index: line at 1', section: 'Indicators', def: { color: '#7f8aa3', opacity: 100, width: 1, line: 'dashed' } },
  { key: 'feargreed', name: 'Fear & Greed', section: 'Indicators', def: { color: '#ff9800', opacity: 100, width: 2, line: 'solid' } },
  { key: 'feargreed.levels', name: 'Fear & Greed: lines at 25 and 75', section: 'Indicators', def: { color: '#7f8aa3', opacity: 100, width: 1, line: 'dashed' } },
  { key: 'volatility', name: 'Realized volatility', section: 'Indicators', def: { color: '#26c6da', opacity: 100, width: 1, line: 'solid' } },
  { key: 'volatility.raised', name: 'Realized volatility raised: background', section: 'Indicators', def: { color: 'theme:sma', opacity: 22 } },
  { key: 'volatility.high', name: 'Realized volatility unusually high: background', section: 'Indicators', def: { color: GREEN, opacity: 22 } },

  // Below the price chart, in place of the indicators (2026-12-19)
  { key: 'yoy', name: 'Year over year', section: 'Charts below', def: { color: '#26c6da', opacity: 100, width: 2, line: 'solid' } },
  { key: 'yoy.zero', name: 'Year over year: line at 0', section: 'Charts below', def: { color: '#7f8aa3', opacity: 100, width: 1, line: 'dashed' } },
  { key: 'season.year', name: 'Seasonality: earlier years (older ones fainter)', section: 'Charts below', def: { color: '#7f8aa3', opacity: 70, width: 1, line: 'solid' } },
  { key: 'season.current', name: 'Seasonality: this year', section: 'Charts below', def: { color: '#5b9dff', opacity: 100, width: 3, line: 'solid' } },
  { key: 'season.average', name: 'Seasonality: average of the full years', section: 'Charts below', def: { color: '#ff9800', opacity: 100, width: 2, line: 'dashed' } },
  { key: 'pe', name: 'Trailing P/E', section: 'Charts below', def: { color: '#c586e8', opacity: 100, width: 2, line: 'solid' } },
  { key: 'fpe', name: 'Forward P/E', section: 'Charts below', def: { color: '#5b9dff', opacity: 100, width: 2, line: 'solid' } },
  { key: 'growth', name: 'Growth measure (PEG, EV/Sales, …)', section: 'Charts below', def: { color: '#26a69a', opacity: 100, width: 2, line: 'solid' } },
  { key: 'cbbi', name: 'CBBI (Bitcoin)', section: 'Charts below', def: { color: '#ff9800', opacity: 100, width: 2, line: 'solid' } },
  { key: 'onchain', name: 'On-chain composite (Bitcoin)', section: 'Charts below', def: { color: '#26a69a', opacity: 100, width: 2, line: 'solid' } },

  { key: 'levels', name: 'Support and resistance', section: 'Chart', def: { color: '#8a8f99', opacity: 80, width: 1, line: 'solid' } },
  { key: 'levels.ahead', name: 'Support and resistance, projected', section: 'Chart', def: { color: '#8a8f99', opacity: 100, width: 2, line: 'dotted' } },
  // The other lines of a diagonal line's fan, while it is under the mouse (the user's wish, 2026-12-19)
  { key: 'levels.fan', name: 'Support and resistance: other rays of the fan', section: 'Chart', def: { color: '#8a8f99', opacity: 60, width: 1, line: 'dashed' } },
  // TradingView's orange arrows of the user's example (2026-12-19)
  { key: 'levels.spx', name: 'Divergence from SPX: arrow', section: 'Chart', def: { color: '#ff9800', opacity: 90, width: 1, line: 'solid' } },
  // Grey (the user's wish, 2026-12-16)
  { key: 'earnings', name: 'Earnings reported: E below the bars', section: 'Chart', def: { color: '#787b86', opacity: 100 } },
  { key: 'earnings.next', name: 'Next earnings (expected): E', section: 'Chart', def: { color: '#787b86', opacity: 100 } },
  { key: 'earnings.line', name: 'Earnings: vertical line, on hover', section: 'Chart', def: { color: '#787b86', opacity: 80, width: 1, line: 'dashed' } },
  { key: 'swings', name: 'Weekly swing highs and lows (W column): marks, while it is shown', section: 'Chart', def: { color: '#9598a1', opacity: 90 } },

  ...trade('buy', 'Long'), ...trade('sellShort', 'Short'),
];
export const STYLE_SECTIONS = [...new Set(CHART_ELEMENTS.map((e) => e.section))];
const byKey = new Map(CHART_ELEMENTS.map((e) => [e.key, e]));

export const elementStyle = (custom: ChartStyles, key: string): ElementStyle => {
  const { light: _, ...own } = custom[key] ?? {};
  const { def, follows } = byKey.get(key) ?? {};
  return { ...BASE, ...def, ...(follows ? { color: elementStyle(custom, follows).color } : {}), ...own };
};

/** Thick averages are half see-through, but the thinnest one shown is whole, unless the user chose otherwise */
export const smaOpacity = (custom: ChartStyles, width: number, thinnest: number) =>
  custom[`sma.${width}`]?.opacity ?? (width > thinnest ? elementStyle(custom, `sma.${width}`).opacity : 100);

/** With the colours of that mode */
export const stylesIn = (custom: ChartStyles, theme: 'dark' | 'light'): ChartStyles =>
  Object.fromEntries(Object.entries(custom).map(([key, { light, ...own }]) => [key, theme === 'light' && light ? { ...own, color: light } : own]));

/** The change for another colour in one mode, while the other mode keeps its own */
export function colorIn(custom: ChartStyles, key: string, theme: 'dark' | 'light', color: string): CustomStyle {
  const dark = elementStyle(custom, key).color;
  return theme === 'light' ? { color: dark, light: color } : { color, light: elementStyle(stylesIn(custom, 'light'), key).color };
}

/** Only what can be used: the settings can come from a backup or another version */
export function readStyles(saved: unknown): ChartStyles {
  const out: ChartStyles = {};
  if (typeof saved !== 'object' || !saved) return out;
  for (const [key, value] of Object.entries(saved as Record<string, any>)) {
    const def = byKey.get(key)?.def;
    if (!def || typeof value !== 'object' || !value) continue;
    const ok: CustomStyle = {};
    const color = /^(#[0-9a-f]{6}|auto|theme:(grid|sma))$/i;
    if ('color' in def && color.test(value.color)) ok.color = value.color;
    if ('color' in def && color.test(value.light)) ok.light = value.light;
    if ('opacity' in def && value.opacity >= 0 && value.opacity <= 100) ok.opacity = value.opacity;
    if ('width' in def && value.width >= 1 && value.width <= 8) ok.width = value.width;
    if ('line' in def && ['solid', 'dashed', 'dotted'].includes(value.line)) ok.line = value.line;
    if (Object.keys(ok).length) out[key] = ok;
  }
  return out;
}

/** Leaves out what is as it was anyway */
export function changeElement(custom: ChartStyles, key: string, change: CustomStyle | null): ChartStyles {
  const { [key]: old, ...rest } = custom;
  const { def = {}, follows } = byKey.get(key) ?? {};
  const all: CustomStyle = { ...old, ...change };
  if (all.light === (all.color ?? def.color)) delete all.light;
  const next = Object.fromEntries(Object.entries(all).filter(([k, v]) =>
    // A colour of its own stays, also if it is the default one, as the followed one may be another
    v !== undefined && (v !== def[k as StyleProp] || (!!follows && k === 'color'))));
  return change && Object.keys(next).length ? { ...rest, [key]: next } : rest;
}
