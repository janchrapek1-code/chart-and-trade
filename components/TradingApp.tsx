'use client';

import { RequestLogLink } from './RequestLogLink';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent } from 'react';
import { asAssets, assetOf, learnAssets, sessionLabel } from '@/shared/assets';
import { drawdownAllowed, setSwingParams } from '@/shared/columns';
import { bold, HINT_LINE } from '@/shared/hints';
import type { Expiry } from '@/shared/futures';
import { readView, type ValuationView } from '@/shared/valuationSeries';
import { elementStyle, readStyles, stylesIn, type ChartStyles } from '@/shared/chartStyles';
import { isCoin, maxDecimals, shownDecimals, tiny } from '@/shared/decimals';
import { defaultStyle, MAX_PATH_POINTS } from '@/shared/drawings';
import {
  ALARMS_GROUP, CLOSED_GROUP, DEFAULT_GROUP, groupRank, INTERVALS, LEVELS_GROUP, LINE_GROUPS, ORDERS_GROUP, POSITIONS_GROUP, PROFITS_GROUP, STOPS_GROUP, TRADINGVIEW_GROUP, WAITING_GROUP,
  type AccountView, type Alarm, type AppState, type ChangePeriod, type ClosedPosition, type Drawing, type DrawingType, type EtoroAlertsView, type Interval, type Flag, type LineStyle,
  type ListItem, type MarketQuote, type PatternSource, type PendingOrder, type Point, type Position, type Side, type Split, type Style, type Template, type WaitingOrder, type Note,
} from '@/shared/types';
import { isEconomic, isIndex, isLine, notOnEtoro, sourceOf } from '@/shared/external';
import { parseFormula } from '@/shared/formula';
import { shownName, shownTicker } from '@/shared/names';
import type { Outlier } from '@/shared/outliers';
import { COLLAR, SPX_SYMBOL, spxLines, type SpxLevels } from '@/shared/spx';
import { CASH_INDICES } from '@/shared/sessions';
import { ALARM_DRAWINGS, indicatorKey as lineKeyOf, lineName, readIndicatorKey, type AlarmLine } from '@/shared/lineAlarms';
import { EconomyBar, useEconomy } from './EconomyBar';
import { breakeven, closeCause, closedIn, isPeriod, netProfit, periodName, splitsSince, type BepLine, type Period } from '@/shared/positions';
import { etoroUrl, researchLinks } from '@/shared/research';
import { guessTvSymbol, sameTicker, tvUrl, withoutExchange } from '@/shared/tradingview';
import { areaOf, withTicker } from '@/shared/tvWatchlist';
import { addedBelow, CHANGE_PERIODS, groupEnd, holdings, holdingText, keepFolds, listedText, parentsOf, setListed, transfer, type Known, type Part } from '@/shared/watchlist';
import { useAlarmSignals, type Reached } from './Alarms';
import { api, download, setShownAccount, usePoll } from './api';
import StatementImport from './StatementImport';
import AccountPanel, { type AccountTab } from './AccountPanel';
import ChartView, { type CloseMark } from './ChartView';
import { IndicatorBar, IndicatorGroup, type Switches } from './IndicatorMenu';
import { dollars, formatPrice, quantity, signed } from './numbers';
import { TickerHints, TickerTip, type TickerHintSource } from './WatchColumns';
import {
  DEFAULT_INDICATORS, higherOf, INDICATORS, isLower, lowerShown, MAX_LOWER, MAX_SMAS, moveLower, openLower, readIndicators, STARRED, SWITCHES,
  type IndicatorKey, type IndicatorSettings,
} from '@/shared/indicatorList';
import { ghostOf, type LayerItem } from './drawingLayer';
import DrawingToolbar from './DrawingToolbar';
import ImportDialog from './ImportDialog';
import { NotesDialog, NotesPanel } from './Notes';
import { parseNumber, PriceField } from './fields';
import Backup, { useBrowserSettings } from './Backup';
import { HINTS, isDrawing, ShownIcon, TOOL_NAMES, type Tool } from './icons';
import { AboutPanel, EtoroListsPanel, ZacksPanel, ZacksTab } from './SidePanels';
import { PANELS, SIDE_TABS, Splitter, Tools, type Panels, type SideTab } from './Layout';
import Logo from './Logo';
import IntervalMenu from './IntervalMenu';
import ListsMenu from './ListsMenu';
import { useDragOrder } from './dragOrder';
import Menu from './Menu';
import MiniCharts from './MiniCharts';
import { readMini, type MiniSettings } from '@/shared/miniCharts';
import Notifications, { type NearTarget } from './Notifications';
import { etoroDay, expectedLevels, levelsByAsset, MARGIN_COLOR_FROM, settled, urgencies, type Frames, type Hidden } from './nearLevels';
import { readableOnLight, resolveColor, textOn, THEME_KEY, withOpacity, type Theme } from './theme';
import TickerDialog from './TickerDialog';
import Watchlist from './Watchlist';
import Zacks from './Zacks';
import OrderTicket, { lastLeverage, type Ticket } from './OrderTicket';
import MarginDialog from './MarginDialog';
import Hints from './Hints';
import SpxDialog from './SpxDialog';
import StyleDialog from './StyleDialog';
import SeasonalityChart from './SeasonalityChart';
import { useBelowData } from './belowData';
import { BELOW_CHARTS, readBelow, type BelowKey } from '@/shared/belowCharts';

const LEVELS = { stopLoss: 'Stop loss', takeProfit: 'Take profit' } as const;
const MINI_KEY = 'etoro-trading-mini-charts';
/** Added margin up to this many dollars leaves a stop loss its colour without margin */
type LevelName = keyof typeof LEVELS;
/** What follows the trigger price in the ticket until it is changed by hand */
const byHand = (name: string) => (name === 'takeProfit' ? { autoTp: false } : name === 'stopLoss' ? { autoSl: false } : {});
/** How long the stop loss and take profit of a waiting order stay after the mouse left its line, so that they can be reached */
const HOVER_MS = 1500;
type Kind = 'order' | 'position' | 'waiting';
type Row = PendingOrder | Position | WaitingOrder;
const rowId = (row: Row) => ('positionId' in row ? row.positionId : 'orderId' in row ? row.orderId : row.id);
/** In UTC seconds, 0 = unknown */
const createdAt = (row: Row) => (Date.parse(('positionId' in row ? row.opened : row.created) ?? '') || 0) / 1000;
/** " RTH" or " 24/7" after what is said of a trade in one of those */
const inSession = (symbol: string) => { const label = sessionLabel(symbol); return label ? ` ${label}` : ''; };
const describe = (kind: Kind, row: Row) => `${row.side === 'buy' ? 'buy' : 'short'} $${row.amount}${kind === 'position' ? '' : kind === 'order' ? ' order' : ' (waiting list)'}${inSession(row.symbol)}`;
/** The built-in group a line of the chart belongs to, by its key */
const lineGroup = (key: string) =>
  /^(order|position|waiting):stopLoss:/.test(key) ? STOPS_GROUP : /^(order|position|waiting):takeProfit:/.test(key) ? PROFITS_GROUP
    : key.startsWith('order:') ? ORDERS_GROUP : /^(position|bep|first):/.test(key) ? POSITIONS_GROUP
    : key.startsWith('waiting:') ? WAITING_GROUP : key.startsWith('alarm:') ? ALARMS_GROUP : /^(found|spx):/.test(key) ? LEVELS_GROUP : null;
const HIDE_HINT = 'Click it, then Delete takes it off the chart (and ↑ ↓ move it, where it can be dragged)';
const SETTINGS_KEY = 'etoro-trading-view';
const shortDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const NO_SPLITS: Split[] = [];
/** Close markers removed from the chart, per account */
const REMOVED_CLOSES_KEY = 'etoro-trading-removed-closes';
/** Close markers whose closing price stays drawn, per account */
const KEPT_CLOSES_KEY = 'etoro-trading-kept-closes';
/** Lines of orders and positions taken off the chart, per account, as "ticker|key" */
const HIDDEN_LINES_KEY = 'etoro-trading-hidden-lines';
/** Frames of close levels that were hidden with a click, by frameKey() */
const HIDDEN_FRAMES_KEY = 'etoro-trading-hidden-frames';
/** Points left out of the automatic scale, per ticker */
const OUTLIERS_KEY = 'etoro-trading-outliers';
/** The style last used for each kind of shape; new shapes start with it */
const STYLES_KEY = 'etoro-trading-styles';
/** How everything on the chart looks that isn't a drawing (shared/chartStyles.ts) */
const CHART_STYLES_KEY = 'etoro-trading-chart-styles';
const SPX_KEY = 'etoro-trading-spx-levels';
const MAX_COMPARED = 6;
/** Symbols of the tickers opened last, the newest first */
const RECENT_KEY = 'etoro-trading-recent';
const MAX_RECENT = 300;
/** Indicators that are always shown, per "ticker|timeframe" */
const PINS_KEY = 'etoro-trading-pins';
/** Hidden drawing groups by ticker (the user's wish, 2026-12-19): each ticker starts with all shown */
const HIDDEN_GROUPS_KEY = 'etoro-trading-hidden-groups';
/** Keys of the faint lines of closed positions that are previewed to be restored */
const RESTORE_CLOSE = 'restore-close:';
const INDICATOR_KEYS: string[] = INDICATORS.map((i) => i.key);
const knownIndicators = (list: unknown) => (Array.isArray(list) ? list.filter((k): k is IndicatorKey => INDICATOR_KEYS.includes(k)) : []);
const LABELS = { indicators: 'Indicator values', price: 'Current price', lines: 'Prices of horizontal lines', orders: 'Orders, positions and alarms', closeUnits: 'Units closed, on their rays', tpProfit: 'Expected P/L, on take profits and stop losses' };
type Labels = Record<keyof typeof LABELS, boolean>;

/** What can be hidden at once. Orders, positions and alarms stay: they have their own groups. */
const SHOWN = {
  overlays: { name: 'Indicators', what: 'all indicators on the chart' },
  lower: { name: 'Lower', what: 'all indicators below the chart' },
  drawings: { name: 'Drawings', what: 'all drawings' },
};
type Shown = Record<keyof typeof SHOWN, boolean>;

/** stay = until it is dismissed */
interface Message { text: string; error?: boolean; stay?: boolean }

/** A change to a drawing or a watchlist that can be undone. key: changes with the same key in quick succession become one. */
interface Change { what: string; undo: () => unknown; redo: () => unknown; key?: string; at: number }
const MAX_UNDO = 100;
/** Changes of the same drawing closer together than this, such as typing its text, are undone at once */
const MERGE_MS = 1000;
const MAX_BACK = 100;
const shapeName = (d: Drawing) => (TOOL_NAMES.find(([t]) => t === d.type)?.[1] ?? 'drawing').toLowerCase();
/** The same list, except for which sections are folded */
const sameItems = (a: ListItem[], b: ListItem[]) => JSON.stringify(a.map(({ folded: _, ...i }) => i)) === JSON.stringify(b.map(({ folded: _, ...i }) => i));

export default function TradingApp() {
  const [state, setState] = useState<AppState | null>(null);
  const [quotes, setQuotes] = useState<Record<string, MarketQuote>>({});
  const [listId, setListId] = useState<string | null>(null);
  const [loadedItems, setListItems] = useState<ListItem[] | null>(null);
  const [itemsOf, setItemsOf] = useState<string | null>(null);
  // Never another list's, not even until this one's are loaded: the list would scroll by them
  const listItems = itemsOf === listId ? loadedItems : null;
  const [changePeriod, setChangePeriod] = useState<ChangePeriod>('D');
  // Mini charts of the watchlist's tickers in place of the chart (the user's wish, 2026-12-21)
  const [mini, setMini] = useState<MiniSettings>({ on: false, choices: {} });
  useEffect(() => {
    try { setMini(readMini(JSON.parse(localStorage.getItem(MINI_KEY) ?? 'null'))); } catch { /* none saved */ }
  }, []);
  const changeMini = (change: (old: MiniSettings) => MiniSettings) => setMini((old) => {
    const next = change(old);
    localStorage.setItem(MINI_KEY, JSON.stringify(next));
    return next;
  });
  /** The day of a Zacks rank that was clicked, highlighted on that ticker's chart; n = which click */
  const [zacksDay, setZacksDay] = useState<{ symbol: string; day: string; rank: number | null; n: number } | null>(null);
  /** A ticker's chart was opened while they are on: it shows until the user goes back */
  const [miniAway, setMiniAway] = useState(false);
  const [miniRows, setMiniRows] = useState<{ symbol: string; section?: string }[]>([]);
  /** Where the ticker's hint is open (the button's place), while the mouse is on it */
  const [tickerTip, setTickerTip] = useState<DOMRect | null>(null);
  /** For tickers' hints elsewhere in the page (useTickerTip()) */
  const hintSource = useRef<TickerHintSource | null>(null);
  /** Grows when the list or a note was saved, for what the watchlist shows of them */
  const [savedCount, setSavedCount] = useState(0);
  const somethingSaved = useCallback(() => setSavedCount((n) => n + 1), []);
  /** A ticker without prices whose notes show */
  const [info, setInfo] = useState<string | null>(null);
  /** The row that was clicked, as a ticker can be in several sections */
  const openRow = useRef<ListItem | null>(null);
  const [recent, setRecent] = useState<string[]>([]);
  const [account, setAccount] = useState<AccountView | null>(null);
  const [symbol, setSymbol] = useState<string | null>(null);
  const [interval, setIntervalName] = useState<Interval>('OneHour');
  // Those without a star, so that new intervals begin with one
  const [unstarred, setUnstarred] = useState<Interval[]>([]);
  const [foldedIntervals, setFoldedIntervals] = useState<string[]>([]);
  const [indicators, setIndicators] = useState<IndicatorSettings>(DEFAULT_INDICATORS);
  /** In the top bar */
  const [starred, setStarred] = useState<IndicatorKey[]>(STARRED);
  const [hiddenValues, setHiddenValues] = useState<IndicatorKey[]>([]);
  const [pins, setPins] = useState<Record<string, IndicatorKey[]>>({});
  const [hiddenGroups, setHiddenGroups] = useState<Record<string, string[]>>({});
  const hiddenGroupsHere = useMemo(() => new Set(symbol ? hiddenGroups[symbol] ?? [] : []), [hiddenGroups, symbol]);
  const groupShown = (id: string) => !hiddenGroupsHere.has(id);
  /** Shows or hides groups on the open ticker only */
  const showGroups = (ids: string[], show: boolean) => {
    if (!symbol) return;
    setHiddenGroups((old) => {
      const here = (old[symbol] ?? []).filter((x) => !ids.includes(x));
      const next = { ...old, [symbol]: show ? here : [...here, ...ids] };
      if (!next[symbol].length) delete next[symbol];
      localStorage.setItem(HIDDEN_GROUPS_KEY, JSON.stringify(next));
      return next;
    });
  };
  /** The group whose deleted lines show faintly, to be clicked back */
  const [restoring, setRestoring] = useState<string | null>(null);
  /** Keys of support, resistance and SPX divergences found on the chart, taken off or not */
  const [levelKeys, setLevelKeys] = useState<string[]>([]);
  const [smaText, setSmaText] = useState('20, 50, 100, 200');
  const [labels, setLabels] = useState<Labels>({ indicators: true, price: true, lines: true, orders: true, closeUnits: true, tpProfit: true });
  const [shown, setShown] = useState<Shown>({ overlays: true, lower: true, drawings: true });
  const [log, setLog] = useState(false);
  /** What is shown as a line (isLine) has a scale of its own, linear unless the user changes it there */
  const [economicLog, setEconomicLog] = useState(false);
  /** Over which closed positions realized P/L is counted, also for the breakeven line */
  const [period, setPeriod] = useState<Period>('all');
  /** Which opening dates History shows */
  const [historyPeriod, setHistoryPeriod] = useState<Period>('all');
  const [tab, setTab] = useState<AccountTab>('orders');
  const [styles, setStyles] = useState<Partial<Record<DrawingType, Style>>>({});
  /** Choosing a ticker to open, to add to the watchlist, or to compare with */
  const [choosing, setChoosing] = useState<'open' | 'add' | 'compare' | null>(null);
  /** Adding from a row of the watchlist: that row, then what was added below it. Empty from the + at the top. */
  const addBelow = useRef<ListItem[]>([]);
  /** What was typed before the window for choosing a ticker was open */
  const [typedTicker, setTypedTicker] = useState('');
  const [heikin, setHeikin] = useState(false);
  /** A chart below the prices in place of the indicators there (the user's wish, 2026-12-19) */
  const [below, setBelow] = useState<BelowKey | null>(null);
  const [valuationView, setValuationView] = useState<ValuationView>('pe');
  const [adjusted, setAdjusted] = useState(false);
  const [compare, setCompare] = useState<string[]>([]);
  const [hiddenCompare, setHiddenCompare] = useState<string[]>([]);
  const [customStyles, setChartStyles] = useState<ChartStyles>({});
  const [spx, setSpx] = useState<SpxLevels>(COLLAR);
  const [dialog, setDialog] = useState<'styles' | 'spx' | null>(null);
  /** The waiting order under the mouse: only then its stop loss and take profit are drawn */
  const [hoveredWaiting, setHoveredWaiting] = useState<string | null>(null);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onHover = useCallback((key: string | null) => {
    const id = /^waiting:[^:]+:(.*)$/.exec(key ?? '')?.[1];
    if (id) {
      clearTimeout(hoverTimer.current);
      hoverTimer.current = undefined;
      setHoveredWaiting(id);
    } else hoverTimer.current ??= setTimeout(() => { hoverTimer.current = undefined; setHoveredWaiting(null); }, HOVER_MS);
  }, []);
  const [importing, setImporting] = useState(false);
  const [searchingNotes, setSearchingNotes] = useState(false);
  /** Alt+N was pressed */
  const [addingNote, setAddingNote] = useState(false);
  const noteAdded = useCallback(() => setAddingNote(false), []);
  useEffect(() => setAddingNote(false), [symbol]);
  /** Changes when drawings and notes must be loaded again */
  const [version, setVersion] = useState(0);
  const [tool, setTool] = useState<Tool>('cursor');
  const [activeGroup, setActiveGroup] = useState(DEFAULT_GROUP);
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  /** The id of a path that the Path tool continues */
  const [continuing, setContinuing] = useState<string | null>(null);
  const [alarms, setAlarms] = useState<Alarm[]>([]);
  /** While an alarm is dragged or saved, what the service says is old */
  const alarmBusy = useRef(0);
  const draggingAlarm = useRef(false);
  /** Each alarm's price from before it was dragged or moved by keys */
  const alarmFrom = useRef(new Map<string, number>());
  /** For undo and redo, which were made when the alarms were other ones */
  const alarmsRef = useRef(alarms);
  alarmsRef.current = alarms;
  const alarmQueue = useRef<Promise<unknown>>(Promise.resolve());
  /** A stop loss or take profit was clicked that could belong to several orders or positions */
  const [choice, setChoice] = useState<{ name: LevelName; price: number; rows: [Kind, Row][] } | null>(null);
  const [theme, setTheme] = useState<Theme>('dark');
  const chartStyles = useMemo(() => stylesIn(customStyles, theme), [customStyles, theme]);
  const [panels, setPanels] = useState<Panels>(PANELS);
  const sideTab = panels.tab ?? 'watchlist';
  const showTab = (tab: SideTab) => setPanels((p) => ({ ...p, tab }));
  const showSide = () => setPanels((p) => (p.side ? p : { ...p, side: true }));
  const [ticket, setTicket] = useState<Ticket | null>(null);
  /** The position whose margin is being changed; withOthers = the change is offered for the asset's other positions too */
  const [margin, setMargin] = useState<{ positionId: string; withOthers: boolean } | null>(null);
  const [decimals, setDecimals] = useState(2);
  const ticketSending = useRef(false);
  const [message, setMessage] = useState<Message | null>(null);
  const [connection, setConnection] = useState<Record<string, string | null>>({});
  // Undo and redo run later than the render that recorded them, so they read these
  const symbolRef = useRef(symbol);
  symbolRef.current = symbol;
  const listIdRef = useRef(listId);
  listIdRef.current = listId;
  const listItemsRef = useRef(listItems);
  listItemsRef.current = listItems;
  const undoStack = useRef<Change[]>([]);
  const redoStack = useRef<Change[]>([]);
  /** Shows the undo, redo, back and forward buttons anew */
  const [, setHistoryVersion] = useState(0);
  const historyChanged = () => setHistoryVersion((v) => v + 1);
  const record = (change: Omit<Change, 'at'>) => {
    const top = undoStack.current.at(-1);
    const now = Date.now();
    if (change.key && top?.key === change.key && now - top.at < MERGE_MS) Object.assign(top, { redo: change.redo, at: now });
    else undoStack.current = [...undoStack.current, { ...change, at: now }].slice(-MAX_UNDO);
    redoStack.current = [];
    historyChanged();
  };
  const step = async (from: typeof undoStack, to: typeof undoStack, run: (c: Change) => unknown) => {
    const change = from.current.pop();
    if (!change) return;
    to.current.push(change);
    historyChanged();
    await run(change);
  };
  const undo = () => step(undoStack, redoStack, (c) => c.undo());
  const redo = () => step(redoStack, undoStack, (c) => c.redo());

  /** Tickers opened one after the other, for back and forward */
  const visited = useRef<{ list: string[]; at: number }>({ list: [], at: -1 });
  const goingBack = useRef(false);
  useEffect(() => {
    if (!symbol) return;
    const v = visited.current;
    if (goingBack.current) goingBack.current = false;
    else if (v.list[v.at] !== symbol) {
      v.list = [...v.list.slice(0, v.at + 1), symbol].slice(-MAX_BACK);
      v.at = v.list.length - 1;
    }
    historyChanged();
  }, [symbol]);
  const go = (by: number) => {
    const v = visited.current;
    const at = v.at + by;
    if (at < 0 || at >= v.list.length) return;
    v.at = at;
    if (v.list[at] === symbolRef.current) { historyChanged(); return; }
    goingBack.current = true;
    setSymbol(v.list[at]);
  };

  useBrowserSettings();
  // Another ticker's notes come with it
  useEffect(() => setInfo(null), [symbol]);
  /** The nearest of eToro's dated futures of the ticker to expire */
  const [future, setFuture] = useState<Expiry | null>(null);
  useEffect(() => {
    setFuture(null);
    if (!symbol) return;
    let current = true;
    api<{ future: Expiry | null }>('GET', `/future?symbol=${encodeURIComponent(symbol)}`).then((r) => { if (current) setFuture(r.future ?? null); }, () => {});
    return () => { current = false; };
  }, [symbol]);
  const barColors = useMemo(() => {
    const of = (key: string) => {
      const s = elementStyle(chartStyles, key);
      // Text needs more contrast than a bar (the user's wish): in light mode darker, and without the bar's opacity
      return theme === 'light' ? readableOnLight(resolveColor(s.color, theme)) : withOpacity(s.color, s.opacity, theme);
    };
    return { blue: of('bar.blue'), orange: of('bar.orange') };
  }, [chartStyles, theme]);

  // The O column and its filter are coloured as the MACD histogram of the chart
  useEffect(() => {
    for (const name of ['up', 'upBack', 'down', 'downBack']) {
      const s = elementStyle(chartStyles, `macd.${name}`);
      const solid = resolveColor(s.color, theme);
      document.documentElement.style.setProperty(`--macd-${name}`, withOpacity(s.color, s.opacity, theme));
      document.documentElement.style.setProperty(`--macd-${name}-text`, textOn(solid));
    }
  }, [chartStyles, theme]);

  const [barsVersion, setBarsVersion] = useState(0);
  const [loadingOpens, setLoadingOpens] = useState(false);
  const [exporting, setExporting] = useState(false);
  /** The year of More → Tax information, the last one at first */
  const [taxYear, setTaxYear] = useState(() => new Date().getFullYear() - 1);
  const [taxing, setTaxing] = useState(false);
  const fail = useCallback((e: unknown) => setMessage({ text: (e as Error).message, error: true }), []);
  const report = useCallback((source: string, problem: string | null) => {
    setConnection((c) => (c[source] === problem ? c : { ...c, [source]: problem }));
  }, []);
  const chartError = useCallback((problem: string | null) => report('chart', problem), [report]);

  useEffect(() => {
    if (!message || message.error || message.stay) return;
    const timer = setTimeout(() => setMessage(null), 5000);
    return () => clearTimeout(timer);
  }, [message]);

  // Remember the view between visits
  useEffect(() => {
    if (document.documentElement.dataset.theme === 'light') setTheme('light');
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
      if (saved.interval in INTERVALS) setIntervalName(saved.interval);
      if (Array.isArray(saved.unstarred)) setUnstarred(saved.unstarred.filter((i: unknown) => Object.keys(INTERVALS).includes(i as string)));
      if (Array.isArray(saved.foldedIntervals)) setFoldedIntervals(saved.foldedIntervals.filter((s: unknown) => typeof s === 'string'));
      if (saved.indicators) {
        const next = readIndicators(saved.indicators);
        setIndicators(next);
        setSmaText(next.smaPeriods.join(', '));
      }
      // In the list's order until the bar's own order was saved (it can be dragged since 2026-12-19)
      if (Array.isArray(saved.starred)) {
        const keys = knownIndicators(saved.starred);
        setStarred(saved.starredOrdered ? keys : INDICATORS.filter((i) => keys.includes(i.key)).map((i) => i.key));
      }
      setHiddenValues(knownIndicators(saved.hiddenValues));
      if (saved.labels) setLabels((l) => ({ ...l, ...saved.labels }));
      if (saved.shown) setShown((s) => ({ ...s, ...saved.shown }));
      setLog(saved.log === true);
      setEconomicLog(saved.economicLog === true);
      if (isPeriod(saved.period)) setPeriod(saved.period);
      if (isPeriod(saved.historyPeriod)) setHistoryPeriod(saved.historyPeriod);
      if (typeof saved.changePeriod === 'string' && Object.hasOwn(CHANGE_PERIODS, saved.changePeriod)) setChangePeriod(saved.changePeriod as ChangePeriod);
      if (saved.panels) setPanels((p) => ({ ...p, ...saved.panels }));
      setHeikin(saved.heikin === true);
      setBelow(readBelow(saved.below));
      setValuationView(readView(saved.valuationView));
      setAdjusted(saved.adjusted === true);
      if (Array.isArray(saved.compare)) setCompare([...new Set<string>(saved.compare.filter((s: unknown) => typeof s === 'string').map(asAssets))].slice(0, MAX_COMPARED));
      if (Array.isArray(saved.hiddenCompare)) setHiddenCompare(saved.hiddenCompare.filter((s: unknown) => typeof s === 'string').slice(0, MAX_COMPARED));
      setChartStyles(readStyles(JSON.parse(localStorage.getItem(CHART_STYLES_KEY) ?? '{}')));
      // A collar that ended makes room for the one this version knows
      const levels: SpxLevels = { ...COLLAR, ...JSON.parse(localStorage.getItem(SPX_KEY) ?? '{}') };
      setSpx(levels.until < COLLAR.from ? { ...COLLAR, gamma: levels.gamma, gammaAt: levels.gammaAt } : levels);
      setStyles(JSON.parse(localStorage.getItem(STYLES_KEY) ?? '{}'));
      setHiddenGroups(JSON.parse(localStorage.getItem(HIDDEN_GROUPS_KEY) ?? '{}'));
      setPins(Object.fromEntries(Object.entries(JSON.parse(localStorage.getItem(PINS_KEY) ?? '{}')).map(([place, list]) => [place, knownIndicators(list)])));
      setRecent([...new Set<string>((JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]') as string[]).map(asAssets))]);
      if (saved.listId) setListId(saved.listId);
      if (saved.symbol) setSymbol(saved.symbol);
    } catch { /* unreadable settings: keep the defaults */ }
  }, []);
  useEffect(() => {
    if (symbol) localStorage.setItem(SETTINGS_KEY, JSON.stringify({ interval, unstarred, foldedIntervals, indicators, starred, starredOrdered: true, hiddenValues, symbol, labels, shown, log, economicLog, panels, listId, period, historyPeriod, changePeriod, heikin, adjusted, compare, hiddenCompare, below, valuationView }));
  }, [interval, unstarred, foldedIntervals, indicators, starred, hiddenValues, symbol, labels, shown, log, economicLog, panels, listId, period, historyPeriod, changePeriod, heikin, adjusted, compare, hiddenCompare, below, valuationView]);
  const changeChartStyles = (next: ChartStyles) => {
    setChartStyles(next);
    localStorage.setItem(CHART_STYLES_KEY, JSON.stringify(next));
  };
  useEffect(() => {
    if (symbol && asAssets(symbol) === symbol) setRecent((old) => [symbol, ...old.filter((s) => s !== symbol)].slice(0, MAX_RECENT));
  }, [symbol]);
  useEffect(() => {
    if (recent.length) localStorage.setItem(RECENT_KEY, JSON.stringify(recent));
  }, [recent]);
  const changeTheme = (next: Theme) => {
    setTheme(next);
    document.documentElement.dataset.theme = next;
    localStorage.setItem(THEME_KEY, next);
  };

  const loaded = state !== null;
  usePoll(async () => {
    if (loaded) return;
    try {
      const first = await api<AppState>('GET', '/state');
      // Before anything is drawn with it
      learnAssets(first.assets ?? {});
      setSwingParams(first.swingParams);
      setState(first);
      report('service', null);
    } catch (e) { report('service', (e as Error).message); }
  }, 2000, String(loaded));

  // Keep the chosen list valid, and load what is in it
  useEffect(() => {
    if (state && !state.lists.some((l) => l.id === listId)) setListId(state.lists[0].id);
  }, [state, listId]);
  useEffect(() => {
    if (!listId || !loaded) return;
    let current = true;
    api<ListItem[]>('GET', `/lists/${listId}`).then((i) => {
      if (!current) return;
      setListItems(i);
      setItemsOf(listId);
    }, () => { /* deleted: the effect above takes another one */ });
    return () => { current = false; };
  }, [listId, loaded, version]);
  const saveItems = async (next: ListItem[], undoable = true) => {
    const [id, before] = [listIdRef.current, listItemsRef.current];
    // Nothing of a list that isn't loaded yet
    if (!id || !before) return;
    if (undoable && !sameItems(before, next)) {
      record({ what: 'the change to the watchlist', undo: () => restoreItems(id, before), redo: () => restoreItems(id, next) });
    }
    setListItems(next);
    listItemsRef.current = next;
    try {
      const saved = await api<ListItem[]>('PUT', `/lists/${id}`, next);
      // The service gives a ticker's other places in this list the same subitems
      if (Array.isArray(saved) && !sameItems(saved, next) && listItemsRef.current === next) {
        setListItems(saved);
        listItemsRef.current = saved;
      }
      somethingSaved();
    } catch (e) {
      fail(e);
      setListItems((now) => (now === next ? before : now));
    }
  };
  /** Puts a list back as it was, but leaves its sections and subitems folded as they are now */
  const restoreItems = async (id: string, items: ListItem[]) => {
    if (id !== listIdRef.current || !listItemsRef.current) {
      await api('PUT', `/lists/${id}`, items).catch(fail);
      // Its loading can have begun before this was saved
      if (id === listIdRef.current) {
        setListItems(items);
        setItemsOf(id);
      }
      setListId(id);
      somethingSaved();
      return;
    }
    await saveItems(keepFolds(items, listItemsRef.current), false);
  };

  /** Lists that change together: both are saved or neither */
  const saveTogether = async (changes: { id: string; before: ListItem[]; items: ListItem[] }[]): Promise<boolean> => {
    try {
      const saved = await api<{ id: string; items: ListItem[] }[]>('PUT', '/lists', changes);
      const open = saved.find((s) => s.id === listIdRef.current);
      if (open) {
        setListItems(open.items);
        setItemsOf(open.id);
        listItemsRef.current = open.items;
      }
      somethingSaved();
      return true;
    } catch (e) {
      fail(e);
      return false;
    }
  };
  const transferTickers = async (picks: number[], target: { id: string; items: ListItem[] }, section: number, copy: boolean): Promise<boolean> => {
    const [from, before] = [listIdRef.current, listItemsRef.current];
    if (!from || !before) return false;
    const inList = target.id === from;
    const done = transfer(before, picks, inList ? before : target.items, section, copy);
    const changes = [{ id: from, before, items: done.from }, ...(inList ? [] : [{ id: target.id, before: target.items, items: done.to }])]
      .filter((c) => !sameItems(c.before, c.items));
    const name = [...(inList ? [] : [state?.lists.find((l) => l.id === target.id)?.name ?? 'the other list']), ...(section < 0 ? [] : [target.items[section].section || '(no name)'])].join(' › ') || 'the end of the list';
    if (!changes.length) {
      setMessage({ text: `Nothing to do: ${name} has ${picks.length === 1 ? 'it' : 'them'} already.` });
      return true;
    }
    if (!await saveTogether(changes)) return false;
    const back = changes.map((c) => ({ id: c.id, before: c.items, items: c.before }));
    const foldedAsNow = (list: typeof changes) => list.map((c) => (c.id === listIdRef.current && listItemsRef.current ? { ...c, items: keepFolds(c.items, listItemsRef.current) } : c));
    record({ what: copy ? 'copying tickers' : 'moving tickers', undo: () => saveTogether(foldedAsNow(back)), redo: () => saveTogether(foldedAsNow(changes)) });
    setMessage({ text: `${copy ? 'Copied' : 'Moved'} ${done.added} to ${name}.${done.there ? ` ${done.there} ${done.there === 1 ? 'was' : 'were'} there already.` : ''}` });
    return true;
  };

  /** What is in every list, for the ticker's hint and Add to watchlist */
  const [contents, setContents] = useState<Record<string, ListItem[]>>({});
  const [contentsLook, setContentsLook] = useState(0);
  const lookAgain = () => setContentsLook((n) => n + 1);
  usePoll(async (isCurrent) => {
    const found = await Promise.all((state?.lists ?? []).map((l) => api<ListItem[]>('GET', `/lists/${l.id}`).then((items) => [l.id, items] as const, () => null)));
    if (isCurrent()) setContents((old) => ({ ...old, ...Object.fromEntries(found.flatMap((x) => (x ? [x] : []))) }));
  }, 60_000, `${state?.lists.map((l) => l.id).join()}|${version}|${savedCount}|${contentsLook}`);
  /** One after the other, each on the list as it is saved by then */
  const placing = useRef(Promise.resolve());
  /** A list or section to show in the watchlist, at the open ticker if it is there (n tells a new click from the last) */
  const [reveal, setReveal] = useState<{ list: string; part: number | null; n: number } | null>(null);
  const showPlace = (id: string, part: Part | null) => {
    setListId(id);
    setPanels((p) => ({ ...p, side: true, tab: 'watchlist' }));
    setReveal((old) => ({ list: id, part: part?.at ?? null, n: (old?.n ?? 0) + 1 }));
  };
  const setPlace = (id: string, part: Part | null, on: boolean) => {
    if (!symbol) return;
    const ticker = symbol;
    const name = state?.lists.find((l) => l.id === id)?.name ?? 'the list';
    setContents((old) => ({ ...old, [id]: setListed(old[id] ?? [], ticker, part, on) ?? old[id] }));
    placing.current = placing.current.then(async () => {
      try {
        const before = await api<ListItem[]>('GET', `/lists/${id}`);
        const items = setListed(before, ticker, part, on);
        if (!items) throw new Error(`The sections of ${name} were changed meanwhile. Try again.`);
        if (sameItems(before, items) || !await saveTogether([{ id, before, items }])) { lookAgain(); return; }
        const put = (from: ListItem[], to: ListItem[]) => () =>
          saveTogether([{ id, before: from, items: id === listIdRef.current && listItemsRef.current ? keepFolds(to, listItemsRef.current) : to }]);
        record({ what: `${on ? 'adding' : 'removing'} ${shownTicker(ticker)} ${on ? 'to' : 'from'} ${name}`, undo: put(items, before), redo: put(before, items) });
      } catch (e) {
        fail(e);
        lookAgain();
      }
    });
  };

  // The list that is open, the chart, and everything in the lower panel
  const also = [...new Set([symbol, ticket?.symbol, ...[...(account?.orders ?? []), ...(account?.positions ?? []), ...(account?.waiting ?? []), ...alarms].map((x) => x.symbol)].filter((s) => s))].sort().join();
  const watchKey = loaded && listId ? `${listId}|${listItems?.filter((i) => i.symbol).length}|${also}` : '';
  usePoll(async (isCurrent) => {
    if (!watchKey) return;
    try {
      const list = await api<MarketQuote[]>('GET', `/quotes?list=${listId}&period=${changePeriod}&symbols=${encodeURIComponent(also)}`);
      if (!isCurrent()) return;
      setQuotes(Object.fromEntries(list.map((q) => [q.symbol, q])));
      report('quotes', null);
    } catch (e) { report('quotes', (e as Error).message); }
  }, 2000, watchKey);

  const shownMode = useRef<AppState['mode'] | undefined>(undefined);
  // The account whose orders and positions are on the screen: the state can know of a switch some seconds earlier
  shownMode.current = account?.mode ?? state?.mode;
  setShownAccount(account?.mode ?? '');
  /** The real account, until it is certain that the key may trade with it */
  const readOnly = state?.mode === 'real' && !(account?.mode === 'real' && account.canTrade);

  const instruments = state?.instruments;
  /** The same function until the instruments change, so that History isn't rendered again with every price update */
  const priceDecimals = useCallback((s: string) => maxDecimals(s, instruments ?? []), [instruments]);

  const refreshAccount = useCallback(async () => {
    try {
      const next = await api<AccountView>('GET', '/account');
      const { assets } = next;
      if (assets && learnAssets(assets)) {
        // A listing got its asset meanwhile: what is grouped by asset is worked out again, History too (it is memo)
        setState((s) => s && { ...s, assets });
        setClosed((old) => ({ ...old, list: old.list && [...old.list] }));
      }
      setAccount(next);
      if (next.mode && shownMode.current && next.mode !== shownMode.current) {
        // Switched in another tab: what was being prepared was for the other account
        setTicket(null);
        setMargin(null);
      }
      if (next.mode) setState((s) => (s && s.mode !== next.mode ? { ...s, mode: next.mode! } : s));
      if (next.notices.length) setMessage({ text: shownTicker(next.notices.join(' ')), error: true });
      report('account', null);
      return next;
    } catch (e) { report('account', (e as Error).message); return null; }
  }, [report]);
  // Look more often while an order or a position is changing
  usePoll(refreshAccount, account?.orders.some((o) => o.busy) || account?.positions.some((p) => p.changing) ? 2500 : 10_000, '');

  // Closed positions, for the history, the realized P/L and the breakeven lines. Looked at again when positions change.
  const [closed, setClosed] = useState<{ list: ClosedPosition[] | null; problem: string | null }>({ list: null, problem: null });
  const realized = useMemo(() => (closed.list ? closedIn(closed.list, period) : null), [closed.list, period]);

  // Closed positions marked on the chart, like on Bybit. Removed markers are remembered per account.
  const [removedCloses, setRemovedCloses] = useState<Record<string, string[]>>({});
  useEffect(() => {
    try { setRemovedCloses(JSON.parse(localStorage.getItem(REMOVED_CLOSES_KEY) ?? '{}')); } catch { /* none */ }
    try { setKeptCloses(JSON.parse(localStorage.getItem(KEPT_CLOSES_KEY) ?? '{}')); } catch { /* none */ }
  }, []);
  const [keptCloses, setKeptCloses] = useState<Record<string, string[]>>({});
  const [hiddenLines, setHiddenLines] = useState<Record<string, string[]>>({});
  useEffect(() => {
    try { setHiddenLines(JSON.parse(localStorage.getItem(HIDDEN_LINES_KEY) ?? '{}')); } catch { /* none */ }
  }, []);
  const changeHidden = (mode: string, change: (ids: string[]) => string[]) => setHiddenLines((old) => {
    const next = { ...old, [mode]: change(old[mode] ?? []) };
    localStorage.setItem(HIDDEN_LINES_KEY, JSON.stringify(next));
    return next;
  });
  /** Takes lines off the chart; undo or the group's Restore brings them back */
  const hideLines = (entries: string[], what: string) => {
    const mode = accountKey;
    const hide = () => changeHidden(mode, (ids) => [...ids.filter((x) => !entries.includes(x)), ...entries]);
    const show = () => changeHidden(mode, (ids) => ids.filter((x) => !entries.includes(x)));
    hide();
    record({ what, undo: show, redo: hide });
  };
  const keepClose = (some: string[], keep: boolean) => setKeptCloses((old) => {
    const ids = (old[accountKey] ?? []).filter((x) => !some.includes(x));
    const next = { ...old, [accountKey]: keep ? [...ids, ...some] : ids };
    localStorage.setItem(KEPT_CLOSES_KEY, JSON.stringify(next));
    return next;
  });
  const accountKey = account?.mode ?? state?.mode ?? 'sim';
  const setRemoved = (mode: string, change: (ids: string[]) => string[]) => setRemovedCloses((old) => {
    const next = { ...old, [mode]: change(old[mode] ?? []) };
    localStorage.setItem(REMOVED_CLOSES_KEY, JSON.stringify(next));
    return next;
  });
  const removeClose = (gone: string[]) => {
    const mode = accountKey;
    const add = () => setRemoved(mode, (ids) => [...ids.filter((x) => !gone.includes(x)), ...gone]);
    add();
    record({ what: gone.length > 1 ? 'removing close markers' : 'removing a close marker', undo: () => setRemoved(mode, (ids) => ids.filter((x) => !gone.includes(x))), redo: add });
  };
  const [savedFrames, setSavedFrames] = useState<Hidden>({});
  useEffect(() => {
    try { setSavedFrames(JSON.parse(localStorage.getItem(HIDDEN_FRAMES_KEY) ?? '{}')); } catch { /* none */ }
  }, []);
  const changeFrames = useCallback((change: (old: Hidden) => Hidden) => setSavedFrames((old) => {
    const next = change(old);
    if (next !== old) localStorage.setItem(HIDDEN_FRAMES_KEY, JSON.stringify(next));
    return next;
  }), []);
  const urgency = useMemo(() => urgencies(account, accountKey, alarms), [account, accountKey, alarms]);
  // Applied at once, so that what reappears doesn't first show without its frame, and saved, so that it stays
  const hiddenFrames = useMemo(() => settled(savedFrames, urgency, etoroDay(Date.now())), [savedFrames, urgency]);
  useEffect(() => {
    if (hiddenFrames !== savedFrames) changeFrames((old) => settled(old, urgency, etoroDay(Date.now())));
  }, [hiddenFrames, savedFrames, urgency, changeFrames]);
  const frames: Frames = {
    mode: accountKey, hidden: hiddenFrames, current: symbol,
    onHide: (keys, hide) => {
      const day = etoroDay(Date.now());
      const before = keys.map((key) => [key, hide ? { urgency: urgency.get(key) ?? 0, day } : hiddenFrames[key]] as const).filter(([, was]) => was);
      const put = () => changeFrames((old) => ({ ...old, ...Object.fromEntries(before) }));
      const remove = () => changeFrames((old) => Object.fromEntries(Object.entries(old).filter(([key]) => !keys.includes(key))));
      const [act, back] = hide ? [put, remove] : [remove, put];
      act();
      record({ what: hide ? 'hiding a frame' : 'showing frames again', undo: back, redo: act });
    },
  };
  const [outliers, setOutliers] = useState<Record<string, Outlier[]>>({});
  useEffect(() => {
    try { setOutliers(JSON.parse(localStorage.getItem(OUTLIERS_KEY) ?? '{}')); } catch { /* none */ }
  }, []);
  const ownOutliers = useMemo(() => (symbol && outliers[symbol]) || [], [outliers, symbol]);
  /** Leaves points out of the automatic scale, or counts them again */
  const changeOutliers = (some: Outlier[], leaveOut: boolean) => {
    const ticker = symbol;
    if (!ticker) return;
    const keys = new Set(some.map((o) => JSON.stringify(o)));
    const set = (out: boolean) => setOutliers((old) => {
      const rest = (old[ticker] ?? []).filter((o) => !keys.has(JSON.stringify(o)));
      const { [ticker]: _, ...others } = old;
      const list = out ? [...rest, ...some] : rest;
      const next = list.length ? { ...others, [ticker]: list } : others;
      localStorage.setItem(OUTLIERS_KEY, JSON.stringify(next));
      return next;
    });
    set(leaveOut);
    record({ what: leaveOut ? 'leaving a point out of the auto scale' : 'counting a point in the auto scale again', undo: () => set(!leaveOut), redo: () => set(leaveOut) });
  };
  /** eToro's history keeps the prices and units from before a split, but the chart doesn't */
  const [splits, setSplits] = useState<{ symbol: string; list: Split[] } | null>(null);
  const hasCloses = !!closed.list?.some((p) => assetOf(p.symbol) === symbol);
  useEffect(() => {
    if (!symbol || !hasCloses) return;
    let current = true;
    api<Split[]>('GET', `/splits?symbol=${encodeURIComponent(symbol)}`).then((list) => { if (current) setSplits({ symbol, list }); }, () => { /* the markers stay as they are */ });
    return () => { current = false; };
  }, [symbol, hasCloses]);
  const closeMarks = useMemo<CloseMark[]>(() => {
    if (!closed.list || !symbol) return [];
    const removed = new Set(removedCloses[accountKey] ?? []);
    const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
    const own = closed.list.filter((p) => assetOf(p.symbol) === symbol && !p.staking && !removed.has(p.positionId)).map((p) => ({ ...p, since: splits?.symbol === symbol ? splitsSince(splits.list, Date.parse(p.closed) / 1000) : 1 }));
    return own.map((p) => ({
      id: p.positionId, time: Math.floor(Date.parse(p.closed) / 1000), price: p.closeRate / p.since, units: p.units * p.since, side: p.side, profit: netProfit(p), stopped: netProfit(p) < 0 && closeCause(p) === 'stopLoss',
      brief: `${p.side === 'buy' ? 'Long' : 'Short'}${p.leverage !== 1 ? ` ×${p.leverage}` : ''}${inSession(p.symbol)} ${bold(dollars(p.amount))} · ${bold(formatPrice(p.openRate))} → ${bold(formatPrice(p.closeRate))} · ${bold(signed(netProfit(p), '$'))}`,
      lines: [
        `Closed ${p.side === 'buy' ? 'long' : 'short'}${p.leverage !== 1 ? ` ×${p.leverage}` : ''}${inSession(p.symbol)} · ${dollars(p.amount)}`,
        `Opened ${bold(when(p.opened))} at ${bold(formatPrice(p.openRate))}`,
        `Closed ${bold(when(p.closed))} at ${bold(formatPrice(p.closeRate))}`,
        ...(p.since === 1 ? [] : [`Before a split: that is ${bold(formatPrice(p.closeRate / p.since))} at today's prices`]),
        `P/L ${bold(signed(netProfit(p), '$'))}${p.amount ? ` (${bold(signed((netProfit(p) / p.amount) * 100, '%'))})` : ''} after fees`,
        `${bold(signed(p.profit, '$'))} before fees${p.fees ? `, fees ${bold(dollars(p.fees))}${p.feesEstimated ? ' (estimated)' : ''}` : p.fees === null ? ', fees unknown' : ''}`,
      ],
    }));
  }, [closed.list, symbol, removedCloses, accountKey, splits]);
  // Only a position that opens, closes or is partly closed changes the history, so it is read again only then (units count for partly closed ones)
  const closedKey = loaded && account ? `${account.mode}|${account.positions.map((p) => `${p.positionId}:${p.units}`).sort().join()}` : '';
  useEffect(() => setClosed({ list: null, problem: null }), [account?.mode]);
  useEffect(() => {
    if (!closedKey) return;
    let current = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const list = await api<ClosedPosition[]>('GET', '/history');
        if (current) setClosed((old) => (JSON.stringify(old.list) === JSON.stringify(list) && !old.problem ? old : { list, problem: null }));
      } catch (e) {
        if (!current) return;
        setClosed((old) => ({ ...old, problem: (e as Error).message }));
        // eToro may refuse for a while: try again in a minute
        retry = setTimeout(load, 60_000);
      }
    };
    void load();
    return () => { current = false; clearTimeout(retry); };
  }, [closedKey]);

  const refreshAlarms = useCallback(async () => {
    const busy = alarmBusy.current;
    try {
      const next = await api<Alarm[]>('GET', '/alarms');
      if (!busy && !alarmBusy.current && !draggingAlarm.current) setAlarms((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
      report('alarms', null);
    } catch (e) { report('alarms', (e as Error).message); }
  }, [report]);
  usePoll(refreshAlarms, 2000, '');
  const [etoroAlerts, setEtoroAlerts] = useState<EtoroAlertsView>({ alerts: [], problem: null });
  /** Dismissed here, although the service may not know yet */
  const dismissed = useRef(new Set<string>());
  usePoll(async () => {
    try {
      const next = await api<EtoroAlertsView>('GET', '/etoro-alerts');
      next.alerts = next.alerts.filter((a) => !dismissed.current.has(a.id));
      setEtoroAlerts((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    } catch { /* the alarms above report a missing service */ }
  }, 3000, '');
  const reached = useMemo<Reached[]>(() => [
    ...alarms.flatMap((a) => (a.triggered && !a.seen ? [{ ...a, triggered: a.triggered }] : [])),
    ...etoroAlerts.alerts.map((a) => ({ id: a.id, symbol: a.symbol, price: a.price, triggered: a.reached, etoro: true })),
  ], [alarms, etoroAlerts]);
  /** Shows the change at once, then what the service made of it */
  const changeAlarms = async (change: (all: Alarm[]) => Alarm[], method: string, path: string, body?: unknown) => {
    setAlarms(change);
    alarmBusy.current++;
    // One after the other: saving waits for a quote, and quick undos could end in the wrong order
    const sent = alarmQueue.current.then(() => api(method, path, body)).catch(fail);
    alarmQueue.current = sent;
    await sent;
    alarmBusy.current--;
    await refreshAlarms();
  };
  /** line = on a trend line, ray or indicator line: the service works its price out */
  const saveAlarm = (id: string, target: string, price: number, line?: AlarmLine) => changeAlarms((all) => {
    const old = all.find((a) => a.id === id);
    const next: Alarm = { id, symbol: target, price, above: true, created: old?.created ?? Date.now(), ...(line ? { line } : {}) };
    return old ? all.map((a) => (a.id === id ? next : a)) : [...all, next];
  }, 'PUT', '/alarms', { id, symbol: target, price, ...(line ? { line } : {}) });
  /**
   * The Alarm button while a trend line, ray (also horizontal ones) or a line of an indicator over the bars is selected: an alarm
   * when the price reaches that line, on the scale shown now (the user's wish, 2026-12-19), or the alarm off again. false = none selected.
   */
  const lineAlarm = (): boolean => {
    if (!symbol || !selected) return false;
    const drawing = drawings.find((d) => d.id === selected && ALARM_DRAWINGS.includes(d.type));
    const indicator = drawing ? null : readIndicatorKey(selected);
    if (!drawing && !indicator) return false;
    const spec: AlarmLine = { interval, log: line ? economicLog : log, ...(drawing ? { drawing: drawing.id } : { indicator: indicator!.key === 'gaussian' ? { ...indicator!, gaussian: indicators.gaussianSettings } : indicator! }) };
    const name = lineName(spec, drawing?.type);
    const same = (a: Alarm) => assetOf(a.symbol) === symbol && !!a.line && (drawing ? a.line.drawing === drawing.id : !!a.line.indicator && lineKeyOf(a.line.indicator) === selected && a.line.interval === interval);
    const active = alarms.find((a) => same(a) && !a.triggered);
    if (active) {
      deleteAlarm(active.id);
      record({ what: 'taking the alarm off the line', undo: () => saveAlarm(active.id, active.symbol, active.price, active.line), redo: () => deleteAlarm(active.id) });
      setMessage({ text: `The alarm on ${name} is off.` });
      return true;
    }
    // One that rang is set again
    const id = alarms.find(same)?.id ?? crypto.randomUUID();
    const price = Number((drawing?.points.at(-1)?.price ?? quotes[symbol]?.bid ?? 0).toFixed(decimals));
    void saveAlarm(id, symbol, price, spec);
    record({ what: 'setting an alarm on the line', undo: () => deleteAlarm(id), redo: () => saveAlarm(id, symbol, price, spec) });
    setMessage({ text: `Alarm set on ${name}: it rings when the price reaches the line${drawing && drawing.type !== 'hline' && drawing.type !== 'hray' ? `, also beyond its end, as on the ${line ? economicLog ? 'log' : 'linear' : log ? 'log' : 'linear'} scale shown now` : ''}. The Alarm button takes it off while the line is selected.` });
    return true;
  };
  /** Changes when notifications were marked as read outside their menu */
  const [readVersion, setReadVersion] = useState(0);
  const seenAlarm = (a: Reached) => {
    // Confirming it with OK also reads its notification
    api('POST', '/notifications/read', { ids: [a.etoro ? `etoro:${a.id}` : `alarm:${a.id}:${a.triggered}`] }).then(() => setReadVersion((v) => v + 1), () => {});
    if (!a.etoro) return changeAlarms((all) => all.map((x) => (x.id === a.id ? { ...x, seen: true } : x)), 'POST', `/alarms/${a.id}/seen`);
    dismissed.current.add(a.id);
    setEtoroAlerts((old) => ({ ...old, alerts: old.alerts.filter((x) => x.id !== a.id) }));
    return api('POST', `/etoro-alerts/${a.id}/seen`).catch(fail);
  };
  useAlarmSignals(reached);
  /** The account panel shows this row once, framed for a moment: a notification's position, order or waiting order */
  const [focus, setFocus] = useState<{ id: string; at: number } | null>(null);
  const showNear = (of: string, target: NearTarget) => {
    void openTicker(of);
    setTab(target.kind === 'position' ? 'positions' : target.kind === 'order' ? 'orders' : 'waiting');
    if (panels.view) showView('trading');
    else setPanels((p) => (p.bottom ? p : { ...p, bottom: true }));
    setFocus({ id: target.id, at: Date.now() });
  };
  /** The app as one view (null) or as two tabs. Nothing stays selected on a chart that can't be seen, so Delete can't remove it. */
  const showView = (view: Panels['view']) => {
    if (view === 'trading') { setSelected(null); setTool('cursor'); setChoice(null); }
    setPanels((p) => ({ ...p, view }));
  };
  const heldAssets = useMemo(() => new Set((account?.positions ?? []).map((p) => assetOf(p.symbol))), [account?.positions]);
  /** From a notification: the margin window of the asset's position, with its other positions offered */
  const marginOf = (of: string) => {
    const own = (account?.positions ?? []).filter((p) => assetOf(p.symbol) === assetOf(of));
    if (!own.length) return;
    if (assetOf(of) !== symbol) void openTicker(of);
    openMargin(own[0].positionId, own.length > 1);
  };
  /** From a notification of a stop loss or take profit: a new order for as many units as that position had, at today's price */
  const reopen = async (of: string, time: number, cause: 'stopLoss' | 'takeProfit') => {
    if (ticketBlocked()) return;
    const near = (closed.list ?? []).filter((c) => assetOf(c.symbol) === assetOf(of) && Math.abs(Date.parse(c.closed) - time) < 30 * 60_000);
    const best = near.find((c) => closeCause(c) === cause) ?? near[0];
    if (!best) {
      setMessage({ text: closed.list ? `The closed ${shownTicker(assetOf(of))} position isn't in the history yet. Try again in a minute.` : 'The history is still loading. Try again in a moment.' });
      return;
    }
    // A ticker that isn't on the screen has no price yet: asked for, so the order starts at today's price, not the close
    const q = quotes[best.symbol] ?? (await api<MarketQuote[]>('GET', `/quotes?symbols=${encodeURIComponent(best.symbol)}`).catch(() => [])).find((x) => x.symbol === best.symbol);
    const price = q ? (best.side === 'buy' ? q.ask : q.bid) : best.closeRate;
    const places = priceDecimals(best.symbol);
    if (assetOf(best.symbol) !== symbol) void openTicker(best.symbol);
    setTicket({
      key: crypto.randomUUID(), requestId: crypto.randomUUID(), symbol: best.symbol, side: best.side, start: Date.now() / 1000,
      trigger: price.toFixed(places), amount: ((best.units * price) / best.leverage).toFixed(2), leverage: String(best.leverage),
      stopLoss: '', takeProfit: '', alarm: '', auto: false, autoTp: true, autoSl: true,
    });
    setSelected('draft:trigger');
    showSide();
  };
  const deleteAlarm = (id: string) => changeAlarms((all) => all.filter((a) => a.id !== id), 'DELETE', `/alarms/${id}`);
  /** Undo and redo of a move: never brings a deleted alarm back, and opens its ticker, so the change can be seen */
  const restoreAlarm = async (id: string, of: string, price: number) => {
    if (!alarmsRef.current.some((a) => a.id === id)) {
      setMessage({ text: `That ${shownTicker(of)} alarm was deleted, so it can't be moved.` });
      return;
    }
    const saved = saveAlarm(id, of, price);
    if (assetOf(of) !== symbolRef.current) await openTicker(of);
    await saved;
  };
  const moveAlarm = (a: Alarm, from: number, price: number) => {
    saveAlarm(a.id, a.symbol, price);
    if (from === price) return;
    record({ what: `moving the ${shownTicker(a.symbol)} alarm`, undo: () => restoreAlarm(a.id, a.symbol, from), redo: () => restoreAlarm(a.id, a.symbol, price) });
  };

  // Keep the chosen instrument valid
  useEffect(() => {
    if (!state) return;
    // Left open before its variants counted as one asset, which can be new to this app
    if (symbol && asAssets(symbol) !== symbol) { void openTicker(symbol); return; }
    if (!state.instruments.some((i) => i.symbol === symbol)) setSymbol(state.instruments[0]?.symbol ?? null);
  }, [state, symbol]);

  useEffect(() => {
    setDrawings([]);
    setSelected(null);
    setTool('cursor');
    setChoice(null);
    if (!symbol) return;
    let current = true;
    api<Drawing[]>('GET', `/drawings?symbol=${encodeURIComponent(symbol)}`).then((d) => { if (current) setDrawings(d); }, fail);
    return () => { current = false; };
  }, [symbol, version, fail]);

  const changeState = (method: string, path: string, body?: unknown) =>
    api<AppState>(method, path, body).then((s) => { setState(s); return s; }, (e) => { fail(e); return null; });

  // Typing a text or dragging in a colour picker changes a drawing many times a second: send only the last version
  const unsaved = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  /** merge: part of a series of quick changes, such as typing a text or dragging in a colour picker */
  const save = (d: Drawing, opts: { before?: Drawing; merge?: boolean } = {}) => {
    const before = 'before' in opts ? opts.before : drawings.find((x) => x.id === d.id);
    record({
      what: before ? `the change to the ${shapeName(d)}` : `the new ${shapeName(d)}`, key: opts.merge ? `drawing:${d.id}` : undefined,
      undo: () => restoreDrawing(d.id, d.symbol, before), redo: () => restoreDrawing(d.id, d.symbol, d),
    });
    setDrawings((all) => (all.some((x) => x.id === d.id) ? all.map((x) => (x.id === d.id ? d : x)) : [...all, d]));
    clearTimeout(unsaved.current.get(d.id));
    unsaved.current.set(d.id, setTimeout(() => {
      unsaved.current.delete(d.id);
      api('PUT', '/drawings', d).catch(fail);
    }, 250));
  };
  /** Undo and redo: saved at once, and its ticker opened, so the change can be seen */
  const restoreDrawing = async (id: string, of: string, d: Drawing | undefined) => {
    clearTimeout(unsaved.current.get(id));
    unsaved.current.delete(id);
    const here = of === symbolRef.current;
    if (here) setDrawings((all) => (!d ? all.filter((x) => x.id !== id) : all.some((x) => x.id === id) ? all.map((x) => (x.id === id ? d : x)) : [...all, d]));
    if (!d) setSelected((s) => (s === id ? null : s));
    try {
      if (d) await api('PUT', '/drawings', d); else await api('DELETE', `/drawings/${id}`);
    } catch (e) { fail(e); }
    if (!here) await openTicker(of);
  };
  // Every ticker opens with General as the group for new drawings (the user's wish, 2026-12-21)
  useEffect(() => { setActiveGroup(DEFAULT_GROUP); }, [symbol]);
  // TradingView's group isn't listed without drawings, so it can't stay the chosen one
  useEffect(() => { setActiveGroup((old) => (old === TRADINGVIEW_GROUP && !drawings.some((d) => d.groupId === old) ? DEFAULT_GROUP : old)); }, [drawings]);
  /** The drawing that Ctrl+C or Ctrl+X took, for Ctrl+V */
  const copied = useRef<Drawing | null>(null);
  /** A copy of a drawing on the open ticker, in the group that new drawings go to, at the same place */
  const pasteDrawing = (d: Drawing, points = d.points) => {
    if (!symbol) return;
    const copy: Drawing = { ...d, id: crypto.randomUUID(), symbol, groupId: activeGroup, points };
    if (!groupShown(activeGroup)) showGroups([activeGroup], true);
    save(copy, { before: undefined });
    setSelected(copy.id);
  };
  /** The drawing as it was when dragging it began */
  const dragStart = useRef(new Map<string, Drawing>());
  const changeStyle = (d: Drawing, change: Partial<Style>, text = d.text) => {
    const style = { ...d.style, ...change };
    save({ ...d, style, text }, { merge: true });
    const next = { ...styles, [d.type]: style };
    setStyles(next);
    localStorage.setItem(STYLES_KEY, JSON.stringify(next));
  };
  const removeSelected = () => {
    if (selected?.startsWith('alarm:')) {
      const a = alarms.find((x) => x.id === selected.slice(6));
      setSelected(null);
      deleteAlarm(selected.slice(6));
      if (a) record({ what: 'deleting the alarm', undo: () => saveAlarm(a.id, a.symbol, a.price, a.line), redo: () => deleteAlarm(a.id) });
      return;
    }
    if (selected && symbol && lineGroup(selected)) {
      setSelected(null);
      hideLines([`${symbol}|${selected}`], 'removing the line');
      return;
    }
    const gone = drawings.find((d) => d.id === selected);
    if (!selected || !gone) return;
    record({ what: `deleting the ${shapeName(gone)}`, undo: () => restoreDrawing(gone.id, gone.symbol, gone), redo: () => restoreDrawing(gone.id, gone.symbol, undefined) });
    setDrawings((all) => all.filter((d) => d.id !== selected));
    setSelected(null);
    clearTimeout(unsaved.current.get(selected));
    unsaved.current.delete(selected);
    api('DELETE', `/drawings/${selected}`).catch(fail);
  };

  /** A ticket that is being sent must stay until the answer is there */
  const ticketBlocked = () => {
    if (ticketSending.current) setMessage({ text: 'Wait until the current order is finished.' });
    return ticketSending.current;
  };
  const openTicket = (side: Side, price: number, start = Date.now() / 1000) => {
    if (!symbol || ticketBlocked()) return;
    // The 24/5 one, until the ticket says another
    setTicket({
      key: crypto.randomUUID(), requestId: crypto.randomUUID(), symbol, side, start,
      trigger: price.toFixed(decimals), amount: '100', leverage: lastLeverage(), stopLoss: '', takeProfit: '', alarm: '', auto: false, autoTp: true, autoSl: true,
    });
    setSelected('draft:trigger');
    showSide();
  };
  const modifyTicket = (kind: Kind, row: Row): Ticket => {
    const before = {
      trigger: 'triggerRate' in row ? String(row.triggerRate) : '', amount: 'triggerRate' in row ? String(row.amount) : '',
      leverage: 'triggerRate' in row ? String(row.leverage ?? 1) : '',
      stopLoss: String(row.stopLoss ?? ''), takeProfit: String(row.takeProfit ?? ''), alarm: 'alarm' in row ? String(row.alarm ?? '') : '',
    };
    const auto = 'auto' in row && !!row.auto;
    return { key: crypto.randomUUID(), requestId: crypto.randomUUID(), symbol: row.symbol, side: row.side, start: createdAt(row), ...before, auto, target: { kind, id: rowId(row), before, auto } };
  };
  /** Orders and positions of this ticker that can be changed now */
  const changeable = (): [Kind, Row][] => [
    ...(account?.positions ?? []).filter((p) => !p.closing && !p.changing).map((p): [Kind, Row] => ['position', p]),
    ...(account?.orders ?? []).filter((o) => !o.busy).map((o): [Kind, Row] => ['order', o]),
    ...(account?.waiting ?? []).filter((w) => !w.sent).map((w): [Kind, Row] => ['waiting', w]),
  ].filter(([, row]) => assetOf(row.symbol) === symbol);
  const isTarget = (t: Ticket | null, kind: string, id: string) => t?.target?.kind === kind && t.target.id === id;
  const setLevel = (kind: Kind, row: Row, name: LevelName | 'trigger' | 'alarm', price: number) => {
    setTicket((t) => ({ ...(t && isTarget(t, kind, rowId(row)) ? t : modifyTicket(kind, row)), [name]: price.toFixed(decimals), ...byHand(name) }));
    setChoice(null);
    showSide();
  };
  /** The stop loss or take profit tool was used */
  const placeLevel = (name: LevelName, price: number) => {
    if (ticketBlocked()) return;
    if (ticket && assetOf(ticket.symbol) === symbol) {
      setTicket({ ...ticket, [name]: price.toFixed(decimals), ...byHand(name) });
      showSide();
      return;
    }
    const all = changeable();
    const rows = all.filter(([, row]) => {
      const quote = quotes[row.symbol];
      const from = 'triggerRate' in row ? row.triggerRate : quote ? (row.side === 'buy' ? quote.bid : quote.ask) : row.openRate;
      return (price > from) === ((row.side === 'buy') === (name === 'takeProfit'));
    });
    const what = LEVELS[name].toLowerCase();
    const [buySide, shortSide] = name === 'stopLoss' ? ['below', 'above'] : ['above', 'below'];
    if (!all.length) setMessage({ text: `You have no order or position on ${shownTicker(symbol)} that could get a ${what}.` });
    else if (!rows.length) setMessage({ text: `That price can't be a ${what} on ${shownTicker(symbol)}: for a buy it must be ${buySide} the price, for a short ${shortSide}.` });
    else if (rows.length === 1) setLevel(...rows[0], name, price);
    else setChoice({ name, price, rows });
  };
  const marginRow = margin && account?.positions.find((p) => p.positionId === margin.positionId);
  const openMargin = (positionId: string, withOthers: boolean) => {
    const p = account?.positions.find((x) => x.positionId === positionId);
    if (!p) return;
    if (p.closing || p.changing) { setMessage({ text: `That ${shownTicker(p.symbol)} position is ${p.closing ? 'being closed' : 'being changed'}; try again in a moment.` }); return; }
    setMargin({ positionId, withOthers });
  };
  const modify = (kind: Kind, row: Row) => {
    if (ticketBlocked()) return;
    showSide();
    setTicket(modifyTicket(kind, row));
    if (assetOf(row.symbol) !== symbol) openTicker(row.symbol);
  };

  /** Double-clicking an order's line moves it to the waiting list, or back to the broker */
  const switching = useRef(false);
  const switchOrder = async (kind: 'order' | 'waiting', id: string) => {
    const row = changeable().find(([k, r]) => k === kind && rowId(r) === id)?.[1];
    if (!row || switching.current || ticketBlocked()) return;
    if (readOnly) { setMessage({ text: 'Your key has no write permission for the real account. Switch to Demo to trade.' }); return; }
    switching.current = true;
    if (isTarget(ticket, kind, id)) setTicket(null);
    setMessage({ text: kind === 'order' ? `Moving the ${shownTicker(row.symbol)} order to the waiting list…` : `Placing the ${shownTicker(row.symbol)} order…`, stay: true });
    try {
      if (kind === 'order') await api('POST', `/orders/${encodeURIComponent(id)}/wait`);
      else await api('POST', `/waiting/${id}/place`);
      setMessage({ text: kind === 'order' ? `The ${shownTicker(row.symbol)} order was cancelled and is now in your waiting list.` : `The ${shownTicker(row.symbol)} order was sent. Once confirmed, it waits until the price touches the line.` });
    } catch (e) { fail(e); }
    switching.current = false;
    await refreshAccount();
  };

  const continued = tool === 'path' ? drawings.find((d) => d.id === continuing && d.type === 'path' && d.points.length < MAX_PATH_POINTS) : undefined;
  const onDraw = (points: Point[], bars?: number[][], source?: PatternSource) => {
    setTool('cursor');
    const showGroup = (id: string) => {
      if (!groupShown(id)) showGroups([id], true);
    };
    if (tool === 'buy' || tool === 'sellShort') { openTicket(tool, points[0].price, points[0].time); return; }
    if (tool === 'stopLoss' || tool === 'takeProfit') { placeLevel(tool, points[0].price); return; }
    if (tool === 'alarm' && symbol) {
      const id = crypto.randomUUID();
      saveAlarm(id, symbol, Number(points[0].price.toFixed(decimals)));
      setSelected(`alarm:${id}`);
      showGroup(ALARMS_GROUP);
      return;
    }
    if (!isDrawing(tool) || !symbol) return;
    if (continued) {
      // The same drawing with the new points; ended at once, it is as it was
      if (points.length > continued.points.length) save({ ...continued, points });
      setContinuing(null);
      setSelected(continued.id);
      return;
    }
    const id = crypto.randomUUID();
    save({ id, symbol, groupId: activeGroup, type: tool, points, bars, source, style: styleFor(tool), upTo: interval });
    setSelected(id);
    // Drawing into a hidden group would make the new drawing vanish at once
    showGroup(activeGroup);
    setShown((s) => (s.drawings ? s : { ...s, drawings: true }));
  };

  const onMove = (key: string, points: Point[], done: boolean, copy = false) => {
    // Dragging an order's line opens it for changing, with the new price filled in
    const [, kind, name, id] = /^(order|position|waiting):(trigger|stopLoss|takeProfit|alarm):(.*)$/.exec(key) ?? [];
    if (kind) {
      const row = changeable().find(([k, r]) => k === kind && rowId(r) === id)?.[1];
      if (!row || (done ? ticketSending.current : ticketBlocked())) return;
      setLevel(kind as Kind, row, name as LevelName | 'trigger' | 'alarm', points[0].price);
      // The ticket's line has taken its place: that is what the arrow keys move from now on
      if (done) setSelected((s) => (s === key ? `draft:${name}` : s));
      return;
    }
    if (key.startsWith('alarm:')) {
      const alarm = alarms.find((a) => a.id === key.slice(6));
      draggingAlarm.current = !done && !!alarm;
      if (!alarm) { alarmFrom.current.delete(key); return; }
      const price = Number(points[0].price.toFixed(decimals));
      // Until it is done, the list has the price on the way
      const from = alarmFrom.current.get(key) ?? alarm.price;
      if (done) {
        alarmFrom.current.delete(key);
        // A rung one dragged along its own line, or back to where it was, stays rung
        if (alarm.triggered && price === Number(from.toFixed(decimals))) setAlarms((all) => all.map((a) => (a.id === alarm.id ? { ...a, price: from } : a)));
        else moveAlarm(alarm, from, price);
      } else {
        alarmFrom.current.set(key, from);
        setAlarms((all) => all.map((a) => (a.id === alarm.id ? { ...a, price } : a)));
      }
      return;
    }
    if (key.startsWith('draft:')) {
      if (ticketSending.current) return;
      const name = key.slice(6) as 'trigger' | 'stopLoss' | 'takeProfit' | 'alarm';
      setTicket((t) => t && { ...t, [name]: points[0].price.toFixed(decimals), ...byHand(name) });
      return;
    }
    const d = drawings.find((x) => x.id === key);
    if (!d) return;
    if (!done) {
      if (!dragStart.current.has(key)) dragStart.current.set(key, d);
      setDrawings((all) => all.map((x) => (x.id === key ? { ...x, points } : x)));
      return;
    }
    const before = dragStart.current.get(key) ?? d;
    dragStart.current.delete(key);
    if (JSON.stringify(before.points) === JSON.stringify(points)) return;
    // Ctrl+drag leaves it where it was and puts a copy there, in its own group (the user's wish, 2026-12-19)
    if (copy) {
      setDrawings((all) => all.map((x) => (x.id === key ? before : x)));
      const twin: Drawing = { ...before, id: crypto.randomUUID(), points };
      save(twin, { before: undefined });
      setSelected(twin.id);
      return;
    }
    save({ ...d, points }, { before });
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Also while typing, such as in another note. Not with Ctrl: AltGr is Ctrl+Alt and types ń.
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key.toLowerCase() === 'n') {
        if (!symbol || document.querySelector('dialog[open]')) return;
        e.preventDefault();
        if (e.repeat) return;
        setPanels((p) => ({ ...p, side: true, tab: 'notes' }));
        setAddingNote(true);
        return;
      }
      const ctrl = e.ctrlKey || e.metaKey;
      const undoing = ctrl && !e.altKey && (e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'y');
      const field = (e.target as HTMLElement).closest('input, select, textarea');
      // A ticked box, as in Add to watchlist, has no text of its own to undo
      if (field && !(undoing && field.matches('input[type="checkbox"]'))) return;
      if (undoing) {
        e.preventDefault();
        if (e.key.toLowerCase() === 'y' || e.shiftKey) redo(); else undo();
        return;
      }
      if (e.altKey && !ctrl && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        go(e.key === 'ArrowLeft' ? -1 : 1);
        return;
      }
      if (e.key === 'Escape') { setTool('cursor'); setSelected(null); setChoice(null); setRestoring(null); }
      if (e.key === 'Delete' || e.key === 'Backspace') removeSelected();
      // Copy, cut and paste drawings, also into another group or ticker (the user's wish, 2026-12-19). Not with Alt: AltGr types ć.
      if (ctrl && !e.altKey && ['c', 'x', 'v'].includes(e.key.toLowerCase()) && !window.getSelection()?.toString()) {
        const key = e.key.toLowerCase();
        const chosen = drawings.find((d) => d.id === selected);
        if (key !== 'v' && chosen) {
          e.preventDefault();
          copied.current = chosen;
          if (key === 'x') removeSelected();
          else setMessage({ text: `${shapeName(chosen)[0].toUpperCase()}${shapeName(chosen).slice(1)} copied: Ctrl+V puts it into the group chosen under Drawing groups.` });
          return;
        }
        if (key === 'v' && copied.current && symbol) {
          e.preventDefault();
          pasteDrawing(copied.current);
          return;
        }
      }
      // Typing a ticker opens the window for it, as on TradingView
      if (!ctrl && !e.altKey && state && /^[\p{L}\p{N}]$/u.test(e.key) && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        setTypedTicker(e.key.toUpperCase());
        setChoosing('open');
      }
    };
    // The back and forward buttons of a mouse; the page itself must not go back
    const onMouse = (e: MouseEvent) => {
      if (e.button !== 3 && e.button !== 4) return;
      e.preventDefault();
      if (e.type === 'mouseup') go(e.button === 3 ? -1 : 1);
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('mouseup', onMouse);
    window.addEventListener('mousedown', onMouse);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mouseup', onMouse);
      window.removeEventListener('mousedown', onMouse);
    };
  });

  /** Every line of orders, positions and alarms, also of hidden groups, so the groups can count them */
  const rawItems = useMemo<LayerItem[]>(() => {
    const visible = new Set(state?.groups.filter((g) => !hiddenGroupsHere.has(g.id)).map((g) => g.id));
    const level = (key: string, time: number, price: number, look: string, label: string, draggable = false, tip?: string[]): LayerItem => ({
      tip,
      key, type: 'hray', level: true, points: [{ time, price }], draggable, axis: labels.lines, label: labels.orders || key.startsWith('draft:') ? label : undefined,
      style: { ...defaultStyle('hline'), ...elementStyle(chartStyles, look) },
    });
    const word = (side: Side) => (side === 'buy' ? 'Buy' : 'Short');
    const open = ticket && assetOf(ticket.symbol) === symbol ? ticket : null;
    const when = (seconds: number) => (seconds ? new Date(seconds * 1000).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }) : 'unknown');
    // As many decimals as the price shows (the user's wish, 2026-12-19: Take profit 498.0000), not all that orders are rounded to
    const fmt = (n: number) => tiny(n.toFixed(symbol ? shownDecimals(decimals, priceDecimals(symbol), [n]) : decimals));
    /** Details of an order or position, for the tooltips of its lines */
    const details = (kind: Kind, row: Row, price: number): string[] => {
      const side = row.side === 'buy' ? 'Long' : 'Short';
      if (kind === 'position') {
        const p = row as Position;
        return [
          `Position${inSession(p.symbol)}: ${side.toLowerCase()}${p.leverage && p.leverage !== 1 ? ` ×${p.leverage}` : ''} · ${dollars(p.amount)} · ${quantity(p.units)} units`,
          `Opened ${bold(when(createdAt(p)))} at ${bold(fmt(price))}`,
          ...(p.profit !== undefined ? [`P/L ${bold(signed(p.profit, '$'))}${p.fees ? ` · fees ${bold(dollars(p.fees))}` : ''}`] : []),
          `Stop loss ${p.stopLoss !== undefined ? bold(fmt(p.stopLoss)) : 'none'} · take profit ${p.takeProfit !== undefined ? bold(fmt(p.takeProfit)) : 'none'}`,
        ];
      }
      return [
        `${kind === 'order' ? 'Order' : 'Waiting list, not placed'}${inSession(row.symbol)}: ${side.toLowerCase()} ${dollars(row.amount)} at ${fmt(price)}`,
        `Created ${bold(when(createdAt(row)))}`,
        `Stop loss ${row.stopLoss !== undefined ? bold(fmt(row.stopLoss)) : 'none'} · take profit ${row.takeProfit !== undefined ? bold(fmt(row.takeProfit)) : 'none'}`,
        ...('alarm' in row && row.alarm ? [`Alarm at ${bold(fmt(row.alarm))}, set once it is filled`] : []),
        ...('auto' in row && row.auto ? ['Filled automatically once the price is reached and there is enough money'] : []),
        ...(readOnly ? [] : [kind === 'order' ? 'Double-click moves it to the waiting list' : 'Double-click places the order']),
      ];
    };
    /** What a position would make or lose at a price, without fees */
    const resultAt = (row: Row, at: number) => {
      if (!('positionId' in row)) return '';
      const per = row.side === 'buy' ? at - row.openRate : row.openRate - at;
      return ` · P/L there ${signed(per * row.units * (row.conversion ?? 1), '$')}`;
    };
    /** Realized P/L if a take profit or stop loss is reached: after the fees paid so far for a position; for an order from its amount and leverage, before any currency conversion */
    const expectedAt = (row: Row, at: number) => {
      if ('positionId' in row) return (row.side === 'buy' ? at - row.openRate : row.openRate - at) * row.units * (row.conversion ?? 1) - (row.fees ?? 0);
      const price = row.triggerRate;
      const lever = 'leverage' in row && row.leverage ? row.leverage : 1;
      return price ? (row.side === 'buy' ? at / price - 1 : 1 - at / price) * row.amount * lever : 0;
    };
    /** The price of an order or position, with its stop loss and take profit */
    const add = (kind: Kind, row: Row, price: number, label: string, free: boolean) => {
      const id = rowId(row);
      const info = details(kind, row, price);
      const group = kind === 'position' ? 'Positions' : kind === 'order' ? 'Orders' : 'Waiting list';
      // While it is being changed, the ticket's lines take the place of its own
      const changing = isTarget(open, kind, id);
      const look = `${row.side}.${kind}`;
      // Of a waiting order only while the mouse is on it, or after a click on it
      const whole = kind !== 'waiting' || hoveredWaiting === id || !!selected?.endsWith(`:${id}`);
      for (const name of changing || !whole ? [] : (['takeProfit', 'stopLoss'] as const)) {
        const at = row[name];
        if (at === undefined) continue;
        const result = expectedAt(row, at);
        // A stop loss shows it only if it doesn't lose half of the amount or more, e.g. not eToro's default far away
        const expected = name === 'takeProfit' || result >= 0 || -result < row.amount / 2 ? result : null;
        const margin = name === 'stopLoss' && 'positionId' in row ? row.addedMargin : undefined;
        // Deep purple, as without margin, up to $1 of it (the user's wish, 2026-12-19)
        const item = level(`${kind}:${name}:${id}`, createdAt(row), at, `${look}.${margin && margin > MARGIN_COLOR_FROM ? 'marginStop' : name}`, `${LEVELS[name]} ${fmt(at)}, ${describe(kind, row)}${margin ? ` (+${dollars(margin)} margin)` : ''}`, free && !readOnly,
          [`${LEVELS[name]} ${fmt(at)}${resultAt(row, at)}`,
            ...(margin ? [`Margin added: ${bold(dollars(margin))}, so this position has ${bold(dollars(row.amount))} at stake instead of ${bold(dollars(row.amount - margin))}`] : []),
            ...(expected !== null ? [`Expected realized P/L ${bold(signed(expected, '$'))}${kind === 'position' ? (row as Position).fees ? ' (after the fees so far)' : '' : ' (from amount and leverage; without fees)'}`] : []),
            ...info, HIDE_HINT]);
        // Of a waiting order they come and go with the mouse, which the scale mustn't follow
        if (kind === 'waiting') item.noScale = true;
        // The expected P/L stands in the middle of the line, like the units on close rays
        if (expected !== null && labels.tpProfit) out.push({ ...item, text: signed(expected, '$'), style: { ...item.style, textV: 'middle', textH: 'center', textSize: 12 } });
        else out.push(item);
      }
      const alarm = 'alarm' in row ? row.alarm : undefined;
      if (alarm && whole && !changing) out.push({ noScale: kind === 'waiting', ...level(`${kind}:alarm:${id}`, createdAt(row), alarm, 'orderAlarm', `Alarm ${fmt(alarm)}, once filled`, free && !readOnly, [`Alarm at ${fmt(alarm)}: it is set once this order is filled`, ...info, HIDE_HINT]) });
      if (!changing || kind === 'position') out.push(level(`${kind}:trigger:${id}`, createdAt(row), price, look, `${label} at ${fmt(price)}`, free && !readOnly && kind !== 'position', [...info, HIDE_HINT]));
    };
    const lineAlarms = new Map(alarms.flatMap((a) => (a.line?.drawing && !a.triggered ? [[a.line.drawing, a] as const] : [])));
    const out: LayerItem[] = drawings
      .filter((d) => shown.drawings && visible.has(d.groupId) && INTERVALS[d.upTo].seconds >= INTERVALS[interval].seconds)
      .map((d) => {
        const plain = { ...d, key: d.id, draggable: true, axis: labels.lines };
        // With an alarm on it: dashed, with the alarm in its hint
        const alarm = lineAlarms.get(d.id);
        const item: LayerItem = !alarm ? plain : {
          ...plain, style: { ...plain.style, line: 'dashed' },
          tip: [`Alarm on ${lineName(alarm.line!, d.type)}${inSession(alarm.symbol)}`, `Now at ${bold(fmt(alarm.price))}: it rings when the price ${alarm.above ? 'rises' : 'falls'} to the line`, `Set ${bold(when(alarm.created / 1000))}`, 'Click it, then the Alarm button takes the alarm off'],
        };
        if (d.type !== 'target') return item;
        const title = `${d.text || 'Target'} ${fmt(d.points[0].price)}`;
        return labels.orders ? { ...item, text: undefined, label: title } : item;
      });
    {
      for (const w of account?.waiting ?? []) {
        if (assetOf(w.symbol) === symbol) add('waiting', w, w.triggerRate, `${word(w.side)} $${w.amount}${inSession(w.symbol)} (waiting list${w.auto ? ', automatic' : ''})`, !w.sent);
      }
    }
    {
      for (const p of account?.positions ?? []) {
        if (assetOf(p.symbol) === symbol && !p.staking) add('position', p, p.openRate, `Open ${word(p.side).toLowerCase()} $${p.amount}${inSession(p.symbol)}`, !p.closing && !p.changing);
      }
    }
    if (symbol) {
      // Breakeven of this asset's positions, rising or falling with the overnight fees
      const done = realized?.filter((c) => assetOf(c.symbol) === symbol);
      const bep = breakeven((account?.positions ?? []).filter((p) => assetOf(p.symbol) === symbol), done ?? []);
      const now = Date.now() / 1000;
      const at = (l: BepLine) => fmt(l.price + (l.perDay * (now - l.start)) / 86400);
      /** rough = its slope can still be wrong: dotted, the one with closed positions thicker */
      const sloped = (key: 'bep:open' | 'bep:all', l: BepLine, rough: boolean, label: string | undefined, tip: string[]) => out.push({
        key, type: 'ray', draggable: false, axis: false, labelAtStart: true, label: labels.orders ? label : undefined, tip,
        points: [{ time: l.start, price: l.price }, { time: l.start + 7 * 86400, price: l.price + 7 * l.perDay }],
        style: { ...defaultStyle('ray'), ...elementStyle(chartStyles, key.replace(':', '.')), ...(rough ? { line: 'dotted', width: elementStyle(chartStyles, key.replace(':', '.')).width + (key === 'bep:all' ? 1 : 0) } : {}) },
      });
      if (bep.open) {
        // Without closed positions the second line would be the same. Both lines move alike, so one label tells both.
        const all = bep.all && done?.length ? bep.all : null;
        // What it moves in a day is small: one decimal more than the price shows
        const fine = shownDecimals(decimals, priceDecimals(symbol), [bep.open.price]) + 1;
        const slope = Math.abs(bep.open.perDay) < 10 ** -fine ? '' : ` · ${bep.open.perDay > 0 ? '+' : '−'}${tiny(Math.abs(bep.open.perDay).toFixed(fine))}/day`;
        // The slope may still contain a fee for opening
        const rough = bep.open.rough;
        const since = period === 'all' ? '' : ` (${periodName(period)})`;
        const tip = [
          `Breakeven ${at(bep.open)}: closing the open positions now would bring back what they cost, fees included`,
          ...(all && done?.length ? (() => {
            const profit = done.reduce((t, c) => t + c.profit, 0);
            const fees = done.reduce((t, c) => t + (c.fees ?? 0), 0);
            const guessed = done.some((c) => c.fees === null || c.feesEstimated);
            return [
              `With the closed positions${since}: ${bold(at(all))}`,
              `${bold(done.length)} closed: P/L ${bold(signed(profit, '$'))} − fees ${bold(dollars(fees))}${guessed ? ' (partly estimated or unknown)' : ''} = ${bold(signed(profit - fees, '$'))} net`,
            ];
          })() : []),
          Math.abs(bep.open.perDay) < 10 ** -fine ? 'No overnight fees: it stays level' : `Moves ${bold(`${bep.open.perDay > 0 ? '+' : '−'}${tiny(Math.abs(bep.open.perDay).toFixed(fine))}`)} a day with the overnight fees${bep.open.rough ? ' (rough: may include a fee for opening)' : ''}`,
          `Since ${bold(when(bep.open.start))}`,
          HIDE_HINT,
        ];
        sloped('bep:open', bep.open, rough, `Breakeven ${at(bep.open)}${all ? ` · with closed${since} ${at(all)}` : ''}${slope}${rough ? ' (rough)' : ''}`, tip);
        if (all) sloped('bep:all', all, rough, undefined, tip);
      }
      if (future) {
        const time = Date.parse(future.expires) / 1000;
        out.push({
          key: `future:${future.symbol}`, type: 'vline', points: [{ time, price: 0 }], draggable: false, text: `${shownTicker(future.symbol)} expires ${shortDay.format(time * 1000)}`,
          style: { ...defaultStyle('vline'), ...elementStyle(chartStyles, 'expiry'), textV: 'top', textH: 'left', textSize: 12 },
          tip: ['Future expiry', `${shownTicker(future.symbol)}, the nearest of eToro’s dated futures, last trades ${bold(when(time))}`],
        });
      }
      if (zacksDay?.symbol === symbol) {
        const label = `Zacks ${zacksDay.rank === null ? 'no rank' : `#${zacksDay.rank}`} since ${shortDay.format(Date.parse(`${zacksDay.day}T12:00:00Z`))}`;
        out.push({
          key: 'zacks:day', type: 'vline', points: [{ time: Date.parse(`${zacksDay.day}T00:00:00Z`) / 1000, price: 0 }], draggable: false, noScale: true, text: label,
          style: { ...defaultStyle('vline'), ...elementStyle(chartStyles, 'zacks'), textV: 'top', textH: 'right', textSize: 12 },
          tip: [label, 'Click the day in the Zacks tab again to take this off'],
        });
      }
      const first = done?.reduce<ClosedPosition | null>((a, c) => (!a || Date.parse(c.closed) < Date.parse(a.closed) ? c : a), null);
      if (first) {
        const time = Date.parse(first.closed) / 1000;
        out.push({
          key: 'first:close', type: 'vline', points: [{ time, price: 0 }], draggable: false, text: labels.orders ? 'First position for realized P/L' : undefined,
          style: { ...defaultStyle('vline'), ...elementStyle(chartStyles, 'firstClose'), textV: 'top', textH: 'left', textSize: 12 },
          tip: ['First position for realized P/L', `Closed ${bold(when(time))} at ${bold(fmt(first.closeRate))}: ${bold(signed(netProfit(first), '$'))}`,
            `${bold(done!.length)} closed ${shownTicker(symbol)} position${done!.length === 1 ? ' counts' : 's count'} (${periodName(period)})`, HIDE_HINT],
        });
      }
      // In Support and resistance, so that Delete can take them off and Restore bring them back; a new price is a new line
      if (symbol === SPX_SYMBOL) for (const l of spxLines(spx)) {
        out.push({
          key: `spx:${l.name}:${l.price}`, type: 'hray', level: true, points: [{ time: l.time, price: l.price }], draggable: false, axis: labels.lines, label: labels.orders ? `${l.name} ${l.price}` : undefined,
          style: { ...defaultStyle('hline'), ...elementStyle(chartStyles, l.key) },
          tip: [`${l.name} ${l.price}`, l.key === 'gamma' ? `Entered ${bold(when(l.time))}` : `From ${bold(spx.from)} until ${bold(spx.until)}`, 'Double-click to change it', HIDE_HINT],
        });
      }
    }
    {
      for (const o of account?.orders ?? []) {
        if (assetOf(o.symbol) === symbol) add('order', o, o.triggerRate, `${word(o.side)} order $${o.amount}${inSession(o.symbol)}`, !o.busy);
      }
    }
    {
      // Those on a line are that line, dashed
      for (const a of alarms) if (assetOf(a.symbol) === symbol && !a.triggered && !a.line) out.push(level(`alarm:${a.id}`, a.created / 1000, a.price, 'alarm', `Alarm${inSession(a.symbol)} ${fmt(a.price)}`, true,
        [`Alarm${inSession(a.symbol)} at ${fmt(a.price)}, when the price ${a.above ? 'rises' : 'falls'} to it`, `Set ${bold(when(a.created / 1000))}`, 'Click it, then Delete deletes the alarm']));
      // Those that rang stay (the user's wish, 2026-12-19) as rays with a bell, and dragging one sets it again (2026-12-21)
      for (const a of alarms) {
        // Not those on a line (the user's wish, 2026-12-19): the line is enough
        if (assetOf(a.symbol) !== symbol || !a.triggered || a.line) continue;
        const rang = (a.missed ?? a.triggered) / 1000;
        const ray = level(`alarm:${a.id}`, a.created / 1000, a.price, 'alarm', `Alarm${inSession(a.symbol)} ${fmt(a.price)} rang`, true,
          [`Alarm${inSession(a.symbol)} at ${fmt(a.price)}: it rang`, `Set ${bold(when(a.created / 1000))}`, `Reached ${a.missed ? 'about ' : ''}${bold(when(rang))}${a.missed ? ', while the app wasn\'t watching' : ''}`,
            'Drag it to set the alarm again at another price', 'Click it, then Delete deletes the alarm']);
        out.push({ ...ray, text: '🔔', style: { ...ray.style, line: 'dotted', textSize: 12, textH: 'center', textV: 'middle' } });
      }
    }
    if (open) {
      const look = `${open.side}.${open.target?.kind ?? 'order'}`;
      const draft = (name: LevelName | 'trigger' | 'alarm', style: string, label: string) => {
        const price = parseNumber(open[name]);
        const changed = !open.target || price !== parseNumber(open.target.before[name]);
        if (price && Number.isFinite(price)) out.push(level(`draft:${name}`, open.start, price, style, changed ? `${label}: not sent` : label, true));
      };
      for (const name of ['takeProfit', 'stopLoss'] as const) draft(name, `${look}.${name}`, LEVELS[name]);
      if (open.target?.kind !== 'position') {
        draft('alarm', 'orderAlarm', 'Alarm, once filled');
        draft('trigger', look, open.target ? `${word(open.side)} order` : `New ${word(open.side).toLowerCase()}`);
      }
    }
    // Drawn in the order of the groups' list, from its bottom (the user's wish, 2026-12-19): the drawings, then each line group;
    // lines of no group (the SPX levels, the ticket's) in front
    const order = (i: LayerItem) => { const g = lineGroup(i.key); return g ? -groupRank(g) : drawingIds.has(i.key) ? -groupRank(DEFAULT_GROUP) : 2; };
    const drawingIds = new Set(drawings.map((d) => d.id));
    return out.map((item, at) => ({ item, at, rank: order(item) })).sort((a, b) => a.rank - b.rank || a.at - b.at).map((x) => x.item);
  }, [state, drawings, account, realized, period, alarms, symbol, ticket, interval, labels, shown.drawings, decimals, chartStyles, spx, future, zacksDay, hoveredWaiting, selected, hiddenGroupsHere]);
  /** Also those taken off while a variant was a chart of its own */
  const hiddenEntries = useMemo(() => (hiddenLines[accountKey] ?? []).map((entry) => {
    const at = entry.indexOf('|');
    return { entry, ticker: asAssets(entry.slice(0, at)), key: entry.slice(at + 1) };
  }).filter((x) => x.ticker === symbol), [hiddenLines, accountKey, symbol]);
  const hiddenHereSet = useMemo(() => new Set(hiddenEntries.map((x) => x.key)), [hiddenEntries]);
  const allItems = useMemo(() => rawItems.filter((i) => !hiddenHereSet.has(i.key)), [rawItems, hiddenHereSet]);
  useEffect(() => { setRestoring(null); }, [symbol, accountKey]);
  /** The deleted lines of the group being restored; levels and divergences are the chart's own */
  const ghosts = useMemo<LayerItem[]>(() => {
    if (!restoring || restoring === LEVELS_GROUP) return [];
    if (restoring !== CLOSED_GROUP) return rawItems.filter((i) => hiddenHereSet.has(i.key) && lineGroup(i.key) === restoring).map(ghostOf);
    const removed = new Set(removedCloses[accountKey] ?? []);
    return (closed.list ?? []).filter((p) => assetOf(p.symbol) === symbol && removed.has(p.positionId)).map((p) => {
      const since = splits?.symbol === symbol ? splitsSince(splits.list, Date.parse(p.closed) / 1000) : 1;
      return ghostOf({
        key: RESTORE_CLOSE + p.positionId, type: 'hray', points: [{ time: Math.floor(Date.parse(p.closed) / 1000), price: p.closeRate / since }], draggable: false,
        style: { ...defaultStyle('hray'), ...elementStyle(chartStyles, `${p.side}.closeRay`) },
        tip: [`Closed ${p.side === 'buy' ? 'long' : 'short'}${inSession(p.symbol)} · ${dollars(p.amount)} · ${signed(netProfit(p), '$')}`],
      });
    });
  }, [restoring, rawItems, hiddenHereSet, removedCloses, accountKey, closed.list, symbol, splits, chartStyles]);
  /** Keys of a group's lines on the chart, taken off or not */
  const groupKeys = (id: string) => [...(id === LEVELS_GROUP ? levelKeys : []), ...rawItems.filter((i) => lineGroup(i.key) === id).map((i) => i.key)];
  /** Lines of a group taken off the chart, for the ticker on the chart */
  const hiddenCount = (id: string) => (id === CLOSED_GROUP
    ? (closed.list ?? []).filter((p) => assetOf(p.symbol) === symbol && (removedCloses[accountKey] ?? []).includes(p.positionId)).length
    : groupKeys(id).filter((k) => hiddenHereSet.has(k)).length);
  /** A click on a faintly shown line brings that one back */
  const restoreOne = (key: string) => {
    if (!restoring) return;
    const mode = accountKey;
    if (key.startsWith(RESTORE_CLOSE)) {
      const id = key.slice(RESTORE_CLOSE.length);
      const show = () => setRemoved(mode, (ids) => ids.filter((x) => x !== id));
      show();
      record({ what: 'restoring a close marker', undo: () => setRemoved(mode, (ids) => [...ids, id]), redo: show });
    } else {
      const back = hiddenEntries.filter((x) => x.key === key).map((x) => x.entry);
      const show = () => changeHidden(mode, (ids) => ids.filter((x) => !back.includes(x)));
      show();
      record({ what: 'restoring a line', undo: () => changeHidden(mode, (ids) => [...ids, ...back]), redo: show });
    }
    // Back in a hidden group it wouldn't be seen
    if (!groupShown(restoring)) showGroups([restoring], true);
  };
  const restorable = restoring ? hiddenCount(restoring) : 0;
  useEffect(() => { if (restoring && !restorable) setRestoring(null); }, [restoring, restorable]);
  /** Indicator lines with an alarm on this ticker and interval: dashed */
  const alarmedLines = useMemo(() => alarms.flatMap((a) => (a.line?.indicator && !a.triggered && assetOf(a.symbol) === symbol && a.line.interval === interval ? [lineKeyOf(a.line.indicator)] : [])), [alarms, symbol, interval]);
  const items = useMemo(() => {
    return [...allItems.filter((i) => { const g = lineGroup(i.key); return !g || !hiddenGroupsHere.has(g); }), ...ghosts];
  }, [allItems, hiddenGroupsHere, ghosts]);
  /** Markers and kept rays of closed positions on the chart */
  const [closeCount, setCloseCount] = useState(0);

  const makeKnown = async (wanted: string) => {
    if (!state?.instruments.some((i) => i.symbol === wanted)) setState(await api<AppState>('POST', '/instruments', { symbol: wanted }));
  };
  // A variant opens its asset, here and in the two below
  const chooseTicker = async (given: string): Promise<string | null> => {
    const wanted = asAssets(given);
    try {
      await makeKnown(wanted);
      setSymbol(wanted);
      setChoosing(null);
      return null;
    } catch (e) { return (e as Error).message; }
  };
  const addCompared = async (given: string): Promise<string | null> => {
    const wanted = asAssets(given);
    if (wanted === symbol) return `${wanted} is on the chart already.`;
    if (compare.length >= MAX_COMPARED && !compare.includes(wanted)) return `Up to ${MAX_COMPARED} symbols can be compared.`;
    try {
      await makeKnown(wanted);
      setCompare((old) => (old.includes(wanted) ? old : [...old, wanted]));
      setHiddenCompare((old) => old.filter((x) => x !== wanted));
      setChoosing(null);
      return null;
    } catch (e) { return (e as Error).message; }
  };
  const belowName = (row?: ListItem) => (!row ? '' : `, below ${row.section !== undefined ? row.section || '(no name)' : row.symbol ? shownTicker(row.symbol) : withoutExchange(row.tv ?? '') || 'the empty row'}`);
  const addToList = async (given: string): Promise<string | null> => {
    const wanted = asAssets(given);
    try {
      await makeKnown(wanted);
      if (!listItems) return null;
      const rows = choosing === 'add' ? addBelow.current : [];
      // It can have become known just now, and only calculations have the number 0
      const listing: Known = { isFormula: (s) => state?.instruments.find((i) => i.symbol === s)?.id === 0 || (s === wanted && !!parseFormula(s) && !state?.instruments.some((i) => i.symbol === s)), tvSymbols: state?.tvSymbols ?? {} };
      const clicked = openRow.current?.symbol === symbol ? listItems.indexOf(openRow.current!) : -1;
      const open = clicked >= 0 ? clicked : listItems.findIndex((i) => i.symbol === symbol);
      // Behind the open one, but not between it and its subitems
      const parent = !rows.length && open >= 0 && groupEnd(parentsOf(listItems, listing), open) > open + 1;
      const next = rows.length || parent ? addedBelow(listItems, wanted, parent ? [listItems[open]] : rows, listing) : withTicker(listItems, wanted, symbol, openRow.current);
      if (rows.length && next !== listItems) addBelow.current = [...rows, next.find((i) => i.symbol === wanted && !listItems.includes(i))!];
      await saveItems(next);
      return null;
    } catch (e) { return (e as Error).message; }
  };
  /** The service can have changed a list since this page was loaded, so its tickers may be new here */
  const openTicker = async (wanted: string) => {
    setInfo(null);
    const problem = await chooseTicker(wanted);
    if (problem) setMessage({ text: problem, error: true });
  };
  /** at: the day it was set, only to give an undone flag its own back (null = not known) */
  const setFlag = (key: string, color: Flag | null, undoable = true, at: number | null = Date.now()) => {
    const before = state?.flags[key] ?? null;
    const since = state?.flagDates.at[key] ?? null;
    if (undoable && before !== color) record({ what: color ? 'setting the flag' : 'removing the flag', undo: () => setFlag(key, before, false, since), redo: () => setFlag(key, color, false, at) });
    // Shown at once, then what the service made of it
    setState((s) => {
      if (!s) return s;
      const { [key]: _, ...flags } = s.flags;
      const { [key]: __, ...dates } = s.flagDates.at;
      return { ...s, flags: color ? { ...flags, [key]: color } : flags, flagDates: { ...s.flagDates, at: color && at !== null ? { ...dates, [key]: at } : dates } };
    });
    changeState('PUT', '/flags', { key, color, at });
  };
  const imported = async (text: string, target?: string, list?: string) => {
    setImporting(false);
    if (target) setSymbol(target);
    const next = await api<AppState>('GET', '/state').catch(() => state);
    setState(next);
    const found = list && next?.lists.findLast((l) => l.name === list);
    if (found) setListId(found.id);
    setVersion((v) => v + 1);
    setMessage({ text });
  };
  const showInfo = (tv: string) => {
    setInfo(tv);
    setPanels((p) => ({ ...p, side: true, tab: 'notes' }));
  };
  /** What the section has that a ticker would be added to: it can be in other sections too */
  const addingTo = (): Set<string> => {
    if (!listItems) return new Set();
    const rows = choosing === 'add' ? addBelow.current : [];
    let at = rows.length ? listItems.findLastIndex((i) => rows.includes(i)) : openRow.current?.symbol === symbol ? listItems.indexOf(openRow.current!) : -1;
    if (at < 0 && !rows.length) at = listItems.findIndex((i) => i.symbol === symbol);
    const { start, end } = areaOf(listItems, at < 0 ? listItems.length - 1 : at);
    return new Set(listItems.slice(start, end).flatMap((i) => i.symbol ?? []));
  };
  const addGroup = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const name = String(new FormData(form).get('name')).trim();
    if (!name) return;
    if (!symbol) return;
    const next = await changeState('POST', '/groups', { name, symbol });
    const added = next?.groups.find((g) => !state?.groups.some((old) => old.id === g.id));
    if (next) form.reset();
    if (added) setActiveGroup(added.id);
  };
  const openNote = (n: Note) => {
    const known = state?.instruments.find((i) => i.symbol === n.symbol || (n.tvSymbol && assetOf(i.symbol) === i.symbol && sameTicker(state.tvSymbols[i.symbol] ?? guessTvSymbol(i.symbol), n.tvSymbol)));
    return chooseTicker(known?.symbol ?? n.symbol ?? withoutExchange(n.tvSymbol!));
  };
  /** The ticker's drawings in the group go, and the group with them; General stays, TradingView's while another ticker has drawings in it */
  const deleteGroup = async (id: string, name: string) => {
    if (!symbol) return;
    const ticker = symbol;
    const own = drawings.filter((d) => d.groupId === id);
    const general = id === DEFAULT_GROUP;
    const of = state?.groups.find((g) => g.id === id)?.symbol;
    if (general && !own.length) return;
    const what = own.length ? `${own.length === 1 ? 'the drawing' : `the ${own.length} drawings`} of "${name}"` : `the group "${name}"`;
    if (!window.confirm(`Delete ${what} on ${shownTicker(ticker)}?${of ? '' : ' Other tickers keep theirs.'}`)) return;
    const remove = async () => {
      try {
        for (const d of own) await api('DELETE', `/drawings/${d.id}`);
      } catch (e) { fail(e); return; }
      setDrawings((all) => all.filter((d) => !own.some((o) => o.id === d.id)));
      if (general) return;
      setActiveGroup((old) => (old === id ? DEFAULT_GROUP : old));
      await changeState('DELETE', `/groups/${id}`);
    };
    const restore = async () => {
      if (!general && !await changeState('POST', '/groups', { name, id, symbol: of })) return;
      try {
        for (const d of own) await api('PUT', '/drawings', d);
        setDrawings(await api<Drawing[]>('GET', `/drawings?symbol=${encodeURIComponent(ticker)}`));
      } catch (e) { fail(e); }
    };
    await remove();
    record({ what: own.length ? 'deleting drawings' : 'deleting a group', undo: restore, redo: remove });
  };
  const saveTvSymbol = async (input: HTMLInputElement) => {
    if (!symbol || !state) return;
    const typed = input.value.trim().toUpperCase();
    const current = state.tvSymbols[symbol] ?? guessTvSymbol(symbol);
    const next = typed === guessTvSymbol(symbol) ? '' : typed;
    if (typed !== current) await changeState('PUT', '/tv-symbols', { symbol, tvSymbol: next });
    // Show what is really in use: the saved value, the guess after clearing, or the old value after an error
    input.value = (await api<AppState>('GET', '/state').catch(() => state)).tvSymbols[symbol] ?? guessTvSymbol(symbol);
  };
  const switchMode = async () => {
    if (!state || ticketBlocked()) return;
    const next = await changeState('POST', '/mode', { mode: state.mode === 'real' ? 'demo' : 'real' });
    if (!next) return;
    setAccount(null);
    setTicket(null);
    setMargin(null);
    setTool((t) => (['buy', 'sellShort', 'stopLoss', 'takeProfit'].includes(t) ? 'cursor' : t));
    if (next.mode !== 'real') setMessage({ text: 'Back to the demo account.' });
    const view = await refreshAccount();
    if (next.mode === 'real' && view?.mode === 'real') {
      setMessage({ text: view.canTrade ? 'Your real account: orders and changes now use real money. Click "Real" to go back to Demo.' : 'Your real account, read only: your key has no write permission for it. Click "Real" to go back to Demo.' });
    }
  };
  const applySma = () => {
    const periods = [...new Set(smaText.split(/[ ,;]+/).map(Number).filter((n) => Number.isInteger(n) && n >= 2 && n <= 500))].slice(0, MAX_SMAS);
    const next = periods.length ? periods : indicators.smaPeriods;
    setSmaText(next.join(', '));
    setIndicators({ ...indicators, smaPeriods: next });
  };

  const daily = INTERVALS[interval].seconds >= 86400;
  const chosenAlarm = alarms.find((a) => selected === `alarm:${a.id}` && assetOf(a.symbol) === symbol && !(a.triggered && a.line));
  const styleFor = (t: Tool): Style => (isDrawing(t) ? { ...defaultStyle(t), ...styles[t] } : defaultStyle('hline'));

  const trouble = Object.values(connection).find(Boolean);
  /** A problem that was closed with ✕ stays closed until it is over or says something else */
  const [hushed, setHushed] = useState<string | null>(null);
  useEffect(() => { if (!trouble) setHushed(null); }, [trouble]);
  const problem = trouble === hushed ? undefined : trouble;
  // The groups listed on the open ticker: the built-in ones, its own, and TradingView's where it has drawings
  const groupsHere = (state?.groups ?? []).filter((g) => LINE_GROUPS.includes(g.id) || g.id === DEFAULT_GROUP || (g.symbol ? g.symbol === symbol : drawings.some((d) => d.groupId === g.id)));
  // The drawings' groups can be dragged into another order in the list (the user's wish, 2026-12-19); the line groups keep theirs
  const listedIds = groupsHere.filter((g) => !LINE_GROUPS.includes(g.id)).map((g) => g.id);
  const groupOrder = useDragOrder(listedIds, (ids) => changeState('PUT', '/group-order', ids), 'y');
  const economic = !!symbol && state?.mode !== 'sim' && isEconomic(symbol);
  const economy = useEconomy(economic);
  // A chart below the prices takes the indicators' place there; the Lower switch hides it too
  const belowHere = shown.lower && symbol ? below : null;
  const belowData = useBelowData(symbol ?? '', belowHere);
  if (!state) return <div className="empty">{trouble ?? 'Starting…'}</div>;
  /** The mini charts show, in place of the chart */
  const miniShown = mini.on && !miniAway && !!listId;
  /** Tabs, and the one with the lower panel alone is shown */
  const trading = panels.view === 'trading';
  const lowerHidden = panels.view ? !trading : !panels.bottom;

  const tvSymbol = symbol ? (state.tvSymbols[symbol] ?? guessTvSymbol(symbol)) : '';
  const instrument = state.instruments.find((i) => i.symbol === symbol);
  const fullName = instrument && shownName(instrument.name);
  const isFormula = instrument?.id === 0;
  const outside = !!symbol && !isFormula && state.mode !== 'sim' && sourceOf(symbol) !== null;
  const missing = symbol ? notOnEtoro({ symbol }, instrument, quotes[symbol]) : null;
  const heldHere = symbol && !isEconomic(symbol) ? holdings(account?.positions ?? [], account?.orders ?? []).get(assetOf(symbol)) : undefined;
  const nameClass = [heldHere?.side, heldHere?.side && !heldHere.leveraged && 'no-leverage', !!heldHere?.orders && 'ordered'].filter(Boolean).join(' ');
  /** A ticker's hint, here and in the watchlist: name, holdings and where it is in the lists */
  const hintFor = (s: string, name?: string) => {
    const i = state.instruments.find((x) => x.symbol === s);
    const held = !isEconomic(s) ? holdings(account?.positions ?? [], account?.orders ?? []).get(assetOf(s)) : undefined;
    // Every level that may be reached, also those whose frames are hidden (the user's wish, 2026-12-19): the week's, whose lines also say the day's chance
    const expected = expectedLevels(levelsByAsset(account, true, alarms).get(assetOf(s)) ?? [], true);
    return [`${shownTicker(s)}: ${i ? shownName(i.name) : name ? shownName(name) : ''}`, holdingText(held), ...(expected.length ? [HINT_LINE, ...expected, HINT_LINE] : []), notOnEtoro({ symbol: s }, i, quotes[s]), listedText(state.lists, contents, s)].filter(Boolean).join('\n');
  };
  const tickerHint = symbol ? hintFor(symbol) : 'Choose a ticker';
  hintSource.current = { hintFor, known: (s) => state.instruments.find((i) => i.symbol === s), quotes, account, alarms };
  /** A formula's first ticker */
  const company = symbol && isFormula ? parseFormula(symbol)?.symbols[0] : symbol;
  /** Without this app's ending, as other websites write it */
  const stock = company && !isIndex(company) ? company.replace(/\.YF$/, '').replace('-', '.') : null;
  const links = stock ? researchLinks(stock, isFormula ? guessTvSymbol(stock) : tvSymbol) : [];
  const hasOlder = !!symbol && state.olderPrices.includes(symbol);
  const canAdjust = state.mode !== 'sim' && !!instrument && !!symbol && (instrument.id > 0 ? instrument.market === 'us' || instrument.market === 'stock' : instrument.id < 0 && /\.(WA|YF)$/.test(symbol) && !isIndex(symbol));
  const addOpens = async () => {
    setLoadingOpens(true);
    try {
      const { opens, bars, from } = await api<{ opens: number; bars: number; from: string | null }>('POST', '/older', { symbol });
      setMessage({ text: from ? `${shownTicker(symbol)}: ${bars.toLocaleString('en-US')} older bars added from Yahoo Finance, the days since ${from}${opens ? `, and the opening prices of ${opens} days` : ''}.` : `${shownTicker(symbol)}: Yahoo Finance has no prices that were missing.`, stay: true });
      setState((s) => s && { ...s, olderPrices: [...new Set([...s.olderPrices, symbol!])] });
      setBarsVersion((v) => v + 1);
    } catch (e) { fail(e); }
    setLoadingOpens(false);
  };
  const exportTax = async () => {
    setTaxing(true);
    try { await download(`/tax?year=${taxYear}`, `etoro-${state.mode}-tax-${taxYear}.xlsx`); } catch (e) { fail(e); }
    setTaxing(false);
  };
  const exportExcel = async () => {
    setExporting(true);
    try { await download('/export', `etoro-${state.mode}-results.xlsx`); } catch (e) { fail(e); }
    setExporting(false);
  };
  const chosen = drawings.find((d) => d.id === selected);
  const drawingGroups = groupsHere.filter((g) => !LINE_GROUPS.includes(g.id));
  const hiddenHere = (d: Drawing) => INTERVALS[d.upTo].seconds < INTERVALS[interval].seconds;
  /** The lines drawn for the ticker on the chart, also while the group is hidden */
  const lineCount = (id: string) => (id === CLOSED_GROUP ? closeCount : id === LEVELS_GROUP ? levelKeys.filter((k) => !hiddenHereSet.has(k)).length + allItems.filter((i) => lineGroup(i.key) === id).length : allItems.filter((i) => lineGroup(i.key) === id).length);

  /** Economic data and market breadth are a line with only the moving averages; the settings stay as they are for the others */
  const line = !!symbol && state.mode !== 'sim' && isLine(symbol);
  const higher = higherOf(interval);
  const pinPlace = `${symbol}|${interval}`;
  const pinnedHere = pins[pinPlace] ?? [];
  const infoOf = (key: IndicatorKey) => INDICATORS.find((i) => i.key === key)!;
  const unavailable = (key: IndicatorKey) => {
    const info = infoOf(key);
    if (line && !('line' in info)) return 'not for what is shown as a line';
    return (key === 'bbHigh' || key === 'smaHigh') && !higher ? 'only on 1h (those of days), on 1D (those of weeks) and on 1W (those of months)' : null;
  };
  const lowerHere = shown.lower && !line && !belowHere ? lowerShown(indicators, pinnedHere) : [];
  const isOn = (key: IndicatorKey): boolean => {
    if (unavailable(key)) return false;
    if (key === 'heikin') return heikin || pinnedHere.includes(key);
    return isLower(key) ? lowerHere.includes(key) : shown.overlays && (indicators[key] || pinnedHere.includes(key));
  };
  const visibleIndicators: IndicatorSettings = { ...indicators };
  for (const key of SWITCHES) visibleIndicators[key] = isOn(key);
  const setPinsHere = (list: IndicatorKey[]) => {
    const next = { ...pins, [pinPlace]: list };
    if (!list.length) delete next[pinPlace];
    setPins(next);
    localStorage.setItem(PINS_KEY, JSON.stringify(next));
  };
  /** Switching on something that is hidden with the rest shows the rest too */
  const showArea = (key: IndicatorKey) => {
    const { area } = infoOf(key);
    if (area !== 'bars') setShown({ ...shown, [area === 'lower' ? 'lower' : 'overlays']: true });
  };
  const allPinned = () => setMessage({ text: `${MAX_LOWER} indicators below the chart are pinned to ${shownTicker(symbol)} on ${INTERVALS[interval].label}: unpin one of them first.` });
  const toggle = (key: IndicatorKey) => {
    if (isOn(key)) {
      // Hiding a pinned one also unpins it here, as it would stay otherwise
      if (pinnedHere.includes(key)) setPinsHere(pinnedHere.filter((k) => k !== key));
      if (key === 'heikin') setHeikin(false);
      else setIndicators({ ...indicators, [key]: false });
      return;
    }
    if (key === 'heikin') { setHeikin(true); return; }
    // An indicator below the chart takes the place of a chart there
    if (isLower(key) && belowHere) {
      setBelow(null);
      if (lowerShown(indicators, pinnedHere).includes(key)) return;
    }
    const next = isLower(key) ? openLower(indicators, key, pinnedHere) : { ...indicators, [key]: true };
    if (!next) { allPinned(); return; }
    setIndicators(next);
    showArea(key);
  };
  const pin = (key: IndicatorKey) => {
    if (pinnedHere.includes(key)) { setPinsHere(pinnedHere.filter((k) => k !== key)); return; }
    if (isLower(key)) {
      if (pinnedHere.filter(isLower).length >= MAX_LOWER) { allPinned(); return; }
      if (!lowerShown(indicators, pinnedHere).includes(key)) setIndicators({ ...indicators, order: [...indicators.order.filter((k) => k !== key), key] });
    }
    setPinsHere([...pinnedHere, key]);
    showArea(key);
  };
  const switches: Switches = {
    on: isOn, unavailable, toggle, pin,
    pinned: (key) => pinnedHere.includes(key),
    starred: (key) => starred.includes(key),
    order: starred,
    reorder: setStarred,
    saysValues: (key) => !hiddenValues.includes(key),
    switchValues: (key) => setHiddenValues((old) => (old.includes(key) ? old.filter((k) => k !== key) : [...old, key])),
    star: (key) => setStarred((old) => (old.includes(key) ? old.filter((k) => k !== key) : [...old, key])),
    here: `${shownTicker(symbol)} on ${INTERVALS[interval].label}`,
  };
  const smaInput = (
    <input aria-label={`SMA periods, up to ${MAX_SMAS}`} title={`SMA periods, up to ${MAX_SMAS}`} value={smaText}
      onChange={(e) => setSmaText(e.target.value)} onBlur={applySma} onKeyDown={(e) => { if (e.key === 'Enter') applySma(); }} />
  );

  const showButtons = (
    <>
      {(Object.keys(SHOWN) as (keyof Shown)[]).map((k) => (
        <button key={k} aria-pressed={shown[k]} aria-label={SHOWN[k].name} title={`${SHOWN[k].name}: ${shown[k] ? 'hide' : 'show'} ${SHOWN[k].what}`} onClick={() => {
          setShown({ ...shown, [k]: !shown[k] });
          if (k === 'drawings' && drawings.some((d) => d.id === selected)) setSelected(null);
        }}><ShownIcon of={k} /><span className="show-word">{SHOWN[k].name}</span></button>
      ))}
    </>
  );
  const undoButtons = (
    <>
      <button disabled={!undoStack.current.length} aria-label="Undo" title={undoStack.current.length ? `Undo ${undoStack.current.at(-1)!.what} (Ctrl+Z)` : 'Undo: changes to drawings, alarms and watchlists'} onClick={undo}>↶</button>
      <button disabled={!redoStack.current.length} aria-label="Redo" title={redoStack.current.length ? `Redo ${redoStack.current.at(-1)!.what} (Ctrl+Y)` : 'Redo'} onClick={redo}>↷</button>
    </>
  );

  return (
    <TickerHints.Provider value={hintSource}>
      <Hints />
    <div className={`app ${trading || panels.side ? '' : 'no-side'} ${panels.view || !panels.bottom ? 'no-bottom' : ''} ${trading ? 'view-trading' : ''}`} style={{ '--side': `${panels.sideWidth}px`, '--bottom': `${panels.bottomHeight}px` } as CSSProperties}>
      <header className="topbar">
        <div className="set nav" role="group" aria-label="Tickers opened before">
          <button disabled={visited.current.at <= 0} aria-label="Back" title={visited.current.at > 0 ? `Back to ${visited.current.list[visited.current.at - 1]} (Alt+←)` : 'Back to the ticker before'} onClick={() => go(-1)}>‹</button>
          <button disabled={visited.current.at >= visited.current.list.length - 1} aria-label="Forward" title={visited.current.at < visited.current.list.length - 1 ? `Forward to ${visited.current.list[visited.current.at + 1]} (Alt+→)` : 'Forward'} onClick={() => go(1)}>›</button>
        </div>
        {panels.view && (
          <div className="set view-tabs" role="group" aria-label="View">
            <button aria-pressed={!trading} title="Chart: with the right panel" onClick={() => showView('chart')}>Chart</button>
            <button aria-pressed={trading} title="Trading: the lower panel alone, with orders, positions, alarms, history and transfers" onClick={() => showView('trading')}>Trading</button>
          </div>
        )}
        <button className="symbol" aria-haspopup="dialog" onClick={() => { setTickerTip(null); setTypedTicker(''); setChoosing('open'); }}
          onMouseEnter={(e) => setTickerTip(e.currentTarget.getBoundingClientRect())} onMouseLeave={() => setTickerTip(null)}
          onFocus={(e) => { if (e.currentTarget.matches(':focus-visible')) setTickerTip(e.currentTarget.getBoundingClientRect()); }} onBlur={() => setTickerTip(null)}>{symbol && <Logo symbol={symbol} size={20} />}<span className={`ticker-name ${nameClass}`}>{symbol ? shownTicker(symbol) : 'Choose a ticker'}</span>{missing && <span className="off-etoro" role="img" aria-label="Not available on eToro" title={missing} />} ▾</button>
        {tickerTip && symbol && (
          // Formatted, with the watchlist's icons (the user's wish, 2026-12-18): a title can only be text
          <TickerTip symbol={symbol} known={instrument} quote={quotes[symbol]} account={account} alarms={alarms} lines={tickerHint} at={{ left: tickerTip.left, top: tickerTip.bottom + 6 }} />
        )}
        {symbol && <ListsMenu symbol={symbol} lists={state.lists} contents={contents} current={listId} onOpen={lookAgain} onSet={setPlace} onShow={showPlace} />}
        <button disabled={!symbol} aria-label="Compare" aria-haspopup="dialog" title="Compare with another symbol: both as percent since the left edge of the chart" onClick={() => { setTypedTicker(''); setChoosing('compare'); }}>⊕<span className="compare-word"> Compare</span></button>
        {fullName && <span className="muted name" title={fullName}>{fullName}</span>}
        <div className="set intervals" role="group" aria-label="Interval">
          {(Object.keys(INTERVALS) as Interval[]).filter((i) => i === interval || !unstarred.includes(i)).map((i) => (
            <button key={i} aria-pressed={interval === i} title={INTERVALS[i].name} onClick={() => setIntervalName(i)}>{INTERVALS[i].label}</button>
          ))}
          <IntervalMenu interval={interval} unstarred={unstarred} folded={foldedIntervals} onChoose={setIntervalName}
            onStar={(i) => setUnstarred((old) => (old.includes(i) ? old.filter((x) => x !== i) : [...old, i]))}
            onFold={(s) => setFoldedIntervals((old) => (old.includes(s) ? old.filter((x) => x !== s) : [...old, s]))} />
        </div>
        <IndicatorBar switches={switches} />
        <Menu name={<svg width="12" height="8" viewBox="0 0 12 8" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M1 1.5l5 5 5-5" /></svg>} label="All indicators" title="All indicators" className="more-menu all-indicators">
          <IndicatorGroup switches={switches} settings={indicators} smaInput={smaInput} onSettings={(change) => setIndicators({ ...indicators, ...change })} />
        </Menu>
        <div className="set show" role="group" aria-label="Show on the chart">{showButtons}</div>
        <Menu name="More" className="more-menu">
          {symbol && (
            <div className="group" role="group" aria-label="Links">
              <b>{shownTicker(symbol)}</b>
              <div className="set">
                <a href={`${tvUrl(tvSymbol)}#etoro-trading`} target="_blank" rel="noopener noreferrer" title={`Open ${tvSymbol} on tradingview.com in a new tab`}>TradingView ↗</a>
                <input key={symbol} aria-label={`TradingView symbol for ${shownTicker(symbol)}`} title="TradingView symbol. Change it if the link opens the wrong instrument; clear it to reset."
                  defaultValue={tvSymbol} spellCheck={false} autoComplete="off"
                  onBlur={(e) => saveTvSymbol(e.currentTarget)} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
              </div>
              {!sourceOf(company!) && <a href={etoroUrl(company!)} target="_blank" rel="noopener noreferrer" title={`Open ${company} on etoro.com in a new tab`}>eToro ↗</a>}
              <a href={`https://news.google.com/search?q=${encodeURIComponent(stock ? `${shownTicker(company!)} stock` : shownName(instrument?.name ?? shownTicker(company!)))}`} target="_blank" rel="noopener noreferrer"
                title={`Search Google News for ${shownTicker(company!)} in a new tab`}>News ↗</a>
              {links.map((l) => (l.name === 'Zacks' ? <Zacks key={`zacks:${stock}`} company={stock!} url={l.url} onError={fail} /> : <a key={l.name} href={l.url} target="_blank" rel="noopener noreferrer" title={`Open ${stock} on ${l.name} in a new tab`}>{l.name} ↗</a>))}
            </div>
          )}
          {instrument && instrument.id > 0 && state.mode !== 'sim' && (
            <div className="group" role="group" aria-label="Older prices">
              <b>Older prices</b>
              <button disabled={loadingOpens} title={`eToro has at most 1000 bars of each interval. Asks Yahoo Finance for the older prices of ${shownTicker(symbol)}${instrument.market === 'us' ? ', and for the real opening prices since 2025' : ''}; the app keeps them.`} onClick={addOpens}>
                {loadingOpens ? 'Getting them…' : hasOlder ? `Get those of ${shownTicker(symbol)} from Yahoo again` : `Get those of ${shownTicker(symbol)} from Yahoo`}
              </button>
            </div>
          )}
          <div className="group" role="group" aria-label="Labels">
            <b>Labels</b>
            {(Object.keys(LABELS) as (keyof Labels)[]).map((k) => (
              <label key={k}><input type="checkbox" checked={labels[k]} onChange={(e) => setLabels({ ...labels, [k]: e.target.checked })} /> {LABELS[k]}</label>
            ))}
          </div>
          <div className="group" role="group" aria-label="Charts below">
            <b>Charts below</b>
            <div className="set">
              {BELOW_CHARTS.map((c) => (
                <button key={c.key} aria-pressed={below === c.key} title={`${c.hint}. Below the price chart, in place of the indicators there. Click again to hide it.`}
                  onClick={() => { setBelow(below === c.key ? null : c.key); if (below !== c.key && !shown.lower) setShown({ ...shown, lower: true }); }}>{c.name}</button>
              ))}
            </div>
          </div>
          <div className="group" role="group" aria-label="Chart">
            <b>Chart</b>
            <button aria-haspopup="dialog" onClick={() => setDialog('styles')}>Styles of bars, lines and indicators…</button>
            {symbol === SPX_SYMBOL && <button aria-haspopup="dialog" onClick={() => setDialog('spx')}>Gamma and JPM collar…</button>}
          </div>
          <div className="group" role="group" aria-label="Export">
            <b>Export</b>
            <button disabled={exporting} title={`Downloads the ${state.mode === 'real' ? 'real account' : state.mode === 'demo' ? 'demo account' : 'simulator'}'s closed positions and deposits and withdrawals, with summaries, as an Excel workbook`} onClick={exportExcel}>
              {exporting ? 'Exporting…' : 'Export to Excel'}
            </button>
            <div className="set">
              <button disabled={taxing} onClick={exportTax}
                title={`Tax information: downloads an Excel workbook for the Polish tax return of ${taxYear} (the ${state.mode === 'real' ? 'real' : state.mode === 'demo' ? 'demo' : 'simulator'} account). With an imported account statement of that year (Import statement) its account summary and dividends are filled in, otherwise you type them; the positions are converted to złoty at the NBP rates of the business day before they were opened and closed.`}>
                {taxing ? 'Preparing…' : 'Tax information'}
              </button>
              <select value={taxYear} onChange={(e) => setTaxYear(Number(e.target.value))} aria-label="Tax year" title="The tax year">
                {Array.from({ length: new Date().getFullYear() - 2019 }, (_, i) => new Date().getFullYear() - i).map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            </div>
            <StatementImport mode={state.mode} onYear={setTaxYear} onMessage={(text, error) => setMessage({ text, error, stay: !error })} />
          </div>
          <Backup onMessage={(text, error) => setMessage({ text, error })} />
          <div className="group">
            <b>Settings</b>
            <button title="Opens the folder with config.env (keys, order limit) and the app's data on this computer. Restart the app after changing config.env."
              onClick={() => { api('POST', '/settings-folder').catch(fail); }}>Open the folder with config.env</button>
          </div>
        </Menu>
        <div className="set nav end undo" role="group" aria-label="Undo">{undoButtons}</div>
        <Notifications mode={state.mode} alarms={alarms} reached={reached} version={readVersion} frames={frames} framed={urgency} held={heldAssets} onOpen={openTicker} onShow={showNear} onMargin={marginOf} onReopen={reopen}
          onSeen={seenAlarm} onChanged={() => setVersion((v) => v + 1)} />
        <div className="set" role="group" aria-label="Appearance">
          <button aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`} title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`} onClick={() => changeTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? '☀' : '☾'}</button>
          <button className="panel-toggle" aria-pressed={!!panels.view} aria-label="Two tabs" title={panels.view ? 'Show everything together again' : 'Two tabs: split the view into Chart and Trading'} onClick={() => showView(panels.view ? null : 'chart')}>
            <svg width="16" height="14" viewBox="0 0 16 14" fill="none" stroke="currentColor" aria-hidden="true"><path d="M0.5 12.5v-11h6v3h9v8z" /><path d="M6.5 4.5v-3h5v3" /></svg>
          </button>
          <button className="panel-toggle" disabled={!!panels.view} aria-pressed={panels.bottom} aria-label="Lower panel" title={panels.view ? 'Lower panel: it has the Trading tab while the view is split into tabs' : `${panels.bottom ? 'Hide' : 'Show'} the lower panel`} onClick={() => setPanels((p) => ({ ...p, bottom: !p.bottom }))}>
            <svg width="16" height="14" viewBox="0 0 16 14" fill="none" stroke="currentColor" aria-hidden="true"><rect x="0.5" y="0.5" width="15" height="13" rx="2" /><path d="M1 9h14v4H1z" fill="currentColor" stroke="none" /></svg>
          </button>
          <button className="panel-toggle" disabled={trading} aria-pressed={panels.side} aria-label="Right panel" title={`${panels.side ? 'Hide' : 'Show'} the right panel`} onClick={() => setPanels((p) => ({ ...p, side: !p.side }))}>
            <svg width="16" height="14" viewBox="0 0 16 14" fill="none" stroke="currentColor" aria-hidden="true"><rect x="0.5" y="0.5" width="15" height="13" rx="2" /><path d="M10 1h5v12h-5z" fill="currentColor" stroke="none" /></svg>
          </button>
        </div>
      </header>

      <main className="main">
        <div className="workspace">
        <Tools tool={tool} disabled={!symbol || miniShown} untradable={isFormula ? 'not for formulas' : outside ? 'not available on eToro' : undefined} readOnly={readOnly} onTool={(t) => { if (t === 'alarm' && lineAlarm()) return; setContinuing(t === 'path' ? selected : null); setTool(t); setChoice(null); setSelected(null); /* the style panel would be in the way */ }} />
        <div className="chart-column">
        {miniShown && (
          <MiniCharts title={state.lists.find((l) => l.id === listId)?.name ?? ''} rows={miniRows} chosen={mini.choices[listId!]}
            onChoose={(key, on) => changeMini((old) => ({ ...old, choices: { ...old.choices, [listId!]: { ...old.choices[listId!], [key]: on } } }))}
            onClose={() => changeMini((old) => ({ ...old, on: false }))} onOpen={(s) => { setMiniAway(true); openTicker(s); }}
            interval={interval} indicators={indicators} pins={pins} overlays={shown.overlays} heikin={heikin} styles={chartStyles} theme={theme}
            log={log} economicLog={economicLog} alarms={alarms} account={account} hiddenGroups={hiddenGroups} hiddenLines={hiddenLines[accountKey] ?? []}
            maxDecimals={priceDecimals} version={version} quotes={quotes} />
        )}
        {mini.on && miniAway && <button className="mini-back" title="Back to the mini charts of the watchlist" onClick={() => setMiniAway(false)}>▦ Mini charts</button>}
        <div className={`chart-area${economic ? ' with-economy' : ''}`}>
        {symbol ? (
          <ChartView symbol={symbol} coin={isCoin(symbol, instrument ?? undefined)} ext={isEconomic(symbol) ? null : quotes[symbol]?.ext ?? null} interval={interval} version={barsVersion} heikin={isOn('heikin')} styles={chartStyles} adjusted={adjusted} canAdjust={canAdjust} economy={economic ? economy.periods : undefined} extended={state.mode !== 'sim' && !!instrument && instrument.id > 0 && (instrument.market === 'us' || Object.hasOwn(CASH_INDICES, instrument.symbol.toUpperCase()))} onAdjusted={setAdjusted} compare={compare} onUncompare={(s) => { setCompare((old) => old.filter((x) => x !== s)); setHiddenCompare((old) => old.filter((x) => x !== s)); }}
            hiddenCompare={hiddenCompare} onHideCompared={(s, hide) => setHiddenCompare((old) => [...old.filter((x) => x !== s), ...(hide ? [s] : [])])} hiddenValues={hiddenValues} onHover={onHover} tool={tool} style={styleFor(tool)} items={items} selected={selected} indicators={visibleIndicators}
            below={belowHere === 'seasonality' ? null : belowHere} belowData={belowData} onCloseBelow={() => setBelow(null)}
            valuationView={valuationView} onValuationView={setValuationView}
            lower={lowerHere} onMoveLower={(key, by) => setIndicators(moveLower(indicators, lowerHere, key, by))} onCloseLower={toggle}
            hiddenGroups={state.groups.filter((g) => hiddenGroupsHere.has(g.id)).map((g) => g.name)} onShowGroups={() => showGroups([...hiddenGroupsHere], true)}
            showLevels={groupShown(LEVELS_GROUP)} onLevelKeys={setLevelKeys} hiddenLines={hiddenHereSet}
            spxDivergence={!isLine(symbol) && !['SPX500', 'SPX.YF'].includes(assetOf(symbol)) && drawdownAllowed(instrument ?? undefined, isCoin(symbol, instrument ?? undefined))}
            indicatorLabels={labels.indicators} priceLabel={labels.price} line={line} log={line ? economicLog : log} theme={theme} onLog={line ? setEconomicLog : setLog} onNotice={(text) => setMessage({ text })}
            onMeasured={() => setTool('cursor')} continued={continued} onDraw={onDraw} onMove={onMove} onSelect={setSelected} alarmedLines={alarmedLines} onDecimals={setDecimals} maxDecimals={priceDecimals} onError={chartError}
            closes={closeMarks} showCloses={groupShown(CLOSED_GROUP)} onCloseCount={setCloseCount} closeLabels={{ units: labels.closeUnits }} keptCloses={keptCloses[accountKey] ?? []} onKeepClose={keepClose} onRemoveClose={removeClose} restoringLevels={restoring === LEVELS_GROUP} onRestore={restoreOne} outliers={ownOutliers} onOutliers={changeOutliers}
            focus={zacksDay && zacksDay.symbol === symbol ? { time: Date.parse(`${zacksDay.day}T00:00:00Z`) / 1000, n: zacksDay.n } : null}
            onItemDoubleClick={(key) => {
              if (key.startsWith('position:stopLoss:')) openMargin(key.slice('position:stopLoss:'.length), false);
              if (key.startsWith('spx:')) setDialog('spx');
              const [, kind, id] = /^(order|waiting):trigger:(.*)$/.exec(key) ?? [];
              if (kind) void switchOrder(kind as 'order' | 'waiting', id);
            }} />
        ) : <div className="empty">Choose a ticker to see its chart.</div>}
        {economic && <EconomyBar layers={economy.layers} onToggle={economy.toggle} />}
        {chosen && (
          <DrawingToolbar key={chosen.id} drawing={chosen} hidden={hiddenHere(chosen)} theme={theme} decimals={shownDecimals(decimals, priceDecimals(chosen.symbol), chosen.points.map((p) => p.price))} daily={daily} groups={drawingGroups} templates={state.templates.filter((t) => t.type === chosen.type)}
            onChange={(d) => save(d, { merge: true })} onStyle={(change) => changeStyle(chosen, change)} onTemplate={(t: Template) => changeStyle(chosen, t.style, t.text ?? chosen.text)}
            onSaveTemplate={async (name) => {
              if (await changeState('PUT', '/templates', { id: crypto.randomUUID(), name, type: chosen.type, style: chosen.style, text: chosen.text })) setMessage({ text: `Template "${name}" saved.` });
            }}
            onDeleteTemplate={(id) => changeState('DELETE', `/templates/${id}`)}
            onTrade={isFormula || outside || readOnly ? undefined : (side) => openTicket(side, chosen.points[0].price)} onDelete={removeSelected} />
        )}
        {chosenAlarm && (
          <div className="floating" role="toolbar" aria-label="Selected alarm">
            <div className="set">
              <b>Alarm</b>
              <PriceField key={chosenAlarm.id} label="Alarm price" value={chosenAlarm.price} decimals={decimals} onChange={(price) => moveAlarm(chosenAlarm, chosenAlarm.price, price)} />
              <button onClick={removeSelected}>Delete</button>
            </div>
          </div>
        )}
        {choice && (
          <div className="floating" role="group" aria-label="Choose an order or position">
            <div className="set">
              <b>{LEVELS[choice.name]} {tiny(choice.price.toFixed(decimals))} for:</b>
              {choice.rows.map(([kind, row]) => (
                <button key={`${kind}:${rowId(row)}`} onClick={() => { if (!ticketBlocked()) setLevel(kind, row, choice.name, choice.price); }}>
                  {describe(kind, row)} at {'triggerRate' in row ? row.triggerRate : row.openRate}
                </button>
              ))}
              <button onClick={() => setChoice(null)}>Cancel</button>
            </div>
          </div>
        )}
        {!chosen && HINTS[tool] && <div className="floating hint">{HINTS[tool]}</div>}
        </div>
        {belowHere === 'seasonality' && (
          <SeasonalityChart days={belowData?.days ?? []} weeks={belowData?.weeks ?? []} theme={theme} styles={chartStyles} note={belowData?.note ?? 'Reading…'} onClose={() => setBelow(null)} />
        )}
        </div>
        </div>
      </main>

      {panels.side && !trading && <Splitter name="right panel" side="right" size={panels.sideWidth} onSize={(sideWidth) => setPanels((p) => ({ ...p, sideWidth }))} />}
      <aside className="side" hidden={!panels.side && !trading}>
        {ticket && (
          <OrderTicket key={ticket.key} ticket={ticket} mode={state.mode} maxOrderUsd={state.maxOrderUsd} decimals={decimals} cash={account?.cash} quote={quotes[ticket.symbol]}
            onChange={setTicket} onClose={() => setTicket(null)} onSending={(s) => { ticketSending.current = s; }}
            onDone={(next, text, error) => { setTicket(null); setSelected(null); setTab(next); setMessage({ text, error }); refreshAccount(); }} />
        )}

        {/* An order form takes the place of the views (the user's wish, 2026-12-21) */}
        <nav className="side-tabs" aria-label="Right panel views" hidden={!!ticket}>
          {SIDE_TABS.map(([id, name, hint]) => (id === 'zacks'
            ? <ZacksTab key={id} company={links.length ? stock : null} name={name} hint={hint} pressed={sideTab === id} onClick={() => showTab(id)} />
            : <button key={id} className="plain" aria-pressed={sideTab === id} aria-label={id === 'about' ? hint : undefined} title={hint} onClick={() => showTab(id)}>{name}</button>
          ))}
        </nav>

        <div className="side-view" hidden={!!ticket || sideTab !== 'watchlist'}>
        {listId && (
          <Watchlist folded={!!ticket || sideTab !== 'watchlist'} state={state} listId={listId} items={listItems} reveal={reveal} quotes={quotes} current={symbol}
            visible={panels.side && !trading && !ticket && sideTab === 'watchlist'} account={account} alarms={alarms} frames={frames} period={changePeriod} onPeriod={setChangePeriod} barColors={barColors}
            version={`${version}|${savedCount}`} info={info} onInfo={showInfo} onTransfer={transferTickers} onMessage={(text, error) => setMessage({ text, error })}
            onList={(id) => { setMiniAway(false); setListId(id); }} onOpen={(s, row) => { openRow.current = row; setMiniAway(true); openTicker(s); }}
            mini={mini.on} onMini={(on) => { setMiniAway(false); if (on) { setSelected(null); setTool('cursor'); setChoice(null); } changeMini((old) => ({ ...old, on })); }} onShown={setMiniRows} onItems={saveItems} onFlag={setFlag} onAdd={(below) => { addBelow.current = below ? [below] : []; setTypedTicker(''); setChoosing('add'); }} onImport={() => setImporting(true)}
            onCreate={async (name) => { const next = await changeState('POST', '/lists', { name }); if (next) setListId(next.lists.at(-1)!.id); }}
            onFavorite={(favorite) => changeState('PATCH', `/lists/${listId}`, { favorite })}
            onFavorites={(ids) => changeState('PUT', '/favorite-lists', ids)}
            onRename={(name) => {
              const [id, before] = [listId, state.lists.find((l) => l.id === listId)?.name];
              if (before && before !== name) record({ what: 'renaming the list', undo: () => changeState('PATCH', `/lists/${id}`, { name: before }), redo: () => changeState('PATCH', `/lists/${id}`, { name }) });
              return changeState('PATCH', `/lists/${id}`, { name });
            }}
            onDelete={() => changeState('DELETE', `/lists/${listId}`)} />
        )}

        </div>

        <div className="side-view" hidden={!!ticket || sideTab !== 'drawings'}>
        <section className="panel" aria-label="Drawing groups">
          <div className="panel-head">
            <h2>Drawing groups</h2>
            <span className="muted">New drawings go to</span>
          </div>
          <div onClickCapture={groupOrder.swallow}>
          {groupsHere.map((g) => {
            const isLines = LINE_GROUPS.includes(g.id);
            const own = drawings.filter((d) => d.groupId === g.id);
            const count = isLines ? lineCount(g.id) : own.length;
            const hidden = own.filter(hiddenHere).length;
            const builtIn = isLines || g.id === DEFAULT_GROUP;
            const dragging = !isLines ? { 'data-order': '', onPointerDown: groupOrder.start(g.id) } : {};
            return (
              <div key={g.id} className={`row ${isLines ? '' : groupOrder.classOf(g.id, listedIds.indexOf(g.id))}`} {...dragging}>
                <button aria-label={`${groupShown(g.id) ? 'Hide' : 'Show'} ${g.name}`} aria-pressed={groupShown(g.id)} style={{ width: 52 }} title={`${groupShown(g.id) ? 'Hide' : 'Show'} ${g.name}: on ${shownTicker(symbol)} only`}
                  onClick={() => { setSelected(null); showGroups([g.id], !groupShown(g.id)); }}>{groupShown(g.id) ? 'Hide' : 'Show'}</button>
                {/* A click on a drawings' group makes it the one new drawings go into (the user's wish, 2026-12-19) */}
                <span className={`grow ${groupShown(g.id) ? '' : 'muted'}`} onClick={isLines ? undefined : () => setActiveGroup(g.id)}
                  title={isLines ? undefined : `${g.name}\nClick to draw into it.\nDrag to move it in the list.\nCtrl+C or Ctrl+X takes a selected drawing, Ctrl+V puts it into the group chosen here, Ctrl+drag copies it.`}>{g.name} ({count}{hidden > 0 && `, ${hidden} only on lower intervals`})</span>
                {isLines && hiddenCount(g.id) > 0 && (
                  <button className="plain" aria-pressed={restoring === g.id}
                    title={restoring === g.id ? 'Done: hides the deleted ones again\nEsc does the same.' : `Restore: shows the ${hiddenCount(g.id)} deleted ${g.id === CLOSED_GROUP ? 'markers' : 'lines'} of ${shownTicker(symbol)} faintly\nClick one on the chart to restore it. Rays that start outside the visible chart aren’t shown: scroll to their start.`}
                    onClick={() => { setSelected(null); setRestoring(restoring === g.id ? null : g.id); }}>{restoring === g.id ? 'Done' : `Restore (${hiddenCount(g.id)})`}</button>
                )}
                {!isLines && (!builtIn || own.length > 0) && <button className="plain" aria-label={`Delete group ${g.name}`} title={`Delete: its drawings on ${shownTicker(symbol)}`} onClick={() => deleteGroup(g.id, g.name)}>✕</button>}
                {!isLines && <input type="radio" name="active-group" aria-label={`Draw into ${g.name}`} checked={activeGroup === g.id} onChange={() => setActiveGroup(g.id)} />}
              </div>
            );
          })}
          <form className="add" onSubmit={addGroup}>
            <input name="name" aria-label="New group name" placeholder="New group" maxLength={40} autoComplete="off" />
            <button>Add</button>
          </form>
          <div className="add"><button className="grow" aria-haspopup="dialog" onClick={() => setImporting(true)}>Import…</button></div>
          </div>
        </section>
        </div>

        <div className="side-view" hidden={!!ticket || sideTab !== 'notes'}>

        {symbol && <NotesPanel adding={addingNote} onAdded={noteAdded} key={`${symbol}|${info ?? ''}|${version}`} symbol={symbol} tv={info} known={makeKnown} onOpen={openNote} onBack={() => setInfo(null)} onSaved={somethingSaved} onSearch={() => setSearchingNotes(true)} onError={fail} />}
        </div>

        <div className="side-view" hidden={!!ticket || sideTab !== 'zacks'}>
          <ZacksPanel key={stock ?? ''} company={links.length ? stock : null} url={links.find((l) => l.name === 'Zacks')?.url}
              picked={zacksDay && zacksDay.symbol === symbol ? zacksDay.day : null}
              onPick={(day, rank) => { setMiniAway(true); setZacksDay((old) => (old?.symbol === symbol && old.day === day ? null : { symbol: symbol!, day, rank, n: (old?.n ?? 0) + 1 })); }} />
        </div>
        <div className="side-view" hidden={!!ticket || sideTab !== 'etoro'}>
          <EtoroListsPanel shown={!ticket && sideTab === 'etoro'} onOpen={openTicker} />
        </div>
        <div className="side-view" hidden={!!ticket || sideTab !== 'about'}>
          {company && <AboutPanel key={assetOf(company)} symbol={assetOf(company)} shown={!ticket && sideTab === 'about' && (panels.side || trading)} />}
        </div>
      </aside>

      {panels.bottom && !panels.view && <Splitter name="lower panel" side="bottom" size={panels.bottomHeight} onSize={(bottomHeight) => setPanels((p) => ({ ...p, bottomHeight }))} />}
      <AccountPanel symbol={symbol} frames={frames} week={interval === 'OneWeek'} priceDecimals={priceDecimals} mode={state.mode} readOnly={readOnly} onMode={state.mode === 'sim' ? undefined : switchMode} account={account} closed={closed} realized={realized} period={period} onPeriod={setPeriod} alarms={alarms} etoroAlerts={state.mode !== 'sim' ? etoroAlerts : null} hidden={lowerHidden} instruments={state.instruments} splits={splits?.symbol === symbol ? splits.list : NO_SPLITS} historyPeriod={historyPeriod} onHistoryPeriod={setHistoryPeriod} onAlarm={(action, a) => { if (action === 'delete') deleteAlarm(a.id); else saveAlarm(a.id, a.symbol, a.price, a.line); }} quotes={quotes} tab={tab} onTab={setTab} onModify={modify} onMargin={(p, withOthers) => openMargin(p.positionId, withOthers)} onOpen={openTicker} refresh={refreshAccount} focus={focus}
        onMessage={(text, error) => setMessage({ text, error })} />

      {marginRow && (
        <MarginDialog key={margin!.positionId} position={marginRow} withOthers={margin!.withOthers} readOnly={readOnly} cash={account?.cash} quotes={quotes}
          others={(account?.positions ?? []).filter((p) => assetOf(p.symbol) === assetOf(marginRow.symbol) && p.positionId !== marginRow.positionId && !p.closing && !p.changing)}
          onClose={() => setMargin(null)} onDone={(text, error) => { setMargin(null); setMessage({ text, error }); refreshAccount(); }} />
      )}
      {choosing && (
        <TickerDialog title={choosing === 'add' ? `Add to ${state.lists.find((l) => l.id === listId)?.name ?? 'the watchlist'}${belowName(addBelow.current[0])}` : choosing === 'compare' ? `Compare ${shownTicker(symbol)} with` : 'Choose a ticker'} current={symbol} initial={typedTicker}
          listed={addingTo()} recent={recent.flatMap((s) => state.instruments.find((i) => i.symbol === s) ?? [])}
          onChoose={choosing === 'add' ? async (s) => await addToList(s) ?? chooseTicker(s) : choosing === 'compare' ? addCompared : chooseTicker} onAdd={choosing === 'compare' ? undefined : addToList} onClose={() => setChoosing(null)} />
      )}

      {dialog === 'styles' && <StyleDialog styles={customStyles} theme={theme} smaPeriods={indicators.smaPeriods} onChange={changeChartStyles} onClose={() => setDialog(null)} />}
      {dialog === 'spx' && <SpxDialog levels={spx} onSave={(next) => { setSpx(next); localStorage.setItem(SPX_KEY, JSON.stringify(next)); }} onClose={() => setDialog(null)} />}
      {importing && <ImportDialog state={state} onAdd={chooseTicker} onDone={imported} onClose={() => setImporting(false)} />}
      {searchingNotes && (
        <NotesDialog onError={fail} onClose={() => { setSearchingNotes(false); setVersion((v) => v + 1); }}
          known={makeKnown} onOpen={async (n) => {
            const problem = await openNote(n);
            if (!problem) setSearchingNotes(false);
            return problem;
          }} />
      )}

      {(problem || message) && (
        <div className={`message ${problem || message?.error ? 'error' : ''}`} role="status">
          {problem ?? message?.text}
          <RequestLogLink text={problem || message?.text || ''} />
          <button className="plain" aria-label="Dismiss message" onClick={() => (problem ? setHushed(problem) : setMessage(null))}>✕</button>
        </div>
      )}
    </div>
    </TickerHints.Provider>
  );
}
