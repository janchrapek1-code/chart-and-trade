'use client';

// The watchlist's own columns, which the user adds in its menu: when a ticker was viewed, market cycle, weekly trend, streaks,
// drawdown since the S&P 500's top and the distance to a target or the all-time high.
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { assetOf } from '@/shared/assets';
import { oscNow, type MacdColor,
  addedKey, capSize, categoryLevel, drawdownAllowed, maAverages, maCross, maPhase, riskEstimate, nearestTarget, percentFrom, recency, sameSwings, setSwingParams, streakText, swingParams, unseenEarnings,
  DEFAULT_SWINGS, RECENCY, RISK_CATEGORIES, SWING_LIMITS, type ColumnKey, type SwingParams, type ColumnsView, type Profit, type RiskCategory, type Streak, type TrendKind,
} from '@/shared/columns';
import { forecastLine, type Forecast } from '@/shared/estimates';
import { valuationLines } from '@/shared/fundamentals';
import { isCoin } from '@/shared/decimals';
import { isIndex, isLine, sourceOf } from '@/shared/external';
import { bold, HINT_LINE, plainText } from '@/shared/hints';
import { shownTicker } from '@/shared/names';
import type { AccountView, Alarm, Instrument, ListItem, MarketQuote, ZacksRank } from '@/shared/types';
import { wholePercent } from '@/shared/watchlist';
import { api, usePoll } from './api';
import { ZACKS_MEANING, zacksTone } from './Zacks';
import { useZacks } from './zacksData';
import { HintText } from './Hints';
import { isSet, useWatchFilters, type ColumnValue } from './watchFilters';
import { priceText } from '@/shared/decimals';

const weekdayDate = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const weekdayTime = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
/** The eye's hint: days only, without weekday and time (the user's wish, 2026-12-19) */
const plainDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const STORE_KEY = 'etoro-trading-watch-columns';

/** label = in the menu; width = of the column; head = its header. Their order is the list's: R first (the user's wish, 2026-12-18) */
export const COLUMNS: Record<ColumnKey, { label: string; width: string; head: ReactNode; hint: string }> = {
  risk: { label: 'Risk class (R)', width: '14px', head: 'R', hint: 'Risk estimate 1–4 (1 lowest) of US companies from market cap, profit of the last 12 months and the volatility of the last 6 months, fitted to 37 DEGIRO categories of US shares (4 = D, where DEGIRO allows no leverage): an estimate, not DEGIRO\'s own A–D. Green if the company made a profit, red if not (net income at the SEC).' },
  viewed: { label: 'Last viewed', width: '12px', head: <EyeHead />, hint: 'When the ticker was last open for 2 seconds or more. White dot: not viewed since the first close after its earnings. Click a circle to take the last view back (and again to give it back).' },
  ma: { label: 'Market cycle (MA)', width: '14px', head: 'MA', hint: 'Market cycle from weekly closes, with this week at the price now: yellow arc under the 200-week average, else a red falling curve with the 20-week average under the 50-week, a green rising one above it. Light green: the projection expects the 20-week average to cross above the 50-week, pink: below it (if the price stays where it is).' },
  trend: { label: 'Weekly trend (W)', width: '14px', head: 'W', hint: 'Weekly trend from swing highs and lows of closed weeks and the RSI (14). Click the header to change how swings are found.' },
  osc: { label: 'Oscillators (O)', width: '18px', head: 'O', hint: 'Weekly RSI (14), with this week at the price now, on the colour of the weekly MACD histogram bar.' },
  streak: { label: 'Streaks', width: '54px', head: <StreakHead />, hint: 'Closed days (D), weeks (W) and months (M) in a row up (green) or down (red), from 3. 3/2D = 2 days the other way right after 3.' },
  drawdown: { label: 'Drawdown since S&P 500 high', width: '46px', head: <DownHead />, hint: "Change since the S&P 500's all-time high, for shares, funds, coins, commodities and indices (not currencies, and not short, bear, VIX or natural gas ones). Click the header to change the colours." },
  target: { label: 'To target or high (Tgt)', width: '46px', head: 'Tgt', hint: 'Cyan: to the nearest target line. White: to the all-time high, where no target is set (only where the drawdown counts).' },
};

/** The columns the user added, kept in the browser */
/** Sent on window when the chosen columns change: the chart shows the W column's swings while it is shown */
export const WATCH_COLUMNS_EVENT = 'etoro-trading-watch-columns';
export function trendColumnShown(): boolean {
  if (typeof localStorage === 'undefined') return false;
  try { return (JSON.parse(localStorage.getItem(STORE_KEY) ?? '[]') as string[]).includes('trend') && !hiddenGroups().includes('analysis'); } catch { return false; }
}

/** The list's groups of columns, between its lines (the user's wish, 2026-12-18): Asset (R, eye), Analysis (the other added ones), Price (Last, change, Ext) */
export type ColumnGroup = 'asset' | 'analysis' | 'price';
export const GROUP_NAMES: Record<ColumnGroup, string> = { asset: 'Asset', analysis: 'Analysis', price: 'Price' };
export const groupOf = (k: ColumnKey): ColumnGroup => (k === 'risk' || k === 'viewed' ? 'asset' : 'analysis');
/** Analysis and Price can be hidden as a whole, keeping the chosen columns */
export type HideableGroup = 'analysis' | 'price';
const GROUPS_KEY = 'etoro-trading-watch-groups';
function hiddenGroups(): HideableGroup[] {
  if (typeof localStorage === 'undefined') return [];
  try { return (JSON.parse(localStorage.getItem(GROUPS_KEY) ?? '[]') as HideableGroup[]).filter((g) => g === 'analysis' || g === 'price'); } catch { return []; }
}
export function useHiddenGroups(): [HideableGroup[], (group: HideableGroup) => void] {
  const [hidden, setHidden] = useState<HideableGroup[]>(hiddenGroups);
  const toggle = (group: HideableGroup) => setHidden((old) => {
    const next = old.includes(group) ? old.filter((g) => g !== group) : [...old, group];
    localStorage.setItem(GROUPS_KEY, JSON.stringify(next));
    setTimeout(() => window.dispatchEvent(new Event(WATCH_COLUMNS_EVENT)));
    return next;
  });
  return [hidden, toggle];
}
export function useWatchColumns(): [ColumnKey[], (key: ColumnKey, on: boolean) => void] {
  const [shown, setShown] = useState<ColumnKey[]>(() => {
    if (typeof localStorage === 'undefined') return [];
    try {
      const kept = JSON.parse(localStorage.getItem(STORE_KEY) ?? '[]') as ColumnKey[];
      return (Object.keys(COLUMNS) as ColumnKey[]).filter((k) => kept.includes(k));
    } catch { return []; }
  });
  const toggle = (key: ColumnKey, on: boolean) => setShown((old) => {
    const next = (Object.keys(COLUMNS) as ColumnKey[]).filter((k) => (k === key ? on : old.includes(k)));
    localStorage.setItem(STORE_KEY, JSON.stringify(next));
    setTimeout(() => window.dispatchEvent(new Event(WATCH_COLUMNS_EVENT)));
    return next;
  });
  return [shown, toggle];
}

/** The service's data for the shown columns, every minute and whenever `key` changes */
export function useColumnData(listId: string, shown: ColumnKey[], key: string): [ColumnsView | null, () => void] {
  const [data, setData] = useState<{ id: string; view: ColumnsView } | null>(null);
  const [again, setAgain] = useState(0);
  const cols = shown.join(',');
  usePoll(async (isCurrent) => {
    if (!cols) return;
    const view = await api<ColumnsView>('GET', `/columns?list=${encodeURIComponent(listId)}&cols=${cols}`).catch(() => null);
    if (view && isCurrent()) setData({ id: listId, view });
  }, 60_000, `${listId}|${cols}|${key}|${again}`);
  return [data?.id === listId ? data.view : null, () => setAgain((n) => n + 1)];
}

// ---------- Header icons ----------

function EyeHead() {
  return (
    <svg width="13" height="10" viewBox="0 0 14 10" fill="none" stroke="currentColor" strokeWidth="1.3" aria-label="Last viewed" role="img">
      <path d="M1 5c3.5-5 8.5-5 12 0c-3.5 5-8.5 5-12 0z" /><circle cx="7" cy="5" r="1.7" />
    </svg>
  );
}
/** Three bars making new lows */
function StreakHead() {
  return (
    <svg width="14" height="11" viewBox="0 0 14 11" fill="currentColor" aria-label="Streaks" role="img">
      <rect x="1" y="0.5" width="3" height="4" /><rect x="5.5" y="3" width="3" height="4" /><rect x="10" y="6" width="3" height="4.5" />
    </svg>
  );
}
function DownHead() {
  return (
    <svg width="10" height="11" viewBox="0 0 10 11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-label="Drawdown since the S&P 500's high" role="img">
      <path d="M5 1v8.5M1.5 6l3.5 3.5L8.5 6" />
    </svg>
  );
}

// ---------- Viewed ----------

const newest = (...times: (number | undefined)[]) => times.reduce<number | undefined>((a, b) => (b && (!a || b > a) ? b : a), undefined);
/** The newest time of any symbol of this asset */
const ofAsset = (byTicker: Record<string, number> | undefined, asset: string) => newest(...Object.entries(byTicker ?? {}).map(([s, t]) => (assetOf(s) === asset ? t : undefined)));

const WHEN = { before: 'before the open', during: 'during the session', after: 'after the close', unknown: 'time unknown' };
interface ViewedProps {
  symbol: string; row: ListItem; section: string; data: ColumnsView | null; account: AccountView | null; alarms: Alarm[]; now: number;
  onToggled: () => void; onMessage: (text: string, error?: boolean) => void;
}
export function ViewedCell({ symbol, row, section, data, account, alarms, now, onToggled, onMessage }: ViewedProps) {
  const asset = assetOf(symbol);
  const view = data?.views?.assets[asset];
  const r = recency(view?.last, now);
  const since = data?.views ? plainDay.format(data.views.since) : null;
  const dated = (what: string, t: number | undefined, unknown = 'none') => `${what}: ${t ? bold(plainDay.format(t)) : unknown}`;
  const opened = newest(ofAsset(data?.opened, asset), ...(account?.positions ?? []).filter((p) => assetOf(p.symbol) === asset).map((p) => (p.opened ? Date.parse(p.opened) : undefined)));
  const ordered = newest(ofAsset(data?.orders, asset), ...(account?.orders ?? []).filter((o) => assetOf(o.symbol) === asset).map((o) => (o.created ? Date.parse(o.created) : undefined)));
  const alarmed = newest(ofAsset(data?.alarms, asset), ...alarms.filter((a) => assetOf(a.symbol) === asset).map((a) => a.created));
  const added = data?.added?.entries[addedKey(section, row)];
  const earnings = data?.earnings[symbol];
  const close = unseenEarnings(earnings, view?.last, now);
  // Views before the app began to note them aren't known
  const unseen = close !== null && data?.views && close >= data.views.since ? close : null;
  const report = earnings?.past[0];
  const lines = [
    `${shownTicker(symbol)}: viewed ${bold(r ? r.text : view?.last ? 'over 12 months ago' : 'never')}`,
    dated('Viewed', view?.last, since ? `not since ${since}` : 'never'),
    ...(view?.previous ? [dated('Viewed before', view.previous)] : []),
    dated(`Added to ${section ? `“${section}”` : 'the list'}`, added, data?.added ? `before ${plainDay.format(data.added.since)}` : '–'),
    dated('Drawing changed', ofAsset(data?.drawings, asset), since ? `not since ${since}` : 'none'),
    dated('Last position opened', opened),
    dated('Last order made', ordered),
    dated('Last alarm set', alarmed),
    ...(report ? [`Earnings: ${bold(plainDay.format(report.time))}, ${WHEN[report.when]}`] : []),
    ...(earnings?.next ? [`Next earnings: ${bold(plainDay.format(Date.parse(`${earnings.next.day}T12:00:00Z`)))} (${earnings.next.confirmed ? 'confirmed' : 'estimated'})`] : []),
    ...(unseen ? [`White dot: not viewed since the close of ${bold(plainDay.format(unseen))}, the first after these earnings.`] : []),
    view?.undone ? 'Click to give the view back.' : view?.last ? 'Click to take the last view back.' : '',
  ].filter(Boolean);
  const toggle = async () => {
    if (!view?.last && !view?.undone) return;
    try {
      await api('POST', '/views', { symbol, undo: true });
      onToggled();
    } catch (e) { onMessage((e as Error).message, true); }
  };
  return (
    <button className="plain viewed" title={lines.join('\n')} aria-label={plainText(lines[0])} onClick={toggle}>
      <span className={`square ${r ? '' : 'none'}`} style={r ? { background: r.color } : undefined}>{unseen && <span className="earnings-dot" />}</span>
    </button>
  );
}

// ---------- Market cycle and weekly trend ----------

/** MA: smooth curves, as averages are (the user's wish: no symbol shared with W) */
const PHASES = {
  below200: { cls: 'yellow', shape: 'ma-under', text: 'under the 200-week average' },
  bounce200: { cls: 'yellow', shape: 'ma-under', text: '20-week average under the 50-week, but the price reached the 200-week since then and is above it' },
  bear: { cls: 'red', shape: 'ma-down', text: '20-week average under the 50-week' },
  bull: { cls: 'green', shape: 'ma-up', text: '20-week average above the 50-week' },
} as const;
/** W: paths with sharp corners, as swings are */
const TRENDS: Record<TrendKind, { cls: string; shape: string; title: string; text: string }> = {
  // In any trend, from an oversold or overbought RSI (the user's wish, 2026-12-18)
  bullDiv: { cls: 'yellow', shape: 'w-bull-div', title: 'Bullish divergence', text: 'Lower low with a higher RSI low, from RSI 30 or less' },
  bearDiv: { cls: 'orange', shape: 'w-bear-div', title: 'Bearish divergence', text: 'Higher high with a lower RSI high, from RSI 70 or more' },
  // Colours of where it may go (the user's wish, 2026-12-17): light green after a downtrend, pink after an uptrend
  downtrendBreakUp: { cls: 'light-green', shape: 'w-up-break', title: 'Broken downtrend', text: 'Closed above the last swing high after a downtrend' },
  uptrendBreakDown: { cls: 'pink', shape: 'w-down-break', title: 'Broken uptrend', text: 'Closed below the last swing low after an uptrend' },
  // A higher low after a downtrend's break, a lower high after an uptrend's (the user's wish, 2026-12-18)
  doubleBottom: { cls: 'light-green', shape: 'w-double-bottom', title: 'Double bottom', text: 'Higher low after a broken downtrend, until a new trend or a close below that low' },
  doubleTop: { cls: 'pink', shape: 'w-double-top', title: 'Double top', text: 'Lower high after a broken uptrend, until a new trend or a close above that high' },
  // A consolidation: still the trend's side, lighter (the user's correction, 2026-12-17)
  bullFlag: { cls: 'light-green', shape: 'w-bull-flag', title: 'Bull flag', text: 'After an uptrend, lower highs and lower lows, each low closing back above the swing low before it the next week' },
  bearFlag: { cls: 'pink', shape: 'w-bear-flag', title: 'Bear flag', text: 'After a downtrend, higher lows and higher highs, each high closing back below the swing high before it the next week' },
  lowerHigh: { cls: 'light-green', shape: 'w-lower-high', title: 'Lower highs and higher lows after uptrend', text: 'Consolidation, still bullish until a close below the last swing low' },
  higherLow: { cls: 'pink', shape: 'w-higher-low', title: 'Higher lows and lower highs after downtrend', text: 'Consolidation, still bearish until a close above the last swing high' },
  down: { cls: 'red', shape: 'w-down', title: 'Downtrend', text: 'Lower lows and lower highs' },
  up: { cls: 'green', shape: 'w-up', title: 'Uptrend', text: 'Higher lows and higher highs' },
};
/** A W state's title and description in the hints' two fonts (the user's wish, 2026-12-18) */
const TrendText = ({ t }: { t: { title: string; text: string } }) => <><span className="sig-title">{t.title}</span><span className="sig-text">{t.text}</span></>;
/** The colours of the classes above, for the chart's swing marks, which take the W icon's colour (the user's wish, 2026-12-18) */
const CLASS_COLORS: Record<string, string> = {
  red: '--sell', green: '--buy', yellow: '--icon-yellow', orange: '--icon-orange', pink: '--icon-pink', 'light-green': '--icon-light-green',
};
/** Sharp paths of the W icons, in a 12 px square */
const W_PATHS: Record<string, string> = {
  'w-up': 'M0.5 11L4 6.5L6 8.5L11.5 1.5',
  'w-down': 'M0.5 1L4 5.5L6 3.5L11.5 10.5',
  // Falling, then a sharp turn up through the last high (and the other way)
  'w-up-break': 'M0.5 1L3 5L4.8 3.5L7.5 10L11.5 2',
  'w-down-break': 'M0.5 11L3 7L4.8 8.5L7.5 2L11.5 10',
  // Down to a low, up through the high before it, down to a higher low and up again, as the user drew it (and the other way)
  'w-double-bottom': 'M0.5 3L4.9 10.5L7.1 1L10.2 8.1L11.5 5.2',
  'w-double-top': 'M0.5 9L4.9 1.5L7.1 11L10.2 3.9L11.5 6.8',
  // Up to a high, then a lower one (and down to a low, then a higher one), as the user drew them
  'w-lower-high': 'M0.5 11L4.5 1.5L7 8.5L9 4.5L11.5 8.5',
  'w-higher-low': 'M0.5 1L4.5 10.5L7 3.5L9 7.5L11.5 3.5',
  // Up to a high, a lower high, a lower low and back up, as the user drew the bull flag (and the other way)
  'w-bull-flag': 'M0.5 11L3.5 1.5L5.5 7L8 4.5L10 9.5L11.5 6.5',
  'w-bear-flag': 'M0.5 1L3.5 10.5L5.5 5L8 7.5L10 2.5L11.5 5.5',
  // Two lows, the second lower, then up (a lower low the RSI doesn't confirm); and two highs
  'w-bull-div': 'M0.5 2.5L3 7.5L5.5 4.5L8 10.5L11.5 4',
  'w-bear-div': 'M0.5 9.5L3 4.5L5.5 7.5L8 1.5L11.5 8',
};
/** The W icon of a state, for the chart: its colour (resolved from the page's variables, so of the theme), path and text */
export function trendMark(kind: TrendKind): { color: string; path: string; title: string; text: string } {
  const t = TRENDS[kind];
  return { color: getComputedStyle(document.documentElement).getPropertyValue(CLASS_COLORS[t.cls]).trim(), path: W_PATHS[t.shape], title: t.title, text: t.text };
}
const curve = (d: string) => <path d={d} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />;
const sharp = (d: string) => <path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="miter" strokeMiterlimit="10" strokeLinecap="butt" />;
const SHAPES: Record<string, ReactNode> = {
  'ma-up': curve('M1 10.5C5 10.5 7 1.5 11 1.5'),
  'ma-down': curve('M1 1.5C5 1.5 7 10.5 11 10.5'),
  // An arc under a thin line: the 200-week average
  'ma-under': <>{curve('M1.5 6Q6 13 10.5 6')}<path d="M0.5 3H11.5" stroke="currentColor" strokeWidth="1" /></>,
  ...Object.fromEntries(Object.entries(W_PATHS).map(([k, d]) => [k, sharp(d)])),
};
const Icon = ({ shape }: { shape: string }) => <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">{SHAPES[shape]}</svg>;
/** MA and W follow the drawdown's rule (the user's wish): shares, funds and coins that aren't short, bear, VIX or gas */
const NOT_COUNTED = 'only for shares, funds, coins, commodities and indices that aren\'t currencies, short, bear, VIX or natural gas';
/** Breadth and economic data have no MA, W or streaks (the user's wish, 2026-12-17): economic rows have no columns at all */
const NO_CYCLE = 'not for breadth and economic data';
const cycleText = (symbol: string) => (isLine(symbol) ? NO_CYCLE : NOT_COUNTED);
const cycleAllowed = (symbol: string, known: Instrument | undefined) => !isLine(symbol) && drawdownAllowed(known, isCoin(symbol, known));

/** What the background work hasn't read yet shows "…" (the user's wish, 2026-12-17); also before the first answer */
const waitSets = new WeakMap<ColumnsView, { bars: Set<string>; earnings: Set<string> }>();
function waits(data: ColumnsView | null, symbol: string, what: 'bars' | 'earnings'): boolean {
  if (!data) return true;
  if (!data.pending) return false;
  let s = waitSets.get(data);
  if (!s) waitSets.set(data, (s = { bars: new Set(data.pending.bars), earnings: new Set(data.pending.earnings) }));
  return s[what].has(symbol);
}
const Waiting = ({ what }: { what: string }) => <span className="xcol pending" title={`${what}: not read yet, it comes in the background`}>{'\u2026'}</span>;

/** Whole numbers from 100, one decimal from 10, two from 1, three digits below */
const price = (n: number | null) => (n === null ? '–' : Math.abs(n) >= 100 ? n.toFixed(0) : Math.abs(n) >= 10 ? n.toFixed(1) : Math.abs(n) >= 1 ? n.toFixed(2) : Math.abs(n) >= 0.001 ? n.toPrecision(3) : priceText(n));
export function MaCell({ symbol, known, data, last }: { symbol: string; known: Instrument | undefined; data: ColumnsView | null; last: number | null }) {
  if (!cycleAllowed(symbol, known)) return <span className="xcol icon" title={`Market cycle: ${cycleText(symbol)}`} />;
  const d = data?.data[symbol];
  if (!d && waits(data, symbol, 'bars')) return <Waiting what="Market cycle" />;
  // With the running week, its close being the price now, as on the chart (the user's wish)
  const a = d ? maAverages(d, last) : null;
  const phase = a && d ? maPhase({ ...a, touch200: d.touch200, bearWeeks: d.bearWeeks }, last) : null;
  const p = phase ? PHASES[phase] : null;
  const cross = p && d ? maCross(d, last) : null;
  const title = a ? [
    `Market cycle: ${p ? bold(p.text) : a.weeks < 50 ? `too few weeks (${bold(a.weeks)})` : 'averages equal'}`,
    ...(cross ? [crossText(cross, last)] : []),
    `Price ${bold(price(last))}, 20W ${bold(price(a.sma20))}, 50W ${bold(price(a.sma50))}, 200W ${a.sma200 === null ? `– (${bold(a.weeks)} weeks)` : bold(price(a.sma200))}`,
    // How far from the 200-week (the user's wish, 2026-12-19)
    ...(a.sma200 !== null && last !== null && a.sma200 > 0 ? [`${bold(`${price(Math.abs(last / a.sma200 - 1) * 100)} %`)} ${last >= a.sma200 ? 'above' : 'below'} the 200-week average`] : []),
    a.running ? 'With this week, at the price now' : 'Of closed weeks',
    ...(phase === 'bounce200' && d?.touch200 ? [`Reached the 200-week in the week of ${bold(weekOf.format(d.touch200.time * 1000))}`] : []),
  ].join('\n') : 'Market cycle: weekly closes are being read';
  return <span className={`xcol icon ${p ? (cross ? crossClass(cross) : p.cls) : ''}`} title={title}>{p && <Icon shape={p.shape} />}</span>;
}
/** A 20/50-week cross that the projection expects colours the icon by its direction, whatever the phase (the user's wish, 2026-12-19) */
const crossClass = (c: { up: boolean }) => (c.up ? 'light-green' : 'pink');
const crossText = (c: { up: boolean; bars: number }, last: number | null) =>
  `Expected: the 20-week average crosses ${bold(c.up ? 'above' : 'below')} the 50-week in ${bold(`${c.bars} ${c.bars === 1 ? 'week' : 'weeks'}`)} if the price stays at ${bold(price(last))}`;

const weekOf = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export function TrendCell({ symbol, known, data }: { symbol: string; known: Instrument | undefined; data: ColumnsView | null }) {
  if (!cycleAllowed(symbol, known)) return <span className="xcol icon" title={`Weekly trend: ${cycleText(symbol)}`} />;
  const d = data?.data[symbol];
  if (!d && waits(data, symbol, 'bars')) return <Waiting what="Weekly trend" />;
  const t = d?.trend ? TRENDS[d.trend.kind] : null;
  const title = !d ? 'Weekly trend: weekly closes are being read'
    : t ? `${t.title}: ${t.text}\nFrom the weeks of ${d.trend!.swings.map((s) => bold(weekOf.format(s * 1000))).join(', ')}` : 'Weekly trend: none clear';
  return <span className={`xcol icon ${t?.cls ?? ''}`} title={title}>{t && <Icon shape={t.shape} />}</span>;
}

// ---------- Oscillators ----------

export function OscCell({ symbol, known, data, last }: { symbol: string; known: Instrument | undefined; data: ColumnsView | null; last: number | null }) {
  if (!cycleAllowed(symbol, known)) return <span className="xcol num osc" title={`Oscillators: ${cycleText(symbol)}`} />;
  const d = data?.data[symbol];
  if (!d && waits(data, symbol, 'bars')) return <Waiting what="Oscillators" />;
  const o = d?.osc ? oscNow(d.osc, d.prior ? last : null) : null;
  if (!o) return <span className="xcol num osc" title={`Oscillators: ${d ? 'fewer than 15 closed weeks' : 'weekly closes are being read'}`} />;
  return (
    <span className={`xcol num osc ${o.color ?? 'none'}`} title={`Weekly RSI: ${bold(o.rsi.toFixed(1))}\n${o.color ? `Weekly ${MACD_COLORS[o.color]}` : 'Weekly MACD: too few weeks'}`}>
      {Math.round(o.rsi)}
    </span>
  );
}

// ---------- Streaks ----------

const UNIT_NAMES = { D: ['day', 'days'], W: ['week', 'weeks'], M: ['month', 'months'] } as const;
const streakHint = (s: Streak) => {
  const name = (n: number) => UNIT_NAMES[s.unit][n === 1 ? 0 : 1];
  const main = `${bold(`${s.length} ${name(s.length)}`)} ${s.dir > 0 ? 'up' : 'down'} in a row`;
  return s.after ? `${main}, then ${bold(`${s.after} ${name(s.after)}`)} ${s.dir > 0 ? 'down' : 'up'}` : main;
};
export function StreakCell({ symbol, data }: { symbol: string; data: ColumnsView | null }) {
  if (isLine(symbol)) return <span className="xcol streaks" title={`Streaks: ${NO_CYCLE}`} />;
  if (!data?.data[symbol] && waits(data, symbol, 'bars')) return <Waiting what="Streaks" />;
  const list = data?.data[symbol]?.streaks ?? [];
  const tone = (dir: number) => (dir > 0 ? 'up' : 'down');
  return (
    <span className="xcol streaks" title={list.length ? list.map(streakHint).join('\n') : data?.data[symbol] ? 'No streak of 3 or more closed days, weeks or months' : 'Closes are being read'}>
      {list.map((s, n) => (
        <span key={s.unit}>
          {n > 0 && ', '}
          {s.after ? <><span className={tone(s.dir)}>{s.length}</span><span className={tone(-s.dir)}>/{s.after}{s.unit}</span></> : <span className={tone(s.dir)}>{streakText(s)}</span>}
        </span>
      ))}
    </span>
  );
}

// ---------- Risk class ----------

const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
/** What the colour says: profit or loss of a share's company (net income at the SEC) */
function profitText(p: Profit | null | undefined): string {
  if (p === null) return 'Not a company (a fund or trust): no colour';
  if (p === undefined) return 'Profit: not known (only US-listed companies that report to the SEC; read in the background)';
  return p.net > 0 ? 'Profitable' : 'Not profitable';
}

/** Hints can't be coloured: squares of the user's scale, blue mega to red small */
const CAP_MARKS = { mega: '\u{1F7E6}', large: '\u{1F7E9}', mid: '\u{1F7E7}', small: '\u{1F7E5}' } as const;
interface RiskProps {
  symbol: string; known: Instrument | undefined; data: ColumnsView | null; last: number | null;
  onChanged: () => void; onMessage: (text: string, error?: boolean) => void;
}
/**
 * The estimate from market cap, profit and the last half year's volatility; the number only where all three are known. A click
 * opens a menu to set DEGIRO's category by hand (A–D), shown like the estimate's level (D like 4), or to show the estimate again.
 */
/** What the R cell is worked out from, and the two figures at the top of its hint */
function riskFigures(symbol: string, known: Instrument | undefined, data: ColumnsView | null, last: number | null) {
  const set = data?.categories?.[assetOf(symbol)];
  const v = data?.data[symbol]?.volatility;
  const profit = data?.profits?.[symbol];
  const count = data?.shares?.[symbol];
  // Shares and funds only: indices, commodities, currencies and crypto have no profit. Also those priced by Yahoo (Warsaw, funds).
  const shares = !!known && ((known.id > 0 && (known.market === 'us' || known.market === 'stock')) || (sourceOf(symbol) === 'Yahoo Finance' && !isIndex(symbol)));
  const cap = count && last ? (count.count * last) / 1e9 : null;
  const half = data?.data[symbol]?.halfYear;
  const estimate = cap && half && profit ? riskEstimate(cap, half.percent, profit.net > 0) : null;
  // The two figures first, the rest below a line (the user's layout, 2026-12-16)
  const top: string[] = [];
  if (cap) top.push(`${CAP_MARKS[capSize(cap)]} Market cap: ${bold(`${capSize(cap)} ($${compact.format(cap * 1e9)})`)}`);
  else if (shares && profit !== null) top.push('Market cap: not known');
  if (!isLine(symbol)) top.push(v ? `Yearly volatility: ${bold(`${v.percent.toFixed(1)} %`)}` : data?.data[symbol] ? 'Yearly volatility: fewer than 120 closed days' : 'Yearly volatility: daily closes are being read');
  const usd = profit && profit.currency === 'USD' ? profit.net : null;
  const { ratios, growth } = valuationLines(data?.figures?.[symbol], cap ? cap * 1e9 : null, usd);
  return { set, v, profit, count, shares, cap, half, estimate, top, ratios, growth };
}
export function RiskCell({ symbol, known, data, last, onChanged, onMessage }: RiskProps) {
  const [menu, setMenu] = useState<{ x: number; y: number; owner: HTMLElement } | null>(null);
  const { set, profit, shares, half, estimate, top, ratios, growth } = riskFigures(symbol, known, data, last);
  const rest = [
    ...(set ? [`DEGIRO category ${bold(set.category)}, set by you on ${bold(plainDay.format(set.at))}`] : []),
    estimate && half ? `Risk estimate ${bold(estimate.level)} of 4 (1 lowest), from market cap, profit and the volatility of the last 6 months (${bold(`${half.percent.toFixed(1)} %`)})`
      : shares && profit !== null ? 'Risk estimate: needs market cap, profit and volatility (US companies that file 10-K and 10-Q at the SEC only)'
        : 'Risk estimate: only for companies',
  ];
  // Without the shares × price line, the volatility's days and the net income (the user's wishes, 2026-12-19)
  if (shares || profit !== undefined) rest.push(ratios ? `${profitText(profit)}: ${ratios}` : profitText(profit));
  if (growth) rest.push(growth);
  // Shares and funds can have one set; elsewhere only one that is already set can be changed
  const pickable = shares || !!set || !!estimate;
  if (pickable) rest.push(set ? 'Click to change the category or show the estimate again.' : "Click to set DEGIRO's category (A–D) by hand.");
  // The two figures first, then a separator (the user's wish, 2026-12-19)
  const lines = top.length ? [...top, HINT_LINE, ...rest] : rest;
  const tone = profit ? (profit.net > 0 ? 'green' : 'red') : '';
  // 1–3 filled with the colour, the digit in the background's (the user's wish, 2026-12-16): 4 (D, no leverage at DEGIRO) stays
  // framed. A set category looks like its level.
  const level = set ? categoryLevel(set.category) : estimate?.level;
  const filled = level && level < 4 ? ' filled' : '';
  const open = (e: ReactMouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const owner = e.currentTarget;
    setMenu((m) => (m ? null : { x: Math.min(r.left, window.innerWidth - 190), y: r.bottom + 2, owner }));
  };
  const choose = async (category: RiskCategory | null) => {
    setMenu(null);
    try {
      await api('PUT', '/risk-category', { symbol, category });
      onChanged();
    } catch (e) { onMessage((e as Error).message, true); }
  };
  // Still being read: shown as …, but a category can be set meanwhile (the user's wish, 2026-12-19: companies that don't file at the SEC stayed …)
  const reading = !set && !estimate && shares && ((!data?.data[symbol] && waits(data, symbol, 'bars')) || waits(data, symbol, 'earnings'));
  const cell = set ? set.category : estimate?.level ?? (reading ? '\u2026' : '');
  if (reading && !pickable) return <Waiting what="Risk estimate" />;
  if (!pickable) return <span className={`xcol num risk ${tone}${filled}`} title={lines.join('\n')}>{cell}</span>;
  return (
    <>
      <span className={`xcol num risk risk-pick ${tone}${filled}${reading ? ' pending' : ''}`} role="button" tabIndex={0} title={menu ? undefined : lines.join('\n')} aria-label={plainText(lines.filter((l) => l !== HINT_LINE).join('. '))}
        aria-haspopup="menu" aria-expanded={!!menu} onClick={open} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e); } }}>{cell}</span>
      {menu && createPortal(<RiskMenu at={menu} current={set?.category ?? null} estimate={estimate?.level ?? null} onChoose={choose} onClose={() => setMenu(null)} />, document.body)}
    </>
  );
}

/**
 * A menu by an element (owner): closes with Escape, a click elsewhere or scrolling (but not scrolling within it); focuses its
 * first `focus` element. A click on the owner itself toggles it there.
 */
function usePopup(owner: HTMLElement, onClose: () => void, focus: string) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const outside = (e: Event) => { if (!box.current?.contains(e.target as Node) && !owner.contains(e.target as Node)) onClose(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    const scrolled = (e: Event) => { if (!box.current?.contains(e.target as Node)) onClose(); };
    const later = setTimeout(() => document.addEventListener('mousedown', outside, true));
    document.addEventListener('keydown', key);
    window.addEventListener('scroll', scrolled, true);
    window.addEventListener('resize', onClose);
    box.current?.querySelector<HTMLElement>(focus)?.focus();
    return () => {
      clearTimeout(later);
      document.removeEventListener('mousedown', outside, true);
      document.removeEventListener('keydown', key);
      window.removeEventListener('scroll', scrolled, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose, owner, focus]);
  return box;
}
/** The menus are in the list's React tree: their clicks must not reach a row, which would open the ticker */
const stop = (e: { stopPropagation(): void }) => e.stopPropagation();

/** A–D, and the estimate again; closes with Escape, a click elsewhere or scrolling */
function RiskMenu({ at, current, estimate, onChoose, onClose }: {
  at: { x: number; y: number; owner: HTMLElement }; current: RiskCategory | null; estimate: number | null;
  onChoose: (c: RiskCategory | null) => void; onClose: () => void;
}) {
  const box = usePopup(at.owner, onClose, 'button');
  return (
    <div ref={box} className="risk-menu" role="menu" aria-label="DEGIRO's category" style={{ left: at.x, top: at.y }} onClick={stop} onMouseDown={stop} onPointerDown={stop} onDoubleClick={stop}>
      {RISK_CATEGORIES.map((c) => (
        <button key={c} role="menuitemradio" aria-checked={c === current} className={c === current ? 'active' : ''} title={`DEGIRO's category ${c}`} onClick={() => onChoose(c)}>{c}</button>
      ))}
      <button role="menuitem" className="estimate" disabled={!current} title={current ? 'Take the set category away and show the estimate again' : 'The estimate is shown'} onClick={() => onChoose(null)}>
        {estimate ? `Estimate (${estimate})` : 'Estimate'}
      </button>
    </div>
  );
}

// ---------- Drawdown and target ----------

/**
 * The drawdown's colours, set in its header (the user's wish, 2026-12-19): green from a fall of `green` percent, yellow from
 * `yellow`; null = that colour isn't used. Kept in the browser (etoro-trading-drawdown-colors), so in backups.
 */
export interface DrawdownColors { green: number | null; yellow: number | null }
export const DEFAULT_DRAWDOWN: DrawdownColors = { green: 50, yellow: 30 };
const DRAWDOWN_KEY = 'etoro-trading-drawdown-colors';
const DRAWDOWN_EVENT = 'etoro-trading-drawdown-colors';
const fall = (v: unknown) => (typeof v === 'number' && v > 0 && v < 100 ? v : null);
let drawdownColors: DrawdownColors | null = null;
function readDrawdownColors(): DrawdownColors {
  if (drawdownColors) return drawdownColors;
  if (typeof localStorage === 'undefined') return DEFAULT_DRAWDOWN;
  try {
    const kept = JSON.parse(localStorage.getItem(DRAWDOWN_KEY) ?? 'null') as Partial<DrawdownColors> | null;
    drawdownColors = kept ? { green: fall(kept.green), yellow: fall(kept.yellow) } : DEFAULT_DRAWDOWN;
  } catch { drawdownColors = DEFAULT_DRAWDOWN; }
  return drawdownColors;
}
function saveDrawdownColors(c: DrawdownColors) {
  drawdownColors = c;
  localStorage.setItem(DRAWDOWN_KEY, JSON.stringify(c));
  window.dispatchEvent(new Event(DRAWDOWN_EVENT));
}
const onDrawdownColors = (changed: () => void) => {
  const storage = (e: StorageEvent) => { if (e.key === DRAWDOWN_KEY) { drawdownColors = null; changed(); } };
  window.addEventListener(DRAWDOWN_EVENT, changed);
  window.addEventListener('storage', storage);
  return () => { window.removeEventListener(DRAWDOWN_EVENT, changed); window.removeEventListener('storage', storage); };
};
const useDrawdownColors = () => useSyncExternalStore(onDrawdownColors, readDrawdownColors, () => DEFAULT_DRAWDOWN);
/** The deeper fall's colour first, whichever of the two limits is larger */
function drawdownColor(value: number | null, c: DrawdownColors): string {
  if (value === null) return '';
  const rules = ([['green', c.green], ['yellow', c.yellow]] as const).filter((r): r is readonly ['green' | 'yellow', number] => r[1] !== null).sort((x, y) => y[1] - x[1]);
  return rules.find(([, limit]) => value <= -limit)?.[0] ?? '';
}
const drawdownRules = (c: DrawdownColors) => {
  const one = (name: string, v: number | null) => (v === null ? `${name}: ${bold('off')}` : `${name}: fell ${bold(`${v} %`)} or more`);
  return `${one('Green', c.green)}, ${one('yellow', c.yellow)}.`;
};

export function drawdownOf(symbol: string, known: Instrument | undefined, data: ColumnsView | null, last: number | null): number | null {
  const d = data?.data[symbol];
  if (!d?.sinceTop || last === null || !cycleAllowed(symbol, known)) return null;
  return percentFrom(d.sinceTop.price, last);
}
const dayOf = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export function DrawdownCell({ symbol, known, data, last }: { symbol: string; known: Instrument | undefined; data: ColumnsView | null; last: number | null }) {
  const colors = useDrawdownColors();
  const allowed = cycleAllowed(symbol, known);
  const value = drawdownOf(symbol, known, data, last);
  const d = data?.data[symbol];
  if (allowed && !d && waits(data, symbol, 'bars')) return <Waiting what="Drawdown" />;
  const color = drawdownColor(value, colors);
  const top = data?.spxTop;
  const title = !allowed ? `No drawdown: ${cycleText(symbol)}`
    : value === null ? 'Drawdown: prices are being read'
      : `Since the S&P 500's all-time high (${top ? bold(dayOf.format(top.time * 1000)) : '?'}): from ${bold(price(d!.sinceTop!.price))}${d!.sinceTop!.time > (top?.time ?? 0) + 7 * 86_400 ? ' (its first price, as it was listed later)' : ''} to ${bold(price(last))}`;
  return <span className={`xcol num ${color}`} title={title}>{value === null ? '' : wholePercent(value)}</span>;
}

// ---------- Header menus ----------

/** Sent on window once the swing settings changed: the chart reads its swings and divergences again */
export const SWING_PARAMS_EVENT = 'etoro-trading-swing-params';
const swingText = (p: SwingParams) => `Swings: ${bold(p.left)} weeks before, ${bold(p.right)} after, new ones ${bold(p.tentative ? 'counted at once' : 'only once confirmed')}${sameSwings(p, DEFAULT_SWINGS) ? ' (default)' : ''}.`;

/**
 * A column's header: a click opens its filter (the user's wish, 2026-12-19) and, below a line, W's and ↓'s settings (how swings
 * are found, the drawdown's colours). onChanged = the columns' data must be read again.
 */
export function ColumnHead({ k, className, onChanged, onMessage }: { k: ColumnKey; className: string; onChanged: () => void; onMessage: (text: string, error?: boolean) => void }) {
  const [menu, setMenu] = useState<{ x: number; y: number; owner: HTMLElement } | null>(null);
  const colors = useDrawdownColors();
  const { active } = useWatchFilters();
  const filtered = isSet(active[k]);
  const [, setSwings] = useState(0);
  const base = `${COLUMNS[k].label}: ${COLUMNS[k].hint}`;
  const settings = k === 'drawdown' ? `\n${drawdownRules(colors)}` : k === 'trend' ? `\n${swingText(swingParams())}` : '';
  const what = k === 'trend' ? 'filter it or change how swings are found' : k === 'drawdown' ? 'filter it or change the colours' : 'filter it';
  const title = `${base}${settings}${filtered ? `\nFiltered: ${bold(filterText(k, active[k]!))}` : ''}\nClick to ${what}.`;
  const open = (e: ReactMouseEvent<HTMLElement> | ReactKeyboardEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const owner = e.currentTarget;
    setMenu((m) => (m ? null : { x: Math.max(4, Math.min(r.left, window.innerWidth - 270)), y: r.bottom + 2, owner }));
  };
  const close = () => setMenu(null);
  return (
    <>
      <span className={`${className} settable ${filtered ? 'filtered' : ''}`} role="button" tabIndex={0} title={menu ? undefined : title} aria-label={plainText(title)} aria-haspopup="dialog" aria-expanded={!!menu}
        onClick={open} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(e); } }}>{COLUMNS[k].head}</span>
      {menu && createPortal(
        <HeadMenu k={k} at={menu} onClose={close}>
          {k === 'trend' && <SwingPart onChanged={() => { setSwings((n) => n + 1); onChanged(); }} onMessage={onMessage} />}
          {k === 'drawdown' && <DrawdownPart />}
        </HeadMenu>, document.body)}
    </>
  );
}

/** The header's menu: the filter, then a column's own settings below a line */
function HeadMenu({ k, at, onClose, children }: { k: ColumnKey; at: { x: number; y: number; owner: HTMLElement }; onClose: () => void; children: ReactNode }) {
  const box = usePopup(at.owner, onClose, 'input');
  const settings = k === 'trend' || k === 'drawdown';
  return (
    <div ref={box} className="head-menu" role="dialog" aria-label={`${COLUMNS[k].label}: filter${settings ? ' and settings' : ''}`} style={{ left: at.x, top: at.y }}
      onClick={stop} onMouseDown={stop} onPointerDown={stop} onDoubleClick={stop}>
      <FilterPart k={k} />
      {settings && <hr className="head-menu-line" />}
      {children}
    </div>
  );
}

// ---------- Filters ----------

interface FilterOption { value: string; label: string; mark: ReactNode }
const MACD_COLORS: Record<MacdColor, string> = { up: 'MACD above zero, growing', upBack: 'MACD above zero, shrinking', down: 'MACD below zero, growing', downBack: 'MACD below zero, shrinking' };
const iconMark = (cls: string, shape: string) => <span className={`xcol icon ${cls}`}><Icon shape={shape} /></span>;
/** The W filter's order, as the user gave it */
const TREND_FILTER_ORDER: TrendKind[] = ['uptrendBreakDown', 'doubleTop', 'down', 'bearFlag', 'higherLow', 'bullDiv', 'downtrendBreakUp', 'doubleBottom', 'up', 'bullFlag', 'lowerHigh', 'bearDiv'];
/** The values of the columns that show icons, in the menus' order; 'none' = an empty cell (data read, nothing to show) */
export const FILTER_OPTIONS: Partial<Record<ColumnKey, FilterOption[]>> = {
  risk: [
    ...[1, 2, 3, 4].map((n) => ({ value: String(n), label: `Estimate ${n}`, mark: <span className={`xcol num risk${n < 4 ? ' filled' : ''}`}>{n}</span> })),
    ...RISK_CATEGORIES.map((c) => ({ value: c, label: `DEGIRO ${c}, set by you`, mark: <span className={`xcol num risk${categoryLevel(c) < 4 ? ' filled' : ''}`}>{c}</span> })),
    { value: 'none', label: 'None', mark: <span className="xcol num risk" /> },
  ],
  viewed: [
    ...RECENCY.map((r) => ({ value: r.key, label: `Viewed ${r.text}`, mark: <span className="viewed"><span className="square" style={{ background: r.color }} /></span> })),
    { value: 'never', label: 'Not viewed in 12 months', mark: <span className="viewed"><span className="square none" /></span> },
  ],
  ma: [
    // from the most bearish colour to the most bullish (the user's order)
    { value: 'crossDown', label: 'Expected to cross below', mark: iconMark('pink', PHASES.bull.shape) },
    { value: 'bear', label: '20-week under the 50-week', mark: iconMark(PHASES.bear.cls, PHASES.bear.shape) },
    { value: 'below200', label: 'Under the 200-week', mark: iconMark(PHASES.below200.cls, PHASES.below200.shape) },
    { value: 'bounce200', label: 'Back from the 200-week', mark: iconMark(PHASES.bounce200.cls, PHASES.bounce200.shape) },
    { value: 'crossUp', label: 'Expected to cross above', mark: iconMark('light-green', PHASES.bear.shape) },
    { value: 'bull', label: '20-week above the 50-week', mark: iconMark(PHASES.bull.cls, PHASES.bull.shape) },
    { value: 'none', label: 'None', mark: <span className="xcol icon" /> },
  ],
  trend: [
    ...TREND_FILTER_ORDER.map((kind) => ({ value: kind, label: TRENDS[kind].title, mark: iconMark(TRENDS[kind].cls, TRENDS[kind].shape) })),
    { value: 'none', label: 'No clear trend', mark: <span className="xcol icon" /> },
  ],
  osc: (Object.entries(MACD_COLORS) as [MacdColor, string][]).map(([value, label]) => ({ value, label, mark: <span className={`xcol num osc ${value}`} /> })),
};
/** Columns with numbers: a range, as they are shown (signed) */
const RANGE_NOTES: Partial<Record<ColumnKey, string>> = {
  osc: 'The weekly RSI, 0 to 100.',
  streak: 'Days, weeks or months in a row: up positive, down negative. From 3 shows streaks of 3 or more up, up to −3 down.',
  drawdown: 'Percent since the S&P 500\'s high, as shown: up to −30 shows falls of 30 % or more.',
  target: 'Percent to the nearest target or the all-time high, as shown.',
};
const RANGE_UNITS: Partial<Record<ColumnKey, string>> = { drawdown: '%', target: '%' };

/** What a filter lets through, in words */
export function filterText(k: ColumnKey, f: NonNullable<ReturnType<typeof useWatchFilters>['active'][ColumnKey]>): string {
  const unit = RANGE_UNITS[k] ?? '';
  const n = (v: number) => `${v}${unit}`;
  return [
    'values' in f ? f.values.map((v) => FILTER_OPTIONS[k]?.find((o) => o.value === v)?.label ?? v).join(', ') : '',
    !('min' in f) || (f.min === null && f.max === null) ? '' : f.min !== null && f.max !== null ? `${n(f.min)} to ${n(f.max)}` : f.min !== null ? `from ${n(f.min)}` : `up to ${n(f.max!)}`,
  ].filter(Boolean).join('; ');
}

function FilterPart({ k }: { k: ColumnKey }) {
  const { active, setFilter } = useWatchFilters();
  const f = active[k];
  const options = FILTER_OPTIONS[k];
  const range = f && 'min' in f ? { min: f.min, max: f.max } : { min: null, max: null };
  const values = f && 'values' in f ? f.values : [];
  /** The O column has colours to tick and a range of numbers, each kept while the other changes */
  const both = k === 'osc';
  const [text, setText] = useState({ min: range.min === null ? '' : String(range.min), max: range.max === null ? '' : String(range.max) });
  let ticks: ReactNode = null;
  if (options) {
    const toggle = (v: string) => {
      const next = values.includes(v) ? values.filter((x) => x !== v) : [...values, v];
      setFilter(k, both ? { values: next, ...range } : { values: next });
    };
    ticks = (
      <>
        <div className="head-menu-title">Show only</div>
        <div className="filter-options" role="group" aria-label={`Values of ${COLUMNS[k].label}`}>
          {options.map((o) => (
            <label key={o.value} className="check">
              <input type="checkbox" checked={values.includes(o.value)} onChange={() => toggle(o.value)} />
              {o.mark}<span>{o.label}</span>
            </label>
          ))}
        </div>
        <div className="head-menu-note">None ticked: all are shown. Subitems go with their ticker.</div>
        {!both && <button disabled={!values.length} onClick={() => setFilter(k, null)}>Show all</button>}
      </>
    );
    if (!both) return ticks;
  }
  const unit = RANGE_UNITS[k];
  const typed = (side: 'min' | 'max', value: string) => {
    setText((t) => ({ ...t, [side]: value }));
    const v = value.trim().replace('\u2212', '-').replace(',', '.');
    const n = v === '' ? null : Number(v);
    if (n === null || Number.isFinite(n)) setFilter(k, both ? { values, ...range, [side]: n } : { ...range, [side]: n });
  };
  const field = (side: 'min' | 'max', label: string) => (
    <label>
      <span>{label}</span>
      <span className="with-unit"><input type="text" inputMode="decimal" value={text[side]} placeholder="any" onChange={(e) => typed(side, e.target.value)} />{unit}</span>
    </label>
  );
  return (
    <>
      {ticks}
      <div className="head-menu-title">{both ? 'RSI' : 'Show only'}</div>
      {field('min', 'From')}
      {field('max', 'Up to')}
      <div className="head-menu-note">{RANGE_NOTES[k]} Empty: no limit.</div>
      <button disabled={!isSet(f)} onClick={() => { setFilter(k, null); setText({ min: '', max: '' }); }}>Show all</button>
    </>
  );
}

/** A row's value in a column, for its filter: null while it is still being read */
export function columnValue(k: ColumnKey, symbol: string, known: Instrument | undefined, data: ColumnsView | null, last: number | null, now: number): ColumnValue {
  const d = data?.data[symbol];
  const bars = () => !d && waits(data, symbol, 'bars');
  switch (k) {
    case 'risk': {
      const { set, estimate, shares } = riskFigures(symbol, known, data, last);
      if (set) return set.category;
      if (estimate) return String(estimate.level);
      return shares && (bars() || waits(data, symbol, 'earnings')) ? null : 'none';
    }
    case 'viewed':
      return data?.views ? recency(data.views.assets[assetOf(symbol)]?.last, now)?.key ?? 'never' : null;
    case 'ma': {
      if (!cycleAllowed(symbol, known)) return 'none';
      if (!d) return bars() ? null : 'none';
      const a = maAverages(d, last);
      const phase = maPhase({ ...a, touch200: d.touch200, bearWeeks: d.bearWeeks }, last);
      if (!phase) return 'none';
      const cross = maCross(d, last);
      return cross ? (cross.up ? 'crossUp' : 'crossDown') : phase;
    }
    case 'trend':
      if (!cycleAllowed(symbol, known)) return 'none';
      return d ? d.trend?.kind ?? 'none' : bars() ? null : 'none';
    case 'osc': {
      if (!cycleAllowed(symbol, known)) return null;
      const o = d?.osc ? oscNow(d.osc, d.prior ? last : null) : null;
      return o ? { n: Math.round(o.rsi), v: o.color ?? '' } : null;
    }
    case 'streak':
      if (isLine(symbol)) return [];
      return d ? d.streaks.map((s) => s.dir * s.length) : bars() ? null : [];
    case 'drawdown':
      return drawdownOf(symbol, known, data, last);
    case 'target': {
      if (last === null || !data) return null;
      const asset = assetOf(symbol);
      const t = nearestTarget(Object.entries(data.targets).flatMap(([s, list]) => (assetOf(s) === asset ? list : [])), last);
      if (t) return t.percent;
      if (!d?.ath || !cycleAllowed(symbol, known)) return null;
      return percentFrom(last, Math.max(d.ath.price, last));
    }
  }
}

/** One change after another, so that the last one stays */
let swingQueue: Promise<unknown> = Promise.resolve();
function SwingPart({ onChanged, onMessage }: { onChanged: () => void; onMessage: (text: string, error?: boolean) => void }) {
  const [p, setP] = useState(swingParams);
  const [text, setText] = useState({ left: String(p.left), right: String(p.right) });
  const send = (next: SwingParams) => {
    setP(next);
    setText({ left: String(next.left), right: String(next.right) });
    swingQueue = swingQueue.then(() => api<SwingParams>('PUT', '/swing-params', next)).then((saved) => {
      setSwingParams(saved);
      window.dispatchEvent(new Event(SWING_PARAMS_EVENT));
      onChanged();
    }, (e: Error) => onMessage(e.message, true));
  };
  const typed = (k: 'left' | 'right', value: string) => {
    setText((t) => ({ ...t, [k]: value }));
    const n = Number(value);
    if (value !== '' && Number.isInteger(n) && n >= SWING_LIMITS[k].min && n <= SWING_LIMITS[k].max && n !== p[k]) send({ ...p, [k]: n });
  };
  const field = (k: 'left' | 'right', label: string, hint: string) => (
    <label title={hint}>
      <span>{label}</span>
      <input type="number" min={SWING_LIMITS[k].min} max={SWING_LIMITS[k].max} step={1} value={text[k]} onChange={(e) => typed(k, e.target.value)}
        onBlur={() => setText((t) => ({ ...t, [k]: String(p[k]) }))} />
    </label>
  );
  return (
    <>
      <div className="head-menu-title">Swing highs and lows</div>
      {field('left', 'Bars before', `Bars before: a swing high closes higher than this many bars before it, a swing low lower (${SWING_LIMITS.left.min}–${SWING_LIMITS.left.max}).`)}
      {field('right', 'Bars after', `Bars after: and at least as high (low) as this many bars after it (${SWING_LIMITS.right.min}–${SWING_LIMITS.right.max}).`)}
      <label className="check" title="Unconfirmed swings: a close in the newest bars that beats those before it counts as a swing before the bars after it have closed.">
        <input type="checkbox" checked={p.tentative} onChange={(e) => send({ ...p, tentative: e.target.checked })} />
        <span>Count unconfirmed swings</span>
      </label>
      <div className="head-menu-note">Bars are weeks in the W column. The chart&apos;s swing marks and RSI divergence lines follow.</div>
      <button disabled={sameSwings(p, DEFAULT_SWINGS)} title={`Default: ${DEFAULT_SWINGS.left} bars before, ${DEFAULT_SWINGS.right} after, unconfirmed swings counted`} onClick={() => send(DEFAULT_SWINGS)}>Default</button>
    </>
  );
}

function DrawdownPart() {
  const c = useDrawdownColors();
  const [text, setText] = useState({ green: c.green === null ? '' : String(c.green), yellow: c.yellow === null ? '' : String(c.yellow) });
  const typed = (k: 'green' | 'yellow', value: string) => {
    setText((t) => ({ ...t, [k]: value }));
    // Empty: that colour is off
    const n = value.trim() === '' ? null : fall(Number(value));
    if (value.trim() === '' || n !== null) saveDrawdownColors({ ...c, [k]: n });
  };
  const field = (k: 'green' | 'yellow', label: string) => (
    <label title={`${label}: from a fall of this many percent since the S&P 500's high (1–99). Empty: not used.`}>
      <span className={`swatch ${k}`}>{label}</span>
      <span className="with-unit">−<input type="number" min={1} max={99} step={1} value={text[k]} placeholder="off" onChange={(e) => typed(k, e.target.value)}
        onBlur={() => setText({ green: c.green === null ? '' : String(c.green), yellow: c.yellow === null ? '' : String(c.yellow) })} />%</span>
    </label>
  );
  const same = c.green === DEFAULT_DRAWDOWN.green && c.yellow === DEFAULT_DRAWDOWN.yellow;
  return (
    <>
      <div className="head-menu-title">Drawdown colours</div>
      {field('green', 'Green')}
      {field('yellow', 'Yellow')}
      <div className="head-menu-note">From a fall of this much or more since the S&amp;P 500&apos;s high; the deeper limit wins. Empty: colour not used.</div>
      <button disabled={same} title={`Default: green from −${DEFAULT_DRAWDOWN.green} %, yellow from −${DEFAULT_DRAWDOWN.yellow} %`} onClick={() => {
        saveDrawdownColors(DEFAULT_DRAWDOWN);
        setText({ green: String(DEFAULT_DRAWDOWN.green), yellow: String(DEFAULT_DRAWDOWN.yellow) });
      }}>Default</button>
    </>
  );
}

export function TargetCell({ symbol, known, data, last }: { symbol: string; known: Instrument | undefined; data: ColumnsView | null; last: number | null }) {
  if (last === null || !data) return <span className="xcol num" />;
  const asset = assetOf(symbol);
  const targets = Object.entries(data.targets).flatMap(([s, list]) => (assetOf(s) === asset ? list : []));
  const t = nearestTarget(targets, last);
  if (t) {
    const others = targets.length > 1 ? `\n${bold(targets.length)} targets: ${targets.map((x) => bold(price(x))).join(', ')}` : '';
    return <span className="xcol num cyan" title={`To the nearest target, ${bold(price(t.price))}${others}`}>{wholePercent(t.percent)}</span>;
  }
  const ath = data.data[symbol]?.ath;
  if (!data.data[symbol] && cycleAllowed(symbol, known) && waits(data, symbol, 'bars')) return <Waiting what="All-time high" />;
  if (!ath || !cycleAllowed(symbol, known)) return <span className="xcol num" title="No target line. The all-time high is only shown where the drawdown counts." />;
  const high = Math.max(ath.price, last);
  const percent = percentFrom(last, high);
  return (
    <span className="xcol num" title={`No target line: to the all-time high, ${bold(price(high))}${high > ath.price ? ' (now)' : ` (week of ${bold(weekOf.format(ath.time * 1000))})`}`}>
      {wholePercent(percent)}
    </span>
  );
}

// ---------- The open ticker's hint in the top bar ----------

/** The last answers by ticker, so that a hint opened again shows at once */
const tickerCache = new Map<string, ColumnsView>();
/** All columns of one ticker, whichever list is shown and whichever columns are chosen (the user's wish, 2026-12-18) */
function useTickerColumns(symbol: string): ColumnsView | null {
  const [data, setData] = useState<{ symbol: string; view: ColumnsView } | null>(() => (tickerCache.has(symbol) ? { symbol, view: tickerCache.get(symbol)! } : null));
  usePoll(async (isCurrent) => {
    const view = await api<ColumnsView>('GET', `/columns?symbol=${encodeURIComponent(symbol)}&cols=${Object.keys(COLUMNS).join(',')}`).catch(() => null);
    if (!view) return;
    tickerCache.set(symbol, view);
    if (isCurrent()) setData({ symbol, view });
  }, 60_000, symbol);
  return data?.symbol === symbol ? data.view : tickerCache.get(symbol) ?? null;
}

/** Analysts' forecasts of the ticker whose hint is open; kept while the page is */
const forecasts = new Map<string, Forecast | null>();
function useForecast(symbol: string): Forecast | undefined {
  const [, setRead] = useState(0);
  useEffect(() => {
    if (forecasts.has(symbol)) return;
    let current = true;
    // A moment first: a mouse that only passes over must not use up one of the day's few requests
    const timer = setTimeout(() => void api<Forecast | null>('GET', `/estimates?symbol=${encodeURIComponent(symbol)}`).then((f) => {
      // A problem may be over at the next look
      if (!f || !('problem' in f)) forecasts.set(symbol, f); else forecasts.set(symbol, f), setTimeout(() => forecasts.delete(symbol), 60_000);
      if (current) setRead((n) => n + 1);
    }).catch(() => {}), 600);
    return () => { current = false; clearTimeout(timer); };
  }, [symbol]);
  return forecasts.get(symbol) ?? undefined;
}

interface TickerTipProps {
  symbol: string; known: Instrument | undefined; quote: MarketQuote | undefined; account: AccountView | null; alarms: Alarm[];
  /** The text lines above the columns: name, holdings, lists */
  lines: string;
  /** Where: left or right edge (from the window's right), and top or bottom (from the window's bottom); kept on screen */
  at: { left?: number; right?: number; top?: number; bottom?: number };
}
/** A ticker's hint as a box, in the top bar and the watchlist (the user's wishes, 2026-12-18): a title can only be text */
export function TickerTip({ symbol, known, quote, account, alarms, lines, at }: TickerTipProps) {
  const data = useTickerColumns(symbol);
  const forecast = useForecast(symbol);
  const zacks = useZacks(known?.market === 'us' ? symbol : null, 600);
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const h = box.current?.offsetHeight ?? 0;
    if (h !== height) setHeight(h);
  });
  const wanted = at.top ?? window.innerHeight - (at.bottom ?? 0) - height;
  const top = Math.max(8, Math.min(wanted, window.innerHeight - height - 8));
  return createPortal(
    <div ref={box} className="close-tip ticker-tip" role="tooltip" style={{ left: at.left, right: at.right, top }}>
      <div className="tip-lines"><HintText text={lines} /></div>
      <TickerColumns symbol={symbol} known={known} data={data} forecast={forecast} zacks={zacks} last={quote?.last ?? null} account={account} alarms={alarms} />
    </div>,
    document.body,
  );
}

/** One line of the hint: the cell (or another sign) on the left, the text; sep = a line above it */
interface TipRow { key: string; cell?: ReactNode; text: ReactNode; sep?: boolean }
/** Squares of the cap sizes, larger for larger caps (the user's wish, 2026-12-19), in the emoji's colours */
const CAP_SQUARES = { mega: { size: 12, color: '#55acee' }, large: { size: 10, color: '#78b159' }, mid: { size: 8, color: '#f4900c' }, small: { size: 6, color: '#dd2e44' } } as const;
const CapSquare = ({ size }: { size: keyof typeof CAP_SQUARES }) => (
  <span className="cap-square" style={{ width: CAP_SQUARES[size].size, height: CAP_SQUARES[size].size, background: CAP_SQUARES[size].color }} aria-hidden="true" />
);
const DAY_MS = 86_400_000;
const days = (ms: number) => { const n = Math.round(ms / DAY_MS); return `${n} ${n === 1 ? 'day' : 'days'}`; };
/** Time since the last earnings against the time to the next (the user's wish, 2026-12-19) */
function EarningsBar({ last, next, now }: { last: number; next: number; now: number }) {
  const part = Math.min(1, Math.max(0, (now - last) / (next - last)));
  const title = `Earnings: ${days(now - last)} since the last (${weekdayDate.format(last)}), ${next > now ? `${days(next - now)} to the next` : 'the next is due'}`;
  return <span className="earnings-bar" title={title} role="img" aria-label={title}><span style={{ width: `${part * 100}%` }} /></span>;
}
const streakNode = (s: Streak) => {
  const name = (n: number) => UNIT_NAMES[s.unit][n === 1 ? 0 : 1];
  const main = <><b>{s.length} {name(s.length)}</b> {s.dir > 0 ? 'up' : 'down'} in a row</>;
  return s.after ? <>{main}, then <b>{s.after} {name(s.after)}</b> {s.dir > 0 ? 'down' : 'up'}</> : main;
};

/**
 * A column's lines in the hint, beside its cell; none where the cell is empty. Numbers that are in the cell aren't repeated.
 * What changes is bold, the fixed words not (the user's wish, 2026-12-19).
 */
function hintRows(k: ColumnKey, symbol: string, known: Instrument | undefined, data: ColumnsView, last: number | null, now: number, cell: ReactNode, forecast?: Forecast, zacks?: ZacksRank | 'failed'): TipRow[] {
  const d = data.data[symbol];
  switch (k) {
    case 'risk': {
      const { set, estimate, cap, v, shares, profit, count, ratios, growth } = riskFigures(symbol, known, data, last);
      // Profit, valuation and revenue show also where there is no estimate, such as before the volatility is read
      const worth: TipRow[] = [
        ...(profit ? [{ key: 'profit', text: <HintText text={ratios ? `${profitText(profit)}: ${ratios}` : profitText(profit)} /> }] : []),
        ...(zacks && zacks !== 'failed' && zacks.rank ? [{ key: 'zacks-rank', text: <>Zacks rank: <b className={zacksTone(zacks.rank)}>{zacks.rank} {ZACKS_MEANING[zacks.rank]}</b></> }] : []),
        ...(zacks && zacks !== 'failed' && zacks.forwardPe ? [{ key: 'forward-pe', text: <>Forward P/E: <b>{zacks.forwardPe.toFixed(1)}</b> (Zacks, on this fiscal year&apos;s expected earnings)</> }] : []),
        ...(growth ? [{ key: 'growth', text: <HintText text={growth} /> }] : []),
      ];
      const expected = forecastLine(forecast);
      if (expected) worth.push({ key: 'forecast', text: <HintText text={expected} /> });
      if (!set && !estimate) return worth;
      const rows: TipRow[] = [{ key: 'risk', cell, text: set ? <>DEGIRO category <b>{set.category}</b>, set by you on <b>{plainDay.format(set.at)}</b></> : <>Risk estimate <b>{estimate!.level}</b> of 4</> }];
      // The square on the left, so that "Market cap" lines up with the other labels (the user's wish, 2026-12-19)
      if (cap && count) rows.push({ key: 'cap', cell: <CapSquare size={capSize(cap)} />, text: <>Market cap: <b>{capSize(cap)} (${compact.format(cap * 1e9)})</b></> });
      else if (shares && profit !== null) rows.push({ key: 'cap', text: 'Market cap: not known' });
      if (!isLine(symbol)) rows.push({ key: 'volatility', text: v ? <>Yearly volatility: <b>{v.percent.toFixed(1)} %</b></> : d ? 'Yearly volatility: fewer than 120 closed days' : 'Yearly volatility: daily closes are being read' });
      return [...rows, ...worth];
    }
    case 'viewed': {
      if (!data.views) return [];
      const view = data.views.assets[assetOf(symbol)];
      const earnings = data.earnings[symbol];
      const close = unseenEarnings(earnings, view?.last, now);
      const unseen = close !== null && close >= data.views.since;
      const rows: TipRow[] = [];
      // Without the view itself and its square (the user's wish, 2026-12-18): what is left is about earnings
      if (unseen) rows.push({ key: 'unseen', text: 'Not viewed since its earnings' });
      if (earnings?.next) {
        const next = Date.parse(`${earnings.next.day}T12:00:00Z`);
        const lastReport = earnings.past[0]?.time;
        rows.push({
          key: 'next', cell: lastReport && next > lastReport ? <EarningsBar last={lastReport} next={next} now={now} /> : undefined,
          text: <>Next earnings: <b>{weekdayDate.format(next)}</b> ({earnings.next.confirmed ? 'confirmed' : 'estimated'})</>,
        });
      }
      return rows;
    }
    case 'ma': {
      if (!cycleAllowed(symbol, known) || !d) return [];
      const a = maAverages(d, last);
      const phase = a ? maPhase({ ...a, touch200: d.touch200, bearWeeks: d.bearWeeks }, last) : null;
      if (!phase) return [];
      const cross = maCross(d, last);
      // A line above MA (the user's wish, 2026-12-19)
      return [
        { key: 'ma', cell, text: <>MA: <b>{PHASES[phase].text}</b></>, sep: true },
        ...(cross ? [{ key: 'cross', text: <>Expected: the 20-week average crosses <b>{cross.up ? 'above' : 'below'}</b> the 50-week in <b>{cross.bars} {cross.bars === 1 ? 'week' : 'weeks'}</b> if the price stays at <b>{price(last)}</b></> }] : []),
      ];
    }
    case 'trend': return cycleAllowed(symbol, known) && d?.trend ? [{ key: k, cell, text: <TrendText t={TRENDS[d.trend.kind]} /> }] : [];
    case 'osc': {
      const o = cycleAllowed(symbol, known) && d?.osc ? oscNow(d.osc, d.prior ? last : null) : null;
      return o ? [{ key: k, cell, text: <>Weekly RSI <b>{o.rsi.toFixed(1)}</b>{o.color ? `, ${MACD_COLORS[o.color]}` : ''}</> }] : [];
    }
    case 'streak': return !isLine(symbol) && d?.streaks.length ? [{ key: k, cell, text: <>{d.streaks.map((s, n) => <span key={n} className="tip-line">{streakNode(s)}</span>)}</> }] : [];
    case 'drawdown': return drawdownOf(symbol, known, data, last) === null ? [] : [{ key: k, cell, text: "since the S&P 500's high" }];
    case 'target': {
      if (last === null) return [];
      const asset = assetOf(symbol);
      const t = nearestTarget(Object.entries(data.targets).flatMap(([s, list]) => (assetOf(s) === asset ? list : [])), last);
      if (t) return [{ key: k, cell, text: <>to the target <b>{price(t.price)}</b></> }];
      return d?.ath && cycleAllowed(symbol, known) ? [{ key: k, cell, text: <>to the all-time high <b>{price(Math.max(d.ath.price, last))}</b></> }] : [];
    }
  }
}

interface TickerColumnsProps {
  symbol: string; known: Instrument | undefined; data: ColumnsView | null; last: number | null; account: AccountView | null; alarms: Alarm[]; forecast?: Forecast; zacks?: ZacksRank | 'failed';
}
/** Every column's cell and its lines, as in the watchlist, for the top bar's hint (the user's wish, 2026-12-18). Ext is in the chart's legend. */
function TickerColumns({ symbol, known, data, last, forecast, zacks }: TickerColumnsProps) {
  if (!data) return null;
  const now = Date.now();
  const noop = () => {};
  const cell = (k: ColumnKey): ReactNode => {
    switch (k) {
      case 'risk': return <RiskCell symbol={symbol} known={known} data={data} last={last} onChanged={noop} onMessage={noop} />;
      case 'viewed': return null;
      case 'ma': return <MaCell symbol={symbol} known={known} data={data} last={last} />;
      case 'trend': return <TrendCell symbol={symbol} known={known} data={data} />;
      case 'osc': return <OscCell symbol={symbol} known={known} data={data} last={last} />;
      case 'streak': return <StreakCell symbol={symbol} data={data} />;
      case 'drawdown': return <DrawdownCell symbol={symbol} known={known} data={data} last={last} />;
      case 'target': return <TargetCell symbol={symbol} known={known} data={data} last={last} />;
    }
  };
  const rows = (Object.keys(COLUMNS) as ColumnKey[]).flatMap((k) => hintRows(k, symbol, known, data, last, now, cell(k), forecast, zacks));
  if (!rows.length) return null;
  return (
    <div className="ticker-columns">
      {rows.map(({ key, cell: c, text, sep }, n) => (
        <div key={key} className={`watch tip-row ${key}`}>
          {/* Not as the first: the box has a line above the columns already */}
          {sep && n > 0 && <span className="tip-sep" />}
          <span className="tip-cell">{c}</span><span className="tip-text">{text}</span>
        </div>
      ))}
    </div>
  );
}

/** What a ticker's hint needs, kept by the page in a ref, so that tables that are memo'd don't draw again with each price */
export interface TickerHintSource {
  /** Name, holdings and where it is in the lists. name = for a ticker whose name the page doesn't know */
  hintFor: (symbol: string, name?: string) => string;
  known: (symbol: string) => Instrument | undefined;
  quotes: Record<string, MarketQuote>;
  account: AccountView | null;
  alarms: Alarm[];
}
export const TickerHints = createContext<{ current: TickerHintSource | null }>({ current: null });
/**
 * The same hint for a ticker anywhere in the app (the user's wish, 2026-12-18): spread props(symbol) on the element that shows
 * it and render box. place: where the box goes from the element. extra: a line at the end, such as the watchlist's folding hint.
 */
export function useTickerTip(place: 'below' | 'above' | 'left') {
  const source = useContext(TickerHints);
  const [tip, setTip] = useState<{ symbol: string; extra: string; name?: string; at: TickerTipProps['at'] } | null>(null);
  const props = (symbol: string, extra = '', name?: string) => ({
    onMouseEnter: (e: ReactMouseEvent<HTMLElement>) => {
      const r = e.currentTarget.getBoundingClientRect();
      const at = place === 'left' ? { right: window.innerWidth - r.left + 8, top: r.top }
        : place === 'above' ? { left: r.left, bottom: window.innerHeight - r.top + 6 } : { left: r.left, top: r.bottom + 6 };
      setTip({ symbol, extra, name, at });
    },
    onMouseLeave: () => setTip(null),
  });
  const s = source.current;
  const box = tip && s ? (
    <TickerTip symbol={tip.symbol} known={s.known(tip.symbol)} quote={s.quotes[tip.symbol]} account={s.account} alarms={s.alarms}
      lines={[s.hintFor(tip.symbol, tip.name), tip.extra].filter(Boolean).join('\n')} at={tip.at} />
  ) : null;
  return { props, box, hide: () => setTip(null) };
}
