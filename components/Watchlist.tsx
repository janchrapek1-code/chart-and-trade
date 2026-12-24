'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { assetOf } from '@/shared/assets';
import { maxDecimals } from '@/shared/decimals';
import { bold } from '@/shared/hints';
import { isEconomic, isLine, notOnEtoro, ORIGINALS } from '@/shared/external';
import { parseFormula } from '@/shared/formula';
import { shownTicker } from '@/shared/names';
import { tvUrl, withoutExchange } from '@/shared/tradingview';
import { areaOf, badge, entryKey, flagKey, merged, moveItem, moveItems } from '@/shared/tvWatchlist';
import { FLAGS, type AccountView, type Alarm, type AppState, type ChangePeriod, type Flag, type ListItem, type MarketQuote, type SectionUses } from '@/shared/types';
import { CHANGE_PERIODS, foldUnused, groupEnd, holdings, holdingText, parentsOf, PERCENT_DECIMALS, shownPercent, periodChange, PERIOD_KEYS, sectionAt, tickerText, toggleSubitems } from '@/shared/watchlist';
import { api, usePoll } from './api';
import { AlarmMark, NoteMark } from './icons';

import Logo from './Logo';
import MoveDialog from './MoveDialog';
import { signed, wholePrice, tone, watchPrice } from './numbers';
import { useDragOrder } from './dragOrder';
import { frameView, levelsByAsset, nearFrame, type Frames } from './nearLevels';
import { COLUMNS, ColumnHead, columnValue, DrawdownCell, filterText, useTickerTip, GROUP_NAMES, groupOf, useHiddenGroups, MaCell, RiskCell, StreakCell, TargetCell, TrendCell, OscCell, useColumnData, useWatchColumns, ViewedCell } from './WatchColumns';
import { isSet, passes, sameFilters, useWatchFilters, type ColumnFilter } from './watchFilters';

const flagDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
/** Flags set longer ago than this are drawn at half opacity */
const OLD_FLAG = 30 * 86_400_000;
/** The flag button's hint, and whether the flag is an old one */
function flagAge(dates: AppState['flagDates'], key: string) {
  const at = dates.at[key];
  return {
    old: Date.now() - (at ?? dates.since) > OLD_FLAG,
    hint: at ? `Flagged on ${bold(flagDay.format(at))}` : `Flagged before ${bold(flagDay.format(dates.since))}: the day wasn’t kept then.`,
  };
}

const FLAG_COLORS: Record<Flag, string> = {
  red: '#f23645', pink: '#f06ba8', orange: '#ff9800', cyan: '#00bcd4', purple: '#9c5bd1', blue: '#2962ff',
  // Those of the W column's icons (the user's wish, 2026-12-21). 'green' is the dark one, as it was kept before there were two.
  yellow: 'var(--icon-yellow)', 'light-green': 'var(--icon-light-green)', green: 'var(--buy)',
};
const FLAG_NAMES: Partial<Record<Flag, string>> = { green: 'dark green', 'light-green': 'light green' };
const DAY = 86_400_000;
const shortDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const longDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const dateTime = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
/** This year's without the year */
const sectionDate = (time: number) => (new Date(time).getFullYear() === new Date().getFullYear() ? shortDate : longDate).format(time);
const plural = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
/** A column's name in the filter bar: its header's letters, or its label for those with an icon */
const SHORT_NAMES: Record<keyof typeof COLUMNS, string> = { risk: 'R', viewed: 'Last viewed', ma: 'MA', trend: 'W', osc: 'O', streak: 'Streaks', drawdown: 'Drawdown', target: 'Tgt' };
const shortName = (k: keyof typeof COLUMNS) => SHORT_NAMES[k];
const presetText = (f: Partial<Record<keyof typeof COLUMNS, ColumnFilter>>) =>
  (Object.entries(f) as [keyof typeof COLUMNS, ColumnFilter][]).filter(([, x]) => isSet(x)).map(([k, x]) => `${COLUMNS[k].label}: ${filterText(k, x)}`).join('\n') || 'no filters';
/** What has a place of its own in a row: a click there doesn't open the ticker */
const SPECIAL = '.flag, .row-buttons, .original, .viewed, .risk-pick';

/** A calculation without a price: only the tickers that are missing are grey */
function Parts({ tv, available }: { tv: string; available: Set<string> }) {
  const symbols = parseFormula(tv)!.symbols;
  return <>{tv.split(/([^-+*/()\s]+)/).map((t, i) => (symbols.includes(t.toUpperCase()) && !available.has(t.toUpperCase()) ? <span key={i} className="muted">{withoutExchange(t)}</span> : withoutExchange(t)))}</>;
}

interface Props {
  /** Another view of the right panel shows */
  folded: boolean;
  state: AppState;
  listId: string;
  items: ListItem[] | null;
  quotes: Record<string, MarketQuote>;
  current: string | null;
  /** Whether the panel that it is in shows */
  visible: boolean;
  account: AccountView | null;
  alarms: Alarm[];
  frames: Frames;
  period: ChangePeriod;
  /** Of bars that closed higher but fell, and lower but rose */
  barColors: { blue: string; orange: string };
  /** Changes when notes or the list were changed */
  version: string;
  /** A ticker without prices whose notes are shown */
  info: string | null;
  onInfo: (tv: string) => void;
  onPeriod: (period: ChangePeriod) => void;
  onList: (id: string) => void;
  /** row = which one was clicked, as a ticker can be in several sections */
  onOpen: (symbol: string, row: ListItem) => void;
  onItems: (items: ListItem[], undoable?: boolean) => void;
  onFlag: (key: string, color: Flag | null) => void;
  /** below = the row under which the ticker goes */
  onAdd: (below?: ListItem) => void;
  /** Moves or copies entries to the end of a section, also of another list */
  onTransfer: (picks: number[], target: { id: string; items: ListItem[] }, section: number, copy: boolean) => Promise<boolean>;
  onMessage: (text: string, error?: boolean) => void;
  onImport: () => void;
  onCreate: (name: string) => void;
  onFavorite: (on: boolean) => void;
  /** The favourites in a new order */
  onFavorites: (ids: string[]) => void;
  onRename: (name: string) => void;
  onDelete: () => void;
  /** A list and part to show (part.at of partsOf(), null = the whole list), at the open ticker if it is there; n = which click */
  reveal?: { list: string; part: number | null; n: number } | null;
  /** Mini charts instead of the chart */
  mini: boolean;
  onMini: (on: boolean) => void;
  /** The tickers that the list shows, folds and filters counted, each once, with its section's name */
  onShown: (rows: { symbol: string; section?: string }[]) => void;
}

export default function Watchlist(props: Props) {
  const { folded, state, listId, items, quotes, current, visible, account, alarms, period, frames, barColors, version, info } = props;
  const { mini, onMini, onShown, onInfo, onPeriod, onList, onOpen, onItems, onFlag, onAdd, onTransfer, onMessage, onImport, onCreate, onFavorite, onFavorites, onRename, onDelete } = props;
  const menu = useRef<HTMLDetailsElement>(null);
  const periodMenu = useRef<HTMLDetailsElement>(null);
  /** Row whose flag is being chosen */
  const [flagging, setFlagging] = useState<number | null>(null);
  /** The entries themselves, not their places, so that it stays right while the list changes */
  const [selected, setSelected] = useState<ReadonlySet<ListItem>>(new Set());
  /** A click selects instead of opening */
  const [selecting, setSelecting] = useState(false);
  const [moving, setMoving] = useState<'move' | 'copy' | null>(null);
  const lastPicked = useRef<ListItem | null>(null);
  const unselect = () => {
    setSelected(new Set());
    setSelecting(false);
  };
  useEffect(() => {
    setFlagging(null);
    setSelected(new Set());
    setSelecting(false);
    setMoving(null);
  }, [listId]);

  const known = useMemo(() => new Map(state.instruments.map((i) => [i.symbol, i])), [state.instruments]);
  const available = new Set(state.availableParts);
  const list = state.lists.find((l) => l.id === listId);
  const name = list?.name ?? '';
  const favorite = !!list && list.favorite !== null;
  const favorites = state.lists.filter((l) => l.favorite !== null).sort((a, b) => a.favorite! - b.favorite!);
  const favoriteOrder = useDragOrder(favorites.map((l) => l.id), onFavorites);
  const all = useMemo(() => items ?? [], [items]);
  const sections = all.some((i) => i.section !== undefined);
  const parents = useMemo(() => parentsOf(all, { isFormula: (s) => known.get(s)?.id === 0, tvSymbols: state.tvSymbols }), [all, known, state.tvSymbols]);
  const held = useMemo(() => holdings(account?.positions ?? [], account?.orders ?? []), [account]);
  /** By asset: the stop losses, take profits, orders and alarms that may be reached by the next trading day, on W% by the end of next week */
  const near = useMemo(() => levelsByAsset(account, period === 'W', alarms), [account, period, alarms]);
  const alarmed = useMemo(() => {
    const count = new Map<string, number>();
    for (const a of alarms) if (!a.triggered) count.set(assetOf(a.symbol), (count.get(assetOf(a.symbol)) ?? 0) + 1);
    return count;
  }, [alarms]);

  const [details, setDetails] = useState<{ id: string; uses: SectionUses | null; noted: Set<string> } | null>(null);
  usePoll(async (isCurrent) => {
    const [uses, noted] = await Promise.all([
      api<SectionUses>('GET', `/lists/${listId}/sections`).catch(() => null),
      api<string[]>('GET', `/lists/${listId}/noted`).catch(() => null),
    ]);
    if (!isCurrent()) return;
    setDetails((old) => {
      const same = old?.id === listId ? old : null;
      return { id: listId, uses: uses ?? same?.uses ?? null, noted: noted ? new Set(noted) : same?.noted ?? new Set() };
    });
  }, 60_000, `${listId}|${version}`);
  const uses = details?.id === listId ? details.uses : null;
  /** The columns the user added, between the name and Last, so that Ext stays last */
  const [chosen, toggleColumn] = useWatchColumns();
  const [hiddenGroups, toggleGroup] = useHiddenGroups();
  const noPrice = hiddenGroups.includes('price');
  /** The chosen columns of the groups that show */
  const columns = useMemo(() => chosen.filter((k) => !(groupOf(k) === 'analysis' && hiddenGroups.includes('analysis'))), [chosen, hiddenGroups]);
  const [columnData, reloadColumns] = useColumnData(listId, columns, version);
  // A ticker counts as viewed once it has been open for 2 seconds while the page could be seen
  useEffect(() => {
    if (!current) return;
    const timer = setTimeout(() => {
      if (document.visibilityState !== 'visible') return;
      api('POST', '/views', { symbol: current }).then(() => { if (columns.includes('viewed')) reloadColumns(); }).catch(() => {});
    }, 2000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current]);
  // The side panel grows by the added columns: names have no room to spare
  useEffect(() => {
    const extra = columns.reduce((sum, k) => sum + parseFloat(COLUMNS[k].width) + 4, 0);
    document.documentElement.style.setProperty('--watch-extra', `${extra}px`);
    return () => { document.documentElement.style.removeProperty('--watch-extra'); };
  }, [columns]);
  const now = Date.now();
  const noted = details?.id === listId ? details.noted : null;
  const markUsed = (section: string | undefined) => {
    // Nothing depends on it at once
    if (section !== undefined) api('POST', `/lists/${listId}/used`, { section }).catch(() => {});
  };

  // Show the ticker that is open whenever the list is opened or another ticker is. Afterwards the list stays where the user scrolls it.
  const box = useRef<HTMLDivElement>(null);
  /** The ticker name under the mouse: its hint as in the top bar, left of the list (the user's wish, 2026-12-18) */
  const tip = useTickerTip('left');
  // Last is as wide as the longest price shown, not in folded sections or subitems (the user's wish, 2026-12-18): a hidden copy in its header is measured
  const lastSizer = useRef<HTMLSpanElement>(null);
  const [lastWidth, setLastWidth] = useState<number | null>(null);
  let longestPrice = 'Last';
  for (let at = 0, inFolded = false; at < all.length; at++) {
    const item = all[at];
    if (item.section !== undefined) { inFolded = !!item.folded; continue; }
    const q = item.symbol ? quotes[item.symbol] : undefined;
    if (inFolded || (parents[at] !== null && item.folded) || !q || !item.symbol) continue;
    const text = watchPrice(q.last, maxDecimals(item.symbol, state.instruments));
    if (text.length > longestPrice.length) longestPrice = text;
  }
  useLayoutEffect(() => {
    const width = lastSizer.current?.scrollWidth;
    if (width) setLastWidth(Math.ceil(width));
  }, [longestPrice, folded]);
  const [reopened, setReopened] = useState(0);
  const shown = useRef<{ list: string; symbol: string | null; reopened: number; unfolding?: boolean } | null>(null);
  useEffect(() => {
    if (folded || !visible) { shown.current = null; return; }
    if (!items) return;
    const before = shown.current;
    const same = before?.list === listId && before.symbol === current && before.reopened === reopened;
    if (same && !before.unfolding) return;
    const el = box.current!;
    const active = [...el.querySelectorAll('.watch.active')].map((r) => r.getBoundingClientRect());
    shown.current = { list: listId, symbol: current, reopened };
    const at = current === null ? -1 : items.findIndex((i) => i.symbol === current);
    if (!active.length && at >= 0 && !same) {
      // In a folded section or a folded subitem: unfold them, then this runs again
      const section = sectionAt(items, at);
      const parent = parents[at];
      const hiddenSection = section >= 0 && !!items[section].folded;
      const hiddenSub = parent !== null && !!items[at].folded;
      if (hiddenSection || hiddenSub) {
        shown.current.unfolding = true;
        const next = hiddenSub ? toggleSubitems(items, parents, parent) : items;
        onItems(next.map((x, i) => (i === section ? { ...x, folded: false } : x)), false);
        return;
      }
    }
    if (before?.list !== listId || before.reopened !== reopened) el.scrollTop = 0;
    const view = el.getBoundingClientRect();
    const top = view.top + el.firstElementChild!.clientHeight;
    const now = [...el.querySelectorAll('.watch.active')].map((r) => r.getBoundingClientRect());
    if (now.length && !now.some((r) => r.top >= top && r.bottom <= view.bottom)) el.scrollTop += (now[0].top + now[0].bottom) / 2 - (top + view.bottom) / 2;
  }, [items, parents, current, listId, reopened, folded, visible, onItems]);

  // A list or section chosen in Add to watchlist: unfolded and scrolled to the ticker, or to the section if it isn't there
  const { reveal } = props;
  const revealed = useRef(0);
  useEffect(() => {
    if (!reveal || reveal.n === revealed.current || reveal.list !== listId || !items || folded || !visible || shown.current?.unfolding) return;
    const starts = items.flatMap((x, i) => (x.section === undefined ? [] : [i]));
    const header = reveal.part ? starts[reveal.part - 1] : -1;
    if (header === undefined) { revealed.current = reveal.n; return; }
    const [from, end] = reveal.part === null ? [0, items.length] : [header + 1, starts[reveal.part] ?? items.length];
    const asset = current === null ? null : assetOf(current);
    let at = -1;
    for (let i = from; i < end && asset !== null; i++) if (items[i].symbol && assetOf(items[i].symbol!) === asset) { at = i; break; }
    const section = at >= 0 ? sectionAt(items, at) : header;
    const parent = at >= 0 ? parents[at] : null;
    const hiddenSub = parent !== null && !!items[at].folded;
    if ((section >= 0 && items[section].folded) || hiddenSub) {
      // Unfolded first, then this runs again
      const next = hiddenSub ? toggleSubitems(items, parents, parent) : items;
      onItems(next.map((x, i) => (i === section ? { ...x, folded: false } : x)), false);
      return;
    }
    revealed.current = reveal.n;
    const el = box.current!;
    const row = el.querySelector(`.watch[data-at="${at >= 0 ? at : header}"]`);
    if (!row) { el.scrollTop = 0; return; }
    const view = el.getBoundingClientRect();
    const top = view.top + el.firstElementChild!.clientHeight;
    const r = row.getBoundingClientRect();
    el.scrollTop += at >= 0 ? (r.top + r.bottom) / 2 - (top + view.bottom) / 2 : r.top - top;
  }, [reveal, items, parents, listId, current, folded, visible, onItems]);

  /** The entries being dragged (from to before last, or the selected ones: several), and in front of which one they would go */
  const [drag, setDrag] = useState<{ from: number; last: number; to: number; several?: number[] } | null>(null);
  const stopDrag = useRef(() => {});
  useEffect(() => () => stopDrag.current(), [listId, folded]);
  // Not the browser's own drag and drop: Firefox doesn't start it on buttons
  const startDrag = (e: ReactPointerEvent) => {
    const target = e.target as HTMLElement;
    const row = target.closest<HTMLElement>('.watch[data-at]');
    if (e.button !== 0 || e.pointerType === 'touch' || !row || target.closest('.flag, .row-buttons')) return;
    const el = box.current!;
    const from = Number(row.dataset.at);
    const section = all[from].section !== undefined;
    const last = section ? from + 1 : groupEnd(parents, from);
    // A selected ticker takes all selected ones along (the user's wish, 2026-12-19), each with its subitems as selected
    const several = !section && selected.has(all[from]) && picks.length > 1 ? picks : undefined;
    const start = { x: e.clientX, y: e.clientY };
    let y = start.y;
    let to = -1;
    let scroller: ReturnType<typeof setInterval> | undefined;
    const find = () => {
      const gaps = [...el.querySelectorAll<HTMLElement>(section ? '.watch.section' : '.watch[data-at]')].map((r) => ({ at: Number(r.dataset.at), y: r.getBoundingClientRect().top }));
      gaps.push({ at: all.length, y: el.querySelector('.end')!.getBoundingClientRect().top });
      to = gaps.reduce((best, g) => (Math.abs(g.y - y) < Math.abs(best.y - y) ? g : best)).at;
      setDrag((d) => (d?.to === to ? d : { from, last, to, several }));
    };
    const move = (m: PointerEvent) => {
      y = m.clientY;
      if (to < 0) {
        if (Math.hypot(m.clientX - start.x, y - start.y) < 5) return;
        setFlagging(null);
        scroller = setInterval(() => {
          const view = el.getBoundingClientRect();
          const step = y < view.top + 40 ? -8 : y > view.bottom - 24 ? 8 : 0;
          if (step) { el.scrollTop += step; find(); }
        }, 25);
      }
      find();
    };
    const stop = () => {
      stopDrag.current = () => {};
      clearInterval(scroller);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', drop);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('keydown', key, true);
      setDrag(null);
    };
    const drop = () => {
      stop();
      if (to < 0) return;
      // Letting go must not count as a click on what is there
      const swallow = (c: Event) => { c.stopPropagation(); c.preventDefault(); };
      window.addEventListener('click', swallow, { capture: true, once: true });
      setTimeout(() => window.removeEventListener('click', swallow, true), 50);
      const next = several ? moveItems(all, several, to) : moveItem(all, from, to, last);
      if (next === all) return;
      const doubles = (next.length - merged(next).length) - (all.length - merged(all).length);
      if (doubles > 0 && !section) {
        onMessage(several ? 'That section has some of these tickers already, so they stay where they were.' : 'That section has this ticker already, so it stays where it was.');
        return;
      }
      onItems(section ? merged(next) : next);
    };
    const key = (k: KeyboardEvent) => {
      if (k.key === 'Escape' && to >= 0) { k.stopPropagation(); stop(); }
    };
    stopDrag.current = stop;
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', drop);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('keydown', key, true);
  };
  const dragClass = (at: number) => (drag ? `${(drag.several ? drag.several.includes(at) : at >= drag.from && at < drag.last) ? 'dragged' : ''} ${drag.to === at ? 'drop' : ''}` : '');

  const choosing = selecting || selected.size > 0;
  useEffect(() => {
    if (!choosing) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('dialog[open]')) return;
      e.stopPropagation();
      setSelected(new Set());
      setSelecting(false);
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [choosing]);
  /** A ticker takes its subitems along, range = all that show since the one picked before */
  const pick = (at: number, range: boolean) => {
    if (!entryKey(all[at])) return;
    const next = new Set([...selected].filter((i) => all.includes(i)));
    const anchor = range && lastPicked.current ? all.indexOf(lastPicked.current) : -1;
    if (anchor >= 0) {
      let hidden = false;
      all.forEach((item, i) => {
        if (item.section !== undefined) hidden = !!item.folded;
        // Not what the filters hide
        else if (!hidden && i >= Math.min(anchor, at) && i <= Math.max(anchor, at) && entryKey(item) && (!filtering || matches[i])) next.add(item);
      });
    } else {
      const group = all.slice(at, groupEnd(parents, at));
      if (next.has(all[at])) group.forEach((i) => next.delete(i));
      else group.forEach((i) => next.add(i));
      lastPicked.current = all[at];
    }
    setSelected(next);
  };

  const framesOf = (symbol: string) => frameView(near.get(symbol) ?? [], symbol, period === 'W', frames);
  /** The frame is around Ext while that has a value and shows, otherwise around the change: also where it is hidden */
  const inFrame = (target: HTMLElement) => {
    if (target.closest('.ext')) return true;
    const change = target.closest('.change');
    return !!change && !change.parentElement!.querySelector('.ext')?.getClientRects().length;
  };
  const click = (e: ReactMouseEvent, at: number) => {
    const target = e.target as HTMLElement;
    if (target.closest(SPECIAL)) return;
    const item = all[at];
    if (selecting || e.ctrlKey || e.metaKey || e.shiftKey) {
      e.preventDefault();
      pick(at, e.shiftKey);
      return;
    }
    if (!item.symbol && !item.tv?.includes(':')) return;
    setSelected(new Set());
    lastPicked.current = item;
    markUsed(all[sectionAt(all, at)]?.section);
    // The name is a link to TradingView
    if (!item.symbol && target.closest('a.ticker')) return;
    const again = item.symbol ? item.symbol === current && info === null : item.tv === info;
    const toggle = again && item.symbol ? framesOf(item.symbol).toggle : undefined;
    if (toggle && inFrame(target)) { toggle(); return; }
    if (again && groupEnd(parents, at) > at + 1) onItems(toggleSubitems(all, parents, at), false);
    else if (item.symbol) onOpen(item.symbol, item);
    else onInfo(item.tv!);
  };
  const rightClick = (e: ReactMouseEvent, at: number) => {
    // A link keeps the browser's menu
    if ((e.target as HTMLElement).closest('a') || !entryKey(all[at])) return;
    e.preventDefault();
    if (!selected.has(all[at])) pick(at, false);
  };

  const act = (task: () => void) => () => { menu.current!.open = false; task(); };
  const ask = (text: string, old: string, then: (name: string) => void) => act(() => {
    const answer = window.prompt(text, old)?.trim();
    if (answer) then(answer);
  });
  const foldAll = (fold: boolean) => act(() => onItems(all.map((i) => (i.section === undefined ? i : { ...i, folded: fold }))));
  const foldOld = act(async () => {
    try {
      // Anew, as a click a moment ago counts
      const result = foldUnused(all, await api<SectionUses>('GET', `/lists/${listId}/sections`), Date.now());
      if (result.folded) onItems(result.items);
      onMessage(result.folded ? `Folded ${plural(result.folded, 'section')} not used in the last 7 days.`
        : `Every open section was used in the last 7 days, or the app hasn't noted their use for that long.${result.next ? ` The first can be folded on ${sectionDate(result.next)}.` : ''}`);
    } catch (e) { onMessage((e as Error).message, true); }
  });
  const copyTickers = async (part: ListItem[], what: string) => {
    const { text, count } = tickerText(part);
    if (!count) { onMessage(`There are no tickers in ${what}.`); return; }
    try {
      await navigator.clipboard.writeText(text);
      onMessage(`Copied ${plural(count, 'ticker')} of ${what}, one on each line.`);
    } catch { onMessage("The browser didn't allow copying to the clipboard.", true); }
  };
  const remove = (at: number) => {
    setFlagging(null);
    const next = all.filter((_, i) => i !== at);
    // Without its name two sections become one, which has each ticker once
    onItems(all[at].section === undefined ? next : merged(next));
  };
  const rename = (at: number) => ask('New name of the section:', all[at].section ?? '', (section) => {
    if (section === all[at].section) return;
    if (all.some((x, i) => i !== at && x.section === section)) return onMessage(`This list has a section named ${section} already.`, true);
    onItems(all.map((x, i) => (i === at ? { ...x, section } : x)));
  });
  const rowButtons = (at: number, what: string, hint: string) => (
    <span className="row-buttons">
      {all[at].section !== undefined && (
        <button className="plain" aria-label={`Rename ${what}`} title="Rename the section" onClick={rename(at)}>✎</button>
      )}
      {all[at].section !== undefined && (
        <button className="plain" aria-label={`Copy the tickers of ${what}`} title="Copy this section's tickers to the clipboard"
          onClick={() => { const { start, end } = areaOf(all, at); copyTickers(all.slice(start, end), all[at].section || 'the section'); }}>⧉</button>
      )}
      <button className="plain" aria-label={`Add a ticker below ${what}`} title="Add a ticker below" aria-haspopup="dialog" onClick={() => { setFlagging(null); onAdd(all[at]); }}>+</button>
      <button className="plain" aria-label={`Remove ${what}`} title={hint} onClick={() => remove(at)}>✕</button>
    </span>
  );

  const changeCell = (symbol: string, q: MarketQuote | undefined, { shown, hint }: ReturnType<typeof frameView>) => {
    const { change, bar } = periodChange(q, period);
    // A line has no colours
    const color = bar && !isLine(symbol) ? bar : null;
    const why = color === 'blue' ? ' Blue as the bar: it closed higher, but fell since its open.' : color === 'orange' ? ' Orange as the bar: it closed lower, but rose since its open.' : '';
    return (
      <span className={`num change ${color ? '' : tone(change == null ? change : shownPercent(change))} ${period === 'D' ? '' : 'longer-period'} ${nearFrame(shown, period === 'W', q?.ext == null ? '' : 'ext-')}`} style={color ? { color: barColors[color] } : undefined}
        title={[hint, `Change ${CHANGE_PERIODS[period].name}.${why}`].filter(Boolean).join('\n')}>
        {signed(change, '%', PERCENT_DECIMALS)}
      </span>
    );
  };
  /** Lines after R and the eye, before the other added columns, and after the last (the user's wish, 2026-12-18) */
  const firstAfterEye = columns.findIndex((k) => k !== 'risk' && k !== 'viewed');
  const edges = (n: number) => `${n === firstAfterEye ? 'first-col' : ''} ${n === columns.length - 1 && !noPrice ? 'last-col' : ''}`;
  const lastCell = (symbol: string, q: MarketQuote | undefined) => {
    return (
      <span className="num last" title={[q && q.last !== 0 && Math.abs(q.last) < 0.001 ? bold(wholePrice(q.last, maxDecimals(symbol, state.instruments))) : '', q?.delayed ? 'Delayed price' : ''].filter(Boolean).join('\n') || undefined}>
        {q ? watchPrice(q.last, maxDecimals(symbol, state.instruments)) : '–'}
      </span>
    );
  };

  const columnCell = (k: (typeof columns)[number], symbol: string, item: ListItem, at: number, q: MarketQuote | undefined) => {
    const last = q?.last ?? null;
    const known1 = known.get(symbol);
    switch (k) {
      case 'viewed': {
        const s = sectionAt(all, at);
        return <ViewedCell symbol={symbol} row={item} section={s >= 0 ? all[s].section ?? '' : ''} data={columnData} account={account} alarms={alarms} now={now} onToggled={reloadColumns} onMessage={onMessage} />;
      }
      case 'ma': return <MaCell symbol={symbol} known={known1} data={columnData} last={last} />;
      case 'trend': return <TrendCell symbol={symbol} known={known1} data={columnData} />;
      case 'osc': return <OscCell symbol={symbol} known={known1} data={columnData} last={last} />;
      case 'streak': return <StreakCell symbol={symbol} data={columnData} />;
      case 'drawdown': return <DrawdownCell symbol={symbol} known={known1} data={columnData} last={last} />;
      case 'target': return <TargetCell symbol={symbol} known={known1} data={columnData} last={last} />;
      case 'risk': return <RiskCell symbol={symbol} known={known1} data={columnData} last={last} onChanged={reloadColumns} onMessage={onMessage} />;
    }
  };

  // Filters of the shown columns (the user's wish, 2026-12-19): a ticker shows if all pass, its subitems go with it, sections without
  // any are left out. Not before the columns' first answer, which would hide every row for a moment.
  const filters = useWatchFilters();
  const applied = columns.flatMap((k) => (isSet(filters.active[k]) ? [[k, filters.active[k]!] as const] : []));
  const unapplied = (Object.keys(filters.active) as (keyof typeof COLUMNS)[]).filter((k) => !columns.includes(k));
  const filtering = applied.length > 0 && columnData !== null;
  const matches: boolean[] = [];
  /** Matching tickers by section header (-1 = before the first) */
  const matchCount = new Map<number, number>();
  if (filtering) {
    let section = -1;
    all.forEach((item, at) => {
      if (item.section !== undefined) { section = at; return; }
      const parent = parents[at];
      const ok = parent !== null ? matches[parent] : !!item.symbol && !isEconomic(item.symbol)
        && applied.every(([k, f]) => passes(f as ColumnFilter, columnValue(k, item.symbol!, known.get(item.symbol!), columnData, quotes[item.symbol!]?.last ?? null, now)));
      matches[at] = ok;
      if (ok && parent === null) matchCount.set(section, (matchCount.get(section) ?? 0) + 1);
    });
  }
  const shownCount = [...matchCount.values()].reduce((a, b) => a + b, 0);
  /** The selected entries that show: Move, Copy and dragging leave out what the filters hide */
  const picks = all.flatMap((item, at) => (selected.has(item) && (!filtering || matches[at]) ? [at] : []));

  let hidden = false;
  const shownRows: { symbol: string; section?: string }[] = [];
  const listed = new Set<string>();
  let inSection: string | undefined;
  const rows = all.map((item, at) => {
    if (item.section !== undefined) {
      inSection = item.section;
      hidden = !!item.folded;
      if (filtering && !matchCount.has(at)) return null;
      const count = matchCount.get(at) ?? 0;
      const use = uses?.sections[item.section];
      const hint = use?.modified ? `Modified ${dateTime.format(use.modified)}` : uses ? `Not modified since the app began to note it on ${sectionDate(uses.since)}` : '';
      return (
        <div key={`${at}:section`} data-at={at} className={`watch section ${dragClass(at)}`}>
          <button className="plain grow" aria-expanded={!hidden} title={[item.section, hint].filter(Boolean).join('\n')}
            onClick={() => {
              setFlagging(null);
              if (item.folded) markUsed(item.section);
              onItems(all.map((x, i) => (i === at ? { ...x, folded: !x.folded } : x)));
            }}>
            <span className="name"><span aria-hidden="true">{hidden ? '▸' : '▾'}</span> {item.section || '(no name)'}</span>
            {filtering ? <span className="date muted" title={`${plural(count, 'ticker')} of this section ${count === 1 ? 'matches' : 'match'} the filters`}>{count}</span>
              : use?.modified && <span className="date muted">{sectionDate(use.modified)}</span>}
          </button>
          {rowButtons(at, `section ${item.section}`, 'Remove the section and keep its tickers')}
        </div>
      );
    }
    if (hidden || (parents[at] !== null && item.folded) || (filtering && !matches[at])) return null;
    if (item.symbol && !listed.has(item.symbol)) {
      listed.add(item.symbol);
      shownRows.push({ symbol: item.symbol, section: inSection });
    }
    const key = flagKey(item);
    const flag = state.flags[key];
    const flagged = flag ? flagAge(state.flagDates, key) : null;
    const label = item.symbol ? shownTicker(item.symbol) : withoutExchange(item.tv ?? '');
    const q = item.symbol ? quotes[item.symbol] : undefined;
    /** Without what is meant for prices: change, Ext, positions and alarms */
    const economic = !!item.symbol && isEconomic(item.symbol);
    const framing = framesOf(item.symbol ?? '');
    const onTv = item.tv?.includes(':');
    /** The real figures that it stands for */
    const original = item.symbol && Object.hasOwn(ORIGINALS, item.symbol) ? ORIGINALS[item.symbol] : null;
    const missing = notOnEtoro(item, item.symbol ? known.get(item.symbol) : undefined, q);
    const dot = missing && <span className="off-etoro" role="img" aria-label="Not available on eToro" title={missing} />;

    const own = item.symbol && !economic ? held.get(item.symbol) : undefined;
    const holding = holdingText(own);
    const bells = item.symbol && !economic ? alarmed.get(item.symbol) ?? 0 : 0;
    const hasNotes = !!noted?.has(key);
    const marks = (hasNotes || bells > 0) && (
      <span className="marks">
        {hasNotes && <span role="img" aria-label="Has notes" title="Has notes"><NoteMark /></span>}
        {bells > 0 && <span role="img" aria-label={plural(bells, 'alarm')} title={plural(bells, 'alarm')}><AlarmMark /></span>}
      </span>
    );
    const child = parents[at] !== null;
    const subs = all.slice(at + 1, groupEnd(parents, at));
    const subsHidden = subs.some((i) => i.folded);
    const foldHint = subs.length ? `${plural(subs.length, 'subitem')}${subsHidden ? ', folded' : ''}: click again while it is open to ${subsHidden ? 'unfold' : 'fold'}` : '';
    const lastSub = child && !all.some((x, n) => n > at && parents[n] === parents[at] && !x.folded);
    const classes = [
      'watch', item.symbol || onTv ? 'openable' : '', item.symbol && item.symbol === current ? 'active' : '', onTv && info === item.tv ? 'picked' : '',
      selected.has(item) ? 'selected' : '', !economic && near.has(item.symbol ?? '') ? 'has-levels' : '', child ? (lastSub ? 'sub end-sub' : 'sub') : '', dragClass(at),
    ].filter(Boolean).join(' ');
    return (
      <div key={`${at}:${key}`}>
        <div data-at={at} className={classes} onClick={(e) => click(e, at)} onContextMenu={(e) => rightClick(e, at)}>
          {label ? (
            <button className={`plain flag ${flag ? (flagged?.old ? 'old' : '') : 'none'}`} aria-label={`Flag of ${label}: ${flag ? FLAG_NAMES[flag] ?? flag : 'none'}`} title={flagged?.hint ?? 'Flag'} aria-expanded={flagging === at}
              style={flag ? { color: FLAG_COLORS[flag] } : undefined} onClick={() => setFlagging(flagging === at ? null : at)} />
          ) : <span />}
          {item.symbol ? (
            // The row's click opens it, also for the keyboard
            <button className="plain ticker" aria-current={item.symbol === current} onClick={tip.hide} {...tip.props(item.symbol, foldHint)} aria-expanded={subs.length ? !subsHidden : undefined}>
              <Logo symbol={item.symbol} /><span className={`label ${own?.side ?? ''} ${own?.side && !own.leveraged ? 'no-leverage' : ''} ${own?.orders ? 'ordered' : ''}`}>{label}</span>{dot}{marks}
            </button>
          ) : onTv ? (
            <span className="unpriced" title={foldHint || undefined}>
              <a className="ticker" draggable={false} href={`${tvUrl(item.tv!)}#etoro-trading`} target="_blank" rel="noopener noreferrer" title={`${item.tv} has no price on eToro. The name opens TradingView, a click beside it shows its notes.`}>
                <Logo symbol={label} unknown />{parseFormula(item.tv!) ? <span className="label parts"><Parts tv={item.tv!} available={available} /></span> : <span className="label">{label}</span>}{dot}&nbsp;↗
              </a>
              {marks}
            </span>
          ) : <span className="ticker" title={label}>{label && <Logo symbol={label} unknown />}<span className="label">{label}</span></span>}
          {item.symbol && <>
            {columns.map((k, n) => <span key={k} className={`xcol-wrap ${edges(n)}`}>{economic ? null : columnCell(k, item.symbol!, item, at, q)}</span>)}
            {lastCell(item.symbol, q)}
            {original ? (
              <a className="original" draggable={false} href={`${tvUrl(original)}#etoro-trading`} target="_blank" rel="noopener noreferrer" title={`Stands for ${original}, but isn't quite the same. Opens the original on TradingView.`}>TradingView ↗</a>
            ) : economic ? <><span className="change" /><span className="ext-col" /></> : <>
              {changeCell(item.symbol, q, framing)}
              {q?.ext == null ? <span className="num ext-col" /> : (
                // With Ext, Last is the close: the price that is close to a level is Ext's
                <span className={`num ext ext-col ${tone(shownPercent(q.ext))} ${nearFrame(framing.shown, period === 'W')}`} title={framing.hint || undefined}>{signed(q.ext, '%', PERCENT_DECIMALS)}</span>
              )}
            </>}
          </>}
          {rowButtons(at, label || 'empty row', 'Remove from this list')}
          {subs.length > 0 && <span className={`sub-fold ${subsHidden ? 'closed' : ''}`} role="img" aria-label={subsHidden ? 'Subitems folded' : 'Subitems shown'}>{subsHidden ? '▸' : '▾'}</span>}
        </div>
        {flagging === at && (
          <div className="flags" role="group" aria-label={`Flag for ${label}`}>
            {FLAGS.map((f) => (
              <button key={f} aria-label={FLAG_NAMES[f] ?? f} title={FLAG_NAMES[f] ?? f} aria-pressed={flag === f} style={{ background: FLAG_COLORS[f] }} onClick={() => { onFlag(key, f); setFlagging(null); }} />
            ))}
            <button aria-pressed={!flag} onClick={() => { onFlag(key, null); setFlagging(null); }}>None</button>
          </div>
        )}
      </div>
    );
  });

  const shownKey = JSON.stringify(shownRows);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { onShown(shownRows); }, [shownKey]);

  return (
    <section className={`panel ${folded ? 'folded' : ''}`} aria-label="Watchlist">
      {favorites.length > 0 && (
        <div className="favorites" role="group" aria-label="Favourite watchlists" onClickCapture={favoriteOrder.swallow}>
          {favorites.map((l, i) => (
            <button key={l.id} data-order="" className={favoriteOrder.classOf(l.id, i)} onPointerDown={favoriteOrder.start(l.id)}
              title={`${l.name}\nDrag to move it.`} aria-label={l.name} aria-pressed={l.id === listId}
              onClick={() => { if (l.id === listId) setReopened((n) => n + 1); else onList(l.id); }}>{badge(l.name)}</button>
          ))}
        </div>
      )}
      <div className="panel-head watch-head">
        <select aria-label="Watchlist" value={listId} onChange={(e) => onList(e.target.value)}>
          {state.lists.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
        <button className="star" aria-pressed={favorite} aria-label="Favourite" title={favorite ? 'Remove this list from the favourites' : 'Add this list to the favourites'} onClick={() => onFavorite(!favorite)}>{favorite ? '★' : '☆'}</button>
        <button title="Add a ticker to this list" aria-label="Add a ticker" aria-haspopup="dialog" onClick={() => onAdd()}>+</button>
        <details ref={menu} className="menu right" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}>
          <summary aria-label="More about this list">⋯</summary>
          <div tabIndex={-1}>
            <button className="plain check" role="menuitemcheckbox" aria-checked={mini} title="Small charts of the tickers that this list shows, in place of the chart" onClick={act(() => onMini(!mini))}>
              <span aria-hidden="true">{mini ? '☑' : '☐'}</span> Mini charts
            </button>
            <button className="plain" onClick={act(onImport)}>Import…</button>
            <button className="plain" onClick={act(() => copyTickers(all, name || 'the list'))}>Copy all tickers</button>
            <button className="plain" title="Or Ctrl+click, Shift+click or right-click tickers" onClick={act(() => setSelecting(true))}>Move or copy tickers…</button>
            {sections && <button className="plain" onClick={foldAll(true)}>Fold all sections</button>}
            {sections && <button className="plain" onClick={foldOld}>Fold sections not used in last 7 days</button>}
            {sections && <button className="plain" onClick={foldAll(false)}>Unfold all sections</button>}
            <button className="plain" onClick={ask('Name of the new section:', '', (section) => onItems([...all, { section }]))}>Add a section…</button>
            <div className="menu-group" role="group" aria-label="Columns">
              <span className="muted">Columns</span>
              {(['asset', 'analysis', 'price'] as const).map((g) => {
                const off = g !== 'asset' && hiddenGroups.includes(g);
                return (
                  <div key={g} className="column-group" role="group" aria-label={GROUP_NAMES[g]}>
                    {g === 'asset' ? <span className="group-name">{GROUP_NAMES[g]}</span> : (
                      <button className="plain check group-name" role="menuitemcheckbox" aria-checked={!off}
                        title={g === 'price' ? 'Last, the change and Ext' : 'The chosen columns of this group'} onClick={() => toggleGroup(g)}>
                        <span aria-hidden="true">{off ? '☐' : '☑'}</span> {GROUP_NAMES[g]}
                      </button>
                    )}
                    {(Object.keys(COLUMNS) as (keyof typeof COLUMNS)[]).filter((k) => g !== 'price' && groupOf(k) === g).map((k) => (
                      <button key={k} className={`plain check ${off ? 'muted' : ''}`} role="menuitemcheckbox" aria-checked={chosen.includes(k)} title={`${COLUMNS[k].label}: ${COLUMNS[k].hint}`} onClick={() => toggleColumn(k, !chosen.includes(k))}>
                        <span aria-hidden="true">{chosen.includes(k) ? '☑' : '☐'}</span> {COLUMNS[k].label}
                      </button>
                    ))}
                  </div>
                );
              })}
            </div>
            <div className="menu-group" role="group" aria-label="Filter presets">
              <span className="muted">Filter presets</span>
              {filters.presets.map((p) => (
                <div key={p.name} className="preset">
                  <button className="plain check" role="menuitemradio" aria-checked={sameFilters(p.filters, filters.active)}
                    title={`${p.name}: ${presetText(p.filters)}`} onClick={act(() => filters.apply(p))}>
                    <span aria-hidden="true">{sameFilters(p.filters, filters.active) ? '●' : '○'}</span> {p.name}
                  </button>
                  <button className="plain" aria-label={`Rename the preset ${p.name}`} title="Rename" onClick={ask('Name of the preset:', p.name, (to) => filters.rename(p.name, to))}>✎</button>
                  <button className="plain" aria-label={`Delete the preset ${p.name}`} title="Delete"
                    onClick={act(() => { if (window.confirm(`Delete the filter preset "${p.name}"?`)) filters.remove(p.name); })}>✕</button>
                </div>
              ))}
              <button className="plain check" disabled={!Object.keys(filters.active).length} title="Keep the filters set now under a name"
                onClick={ask('Name of the preset:', '', (n) => { if (!filters.presets.some((p) => p.name === n) || window.confirm(`Replace the preset "${n}"?`)) filters.save(n); })}>Save the filters as a preset…</button>
              {Object.keys(filters.active).length > 0 && <button className="plain check" onClick={act(filters.clear)}>Clear all filters</button>}
            </div>
            <button className="plain" onClick={ask('Name of the new list:', '', onCreate)}>New list…</button>
            <button className="plain" onClick={ask('Name of this list:', name, onRename)}>Rename this list…</button>
            <button className="plain" disabled={state.lists.length < 2}
              onClick={act(() => { if (window.confirm(`Delete the list "${name}"? Drawings, notes and flags of its tickers stay.`)) onDelete(); })}>Delete this list…</button>
          </div>
        </details>
      </div>
      {!folded && choosing && (
        <div className="selection" role="toolbar" aria-label="Selected tickers">
          <span>{picks.length ? `${picks.length} selected` : 'Click tickers'}</span>
          <button disabled={!picks.length} aria-haspopup="dialog" onClick={() => setMoving('move')}>Move to…</button>
          <button disabled={!picks.length} aria-haspopup="dialog" onClick={() => setMoving('copy')}>Copy to…</button>
          <button disabled={!picks.length} title="Remove the selected tickers from this list (Ctrl+Z brings them back)" onClick={() => {
            const gone = new Set(picks);
            onItems(all.filter((_, i) => !gone.has(i)));
            unselect();
          }}>Remove</button>
          <button className="plain" aria-label="End selecting" title="End selecting (Esc)" onClick={unselect}>✕</button>
        </div>
      )}
      {!folded && (applied.length > 0 || unapplied.length > 0) && (
        <div className="filter-bar" role="status">
          <span title={[...applied.map(([k, f]) => `${COLUMNS[k].label}: ${bold(filterText(k, f))}`), ...unapplied.map((k) => `${COLUMNS[k].label}: not shown, so not applied`)].join('\n')}>
            {applied.length ? `Filtered by ${applied.map(([k]) => shortName(k)).join(', ')}: ${filtering ? plural(shownCount, 'ticker') : '…'}` : 'Filters only of hidden columns'}
            {applied.length > 0 && unapplied.length > 0 && <span className="muted"> ({unapplied.map(shortName).join(', ')} hidden)</span>}
          </span>
          <button className="plain" title="Show all tickers again" onClick={filters.clear}>Clear</button>
        </div>
      )}
      <div ref={box} className={`watchlist ${columns.length ? 'with-columns' : ''} ${noPrice ? 'no-price' : ''}`} hidden={folded} onPointerDown={startDrag} onScroll={tip.hide}
        style={{ ...(columns.length ? { '--extra-columns': columns.map((k) => COLUMNS[k].width).join(' ') } : {}), ...(lastWidth ? { '--last-width': `${lastWidth}px` } : {}) } as React.CSSProperties}>
        <div className="watch muted heads">
          <span /><span>Symbol</span>
          {columns.map((k, n) => <ColumnHead key={k} k={k} className={`xcol head ${k} ${edges(n)}`} onChanged={reloadColumns} onMessage={onMessage} />)}
          <span className="num last-head">Last<span ref={lastSizer} className="num last last-sizer" aria-hidden="true">{longestPrice}</span></span>
          <details ref={periodMenu} className="period" onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false; }}>
            <summary className="num" aria-label={`Change of ${CHANGE_PERIODS[period].label}: choose another period`} title={`Change ${CHANGE_PERIODS[period].name}. Click to choose the period.`}>{period}%</summary>
            <div tabIndex={-1}>
              {PERIOD_KEYS.map((p) => (
                <button key={p} className="plain" aria-pressed={p === period} title={`Change ${CHANGE_PERIODS[p].name}`} onClick={() => { periodMenu.current!.open = false; onPeriod(p); }}>{CHANGE_PERIODS[p].label}</button>
              ))}
            </div>
          </details>
          <span className="num ext-col" title="Change since the close, outside regular US trading hours">Ext</span>
        </div>
        {rows}
        <div className={`end ${drag?.to === all.length ? 'drop' : ''}`} />
        {items && !items.length && <p className="muted">This list is empty.</p>}
        {filtering && items && items.length > 0 && !shownCount && <p className="muted">No ticker of this list matches the filters.</p>}
      </div>

      {!folded && tip.box}
      {moving && items && picks.length > 0 && (
        <MoveDialog lists={state.lists} listId={listId} items={items} copy={moving === 'copy'} count={picks.length} onClose={() => setMoving(null)}
          onChoose={async (target, section) => {
            const done = await onTransfer(picks, target, section, moving === 'copy');
            if (done) {
              unselect();
              setMoving(null);
            }
            return done;
          }} />
      )}
    </section>
  );
}
