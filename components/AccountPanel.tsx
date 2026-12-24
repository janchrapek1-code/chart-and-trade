'use client';

import { RequestLogLink } from './RequestLogLink';
import { indicatorName } from '@/shared/lineAlarms';
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { ASSET_KINDS, assetKind, type AssetKind } from '@/shared/assetKinds';
import { assetOf } from '@/shared/assets';
import { isEconomic } from '@/shared/external';
import { parseFormula } from '@/shared/formula';
import { shownTicker } from '@/shared/names';
import { summary, type Period } from '@/shared/positions';
import type { AccountView, Alarm, ClosedPosition, CloseResult, EtoroAlertsView, Instrument, MarketQuote, Mode, PendingOrder, Position, Side, Split, WaitingOrder } from '@/shared/types';
import { alarmTime, reachedWhen } from './Alarms';
import { api } from './api';
import History from './History';
import type { Holding } from './History';
import Logo from './Logo';
import { useTickerTip } from './WatchColumns';
import LevelCell from './LevelCell';
import { asKind, chanceOf, nearOf, type Trigger, type Frames } from './nearLevels';
import PriceAndChange from './PriceAndChange';
import { dollars, places, signed, tablePrice, tone } from './numbers';
import PeriodSelect from './PeriodSelect';
import { cells, compare, useColumns, type Col, type Sort } from './tableColumns';
import SessionTag from './SessionTag';
import Positions from './Positions';
import Transfers from './Transfers';
import { priceText } from '@/shared/decimals';

export type AccountTab = 'orders' | 'positions' | 'waiting' | 'alarms' | 'history' | 'transfers';
/** Tabs whose rows aren't of tickers */
type Own = 'history' | 'transfers';

interface Props {
  /** On the chart */
  symbol: string | null;
  /** The chart shows weeks: the frames of levels close to being reached are then the week's */
  week: boolean;
  mode: Mode;
  /** The real account, and the key may not trade with it */
  readOnly: boolean;
  /** Switches between the demo and the real account; missing in the simulator */
  onMode?: () => void;
  account: AccountView | null;
  /** Closed positions; null = not loaded yet */
  closed: { list: ClosedPosition[] | null; problem: string | null };
  /** Closed positions within `period`, for the realized P/L */
  realized: ClosedPosition[] | null;
  period: Period;
  onPeriod: (period: Period) => void;
  alarms: Alarm[];
  /** null in the simulator */
  etoroAlerts: EtoroAlertsView | null;
  hidden: boolean;
  onAlarm: (action: 'reset' | 'delete', alarm: Alarm) => void;
  quotes: Record<string, MarketQuote>;
  /** The most decimals that a ticker's prices are shown with */
  priceDecimals: (symbol: string) => number;
  frames: Frames;
  onOpen: (symbol: string) => void;
  /** For the names that the search looks in */
  instruments: Instrument[];
  /** Of the chart's ticker */
  splits: Split[];
  /** Which opening dates History shows */
  historyPeriod: Period;
  onHistoryPeriod: (period: Period) => void;
  tab: AccountTab;
  onTab: (tab: AccountTab) => void;
  onModify: (kind: 'order' | 'position' | 'waiting', row: PendingOrder | Position | WaitingOrder) => void;
  /** Opens the margin window for a position; others = with the asset's other positions offered */
  onMargin: (p: Position, others: boolean) => void;
  refresh: () => Promise<unknown>;
  onMessage: (text: string, error?: boolean) => void;
  /** A row to show once, framed for a moment (from a notification): a position's, order's or waiting order's id */
  focus?: { id: string; at: number } | null;
}

/** A click anywhere in a row opens its ticker, except on what does something of its own (the user's wish, 2026-12-19) */
export const rowClick = (open: () => void) => (e: React.MouseEvent) => {
  // The second click of a double-click (on Invested or Added) isn't a second click on the row
  if (e.detail > 1 || (e.target as Element).closest('button, a, input, select, textarea, label, .hideable') || window.getSelection()?.toString()) return;
  open();
};
/** What a click on a row did: opened its ticker on the chart, showed only its items, or neither, as both were done */
export type Picked = 'opened' | 'only' | 'again';
/** A change in percent, with as many decimals as such numbers have */
const percent = (n: number) => `${n.toFixed(places(n))}%`;

const BUSY = { confirming: 'Confirming…', filling: 'Filling…', cancelling: 'Cancelling…' };
const EMPTY: Record<Exclude<AccountTab, Own>, string> = {
  orders: 'No orders. Use the buy or short line tool and click the chart.',
  positions: 'No open positions.',
  alarms: 'No alarms. Use the alarm tool and click the chart. Alarms work while the app is running.',
  waiting: 'Nothing here. Orders in this list are kept only in this app until you place them.',
};

export default function AccountPanel({ symbol, week, frames, mode, readOnly, onMode, account, closed, realized, period, onPeriod, alarms, etoroAlerts, hidden, onAlarm, quotes, priceDecimals, onOpen, tab, onTab, onModify, onMargin, refresh, onMessage, focus, instruments, splits, historyPeriod, onHistoryPeriod }: Props) {
  /** Alarms that may still ring, or those that rang (the user's wish, 2026-12-19) */
  const [alarmView, setAlarmView] = useState<'active' | 'inactive'>('active');
  const [alarmSort, setAlarmSort] = useState<Sort>(null);
  /** The row from a notification, framed for a few seconds */
  const [flash, setFlash] = useState<string | null>(null);
  useEffect(() => {
    if (!focus) return;
    setFlash(focus.id);
    // Once its tab, and its group in Positions, are drawn
    const look = setTimeout(() => box.current?.querySelector('tr.focused')?.scrollIntoView({ block: 'nearest' }), 150);
    const done = setTimeout(() => setFlash(null), 4000);
    return () => { clearTimeout(look); clearTimeout(done); };
  }, [focus]);
  const [permission, setPermission] = useState(() => (typeof Notification === 'undefined' ? 'denied' : Notification.permission));
  /** Only the items of the ticker on the chart (all its tickers, for a formula) */
  const [only, setOnly] = useState(false);
  const assets = symbol ? parseFormula(symbol)?.symbols ?? [symbol] : [];
  const filtering = only && assets.length > 0;
  /** What the search box has, and the type of asset chosen; null = all */
  const [query, setQuery] = useState('');
  const [kind, setKind] = useState<AssetKind | null>(null);
  /** eToro's types of the tickers in the lists */
  const [types, setTypes] = useState<Record<string, string>>({});
  const listed = useMemo(() => [...new Set([...account?.positions ?? [], ...account?.orders ?? [], ...account?.waiting ?? [], ...alarms, ...closed.list ?? []].map((x) => x.symbol))].sort().join(), [account, alarms, closed.list]);
  useEffect(() => {
    const missing = listed.split(',').filter((s) => s && !Object.hasOwn(types, s));
    if (hidden || !missing.length) return;
    api<Record<string, string>>('GET', `/types?symbols=${missing.map(encodeURIComponent).join(',')}`).then((found) => { if (Object.keys(found).length) setTypes((old) => ({ ...old, ...found })); }, () => {});
  }, [listed, hidden, types]);
  const names = useMemo(() => new Map([...instruments, ...account?.positions ?? [], ...closed.list ?? []].flatMap((x): [string, string][] => (x.name ? [[x.symbol, x.name]] : []))), [instruments, account?.positions, closed.list]);
  const words = query.trim().toLowerCase();
  const searched = <T extends { symbol: string }>(list: T[]) => (words ? list.filter((x) => `${shownTicker(assetOf(x.symbol))} ${x.symbol} ${names.get(x.symbol) ?? names.get(assetOf(x.symbol)) ?? ''}`.toLowerCase().includes(words)) : list);
  const ofKind = <T extends { symbol: string }>(list: T[]) => (kind ? list.filter((x) => assetKind(x.symbol, types[x.symbol]) === kind) : list);
  const ofTicker = <T extends { symbol: string }>(list: T[]) => (filtering ? list.filter((x) => assets.includes(assetOf(x.symbol))) : list);
  const mine = <T extends { symbol: string }>(list: T[]) => ofKind(searched(ofTicker(list)));
  // The same list while nothing changes, as History sorts and counts it
  const closedFound = useMemo(() => closed.list && ofKind(searched(closed.list)), [closed.list, words, kind, types, names]); // eslint-disable-line react-hooks/exhaustive-deps
  /** History's Open only and Closed only, by the assets held now */
  const [holding, setHolding] = useState<Holding>(null);
  const heldList = account ? [...new Set(account.positions.map((p) => assetOf(p.symbol)))].sort().join() : null;
  const held = useMemo(() => (heldList === null ? null : new Set(heldList.split(','))), [heldList]);
  /** The ticker of the last click: a second click on it shows only its items (the user's wish, 2026-12-21) */
  const lastPick = useRef<string | null>(null);
  const pick = (s: string): Picked => {
    const asset = assetOf(s);
    if (lastPick.current !== asset || !symbol || assetOf(symbol) !== asset) {
      lastPick.current = asset;
      onOpen(s);
      return 'opened';
    }
    if (only) return 'again';
    setOnly(true);
    return 'only';
  };
  const tip = useTickerTip('above');
  const tickerCell = (s: string) => (
    <td><button className="plain ticker" onClick={() => { tip.hide(); pick(s); }} {...tip.props(s, '', names.get(s))}><Logo symbol={assetOf(s)} />{shownTicker(assetOf(s))}</button><SessionTag symbol={s} /></td>
  );
  // The table headings stay in view below the panel's own heading, whose height changes when it wraps
  const box = useRef<HTMLElement>(null);
  const [headHeight, setHeadHeight] = useState(0);
  useEffect(() => {
    const head = box.current!.querySelector<HTMLElement>(':scope > .panel-head')!;
    const watch = new ResizeObserver(() => setHeadHeight(head.offsetHeight));
    watch.observe(head);
    return () => watch.disconnect();
  }, []);
  /** Row waiting for a second, confirming click */
  const [asking, setAsking] = useState<string | null>(null);
  /** Rows with a request on its way, and what to show meanwhile */
  const [working, setWorking] = useState<Record<string, string>>({});

  const run = async (id: string, text: string, task: () => Promise<void>) => {
    setAsking(null);
    setWorking((w) => ({ ...w, [id]: text }));
    try { await task(); } catch (e) { onMessage((e as Error).message, true); }
    await refresh();
    setWorking(({ [id]: _, ...rest }) => rest);
  };
  const cancel = (o: PendingOrder) => run(o.orderId, 'Cancelling…', async () => {
    await api('DELETE', `/orders/${encodeURIComponent(o.orderId)}`);
    onMessage('Cancellation sent.');
  });
  const park = (o: PendingOrder) => run(o.orderId, 'Moving…', async () => {
    await api('POST', `/orders/${encodeURIComponent(o.orderId)}/wait`);
    onMessage(`The ${shownTicker(o.symbol)} order was cancelled and is now in your waiting list.`);
  });
  const place = (w: WaitingOrder) => run(w.id, 'Sending…', async () => {
    await api('POST', `/waiting/${w.id}/place`);
    onMessage('Order sent. Once confirmed, it waits until the price touches the line.');
  });
  const setAuto = (w: WaitingOrder) => run(w.id, 'Saving…', async () => {
    const { id, created: _, sent: __, auto, ...order } = w;
    await api('PUT', `/waiting/${id}`, { ...order, requestId: id, ...(auto ? {} : { auto: true }) });
    onMessage(auto ? `The ${shownTicker(w.symbol)} order waits until you place it.` : `The ${shownTicker(w.symbol)} order is filled once the price is reached and there is enough money, while the app is running.`);
  });
  const remove = (w: WaitingOrder) => run(w.id, 'Deleting…', async () => { await api('DELETE', `/waiting/${w.id}`); });
  const close = (p: Position) => run(p.positionId, 'Closing…', async () => {
    const r = await api<CloseResult>('DELETE', `/positions/${encodeURIComponent(p.positionId)}`);
    onMessage(r.state === 'pending'
      ? `eToro has the request to close ${shownTicker(r.symbol)}, but hasn't closed it yet. The market may be closed.`
      : `${shownTicker(r.symbol)} closed at ${priceText(r.closeRate)}. ${r.profit < 0 ? 'Loss' : 'Profit'}: ${r.estimate ? 'about ' : ''}${dollars(Math.abs(r.profit))}${r.estimate ? ' before fees' : ''}.`);
  });

  const sideCell = (side: Side, leverage?: number) => <td className={`side-${side}`}>{side === 'buy' ? 'Buy' : 'Short'}{leverage && leverage !== 1 ? ` ×${leverage}` : ''}</td>;
  const priceCell = (s: string, n: number | undefined) => <td>{n === undefined ? '–' : tablePrice(n, priceDecimals(s))}</td>;
  // The second click of a double-click must not answer the question
  const question = (id: string, yes: string, act: () => void, className: string) => asking === id && (
    <>
      <button className={className} onClick={(e) => { if (e.detail < 2) act(); }}>{yes}</button>
      <button onClick={(e) => { if (e.detail < 2) setAsking(null); }}>Keep</button>
    </>
  );
  const actions = (busy: string | undefined, buttons: React.ReactNode) => (
    <td>{busy ? <span className="muted">{busy}</span> : readOnly ? null : <span className="actions">{buttons}</span>}</td>
  );
  const distance = (o: { symbol: string; side: Side; triggerRate: number }) => {
    const q = quotes[o.symbol];
    if (!q) return '–';
    const now = o.side === 'buy' ? q.ask : q.bid;
    return percent(((o.triggerRate - now) / now) * 100);
  };

  /** An order's or alarm's price, with the chance of reaching it below */
  /** onLine = an alarm on a line, whose price moves with the line: its name after the price */
  const triggerCell = (s: string, n: number, id: string, kind: Trigger, done = false, onLine?: string) => {
    const near = asKind(nearOf(account?.near, id, { trigger: n }, week, !!onLine), kind);
    if (onLine && near.alarm) near.alarm = { ...near.alarm, key: id };
    return (
      <LevelCell price={`${tablePrice(n, priceDecimals(s))}${onLine ? ` · ${onLine}` : ''}`} week={week} asset={assetOf(s)} frames={frames}
        near={done ? [] : [near]} chance={done ? undefined : chanceOf(account?.chances, id, 'trigger', n, !!onLine)} />
    );
  };
  /** An alarm's: the bid, which it compares, with the change below as in Positions */
  const alarmPriceCell = (a: Alarm) => {
    const q = quotes[a.symbol];
    const start = q?.dayStart?.price;
    const plain = !q || isEconomic(a.symbol);
    return (
      <td className="num">
        <PriceAndChange price={q ? tablePrice(q.bid, priceDecimals(a.symbol)) : '–'} value={q?.bid ?? null}
          change={!plain && start ? q.bid - start : null} percent={plain ? null : start ? (q.bid / start - 1) * 100 : q.change} />
      </td>
    );
  };

  const orders = mine(account?.orders ?? []);
  const positions = mine(account?.positions ?? []);
  const waiting = mine(account?.waiting ?? []);
  const shownAlarms = mine(alarms);
  const alarmsInView = shownAlarms.filter((a) => (alarmView === 'active') === !a.triggered);
  const tickerColumn = <R extends { symbol: string }>(): Col<R> => ({ key: 'symbol', name: 'Symbol', fixed: true, ascFirst: true, value: (x) => shownTicker(assetOf(x.symbol)), cell: (x) => tickerCell(x.symbol) });
  type Level = { symbol: string; stopLoss?: number; takeProfit?: number };
  const levelColumns = <R extends Level>(): Col<R>[] => [
    { key: 'stopLoss', name: 'SL', hint: 'Stop loss', cell: (x) => priceCell(x.symbol, x.stopLoss) },
    { key: 'takeProfit', name: 'TP', hint: 'Take profit', cell: (x) => priceCell(x.symbol, x.takeProfit) },
  ];
  const sideColumn = <R extends { side: Side; leverage?: number }>(): Col<R> => ({ key: 'side', name: 'Side', cell: (x) => sideCell(x.side, x.leverage) });

  /** Names from A, distances from the nearest, other numbers from the largest */
  const alarmColumns: Col<Alarm>[] = [
    tickerColumn<Alarm>(),
    { key: 'price', name: 'Price', hint: 'Price: the bid, which alarms compare. Below: change since the last daily close.', num: true, value: (a) => quotes[a.symbol]?.bid, cell: alarmPriceCell },
    {
      key: 'alarm', name: 'Alarm',
      hint: alarmView === 'inactive' ? 'Alarm: the price it rang at' : `Alarm. Below: the chance of reaching it today or on the next trading day, on a 1W chart this week or next. Framed from 25 %, dashed if only for the weeks. ${filtering ? 'Sorted by price.' : 'Sorted by that chance.'}`,
      /* By the chance shown, but by price while one ticker's are shown (the user's wish, 2026-12-19) */
      value: (a) => {
        if (filtering || a.triggered) return a.price;
        const c = chanceOf(account?.chances, `alarm:${a.id}`, 'trigger', a.price, !!a.line);
        return c ? (week ? c.week : c.day) : null;
      },
      cell: (a) => triggerCell(a.symbol, a.price, `alarm:${a.id}`, 'alarm', !!a.triggered, a.line ? (a.line.indicator ? indicatorName(a.line.indicator, a.line.interval) : 'drawn line') : undefined),
    },
    {
      key: 'distance', name: 'Distance', ascFirst: true, value: (a) => { const bid = quotes[a.symbol]?.bid; return bid ? Math.abs((a.price - bid) / bid) : null; },
      cell: (a) => { const bid = quotes[a.symbol]?.bid; return <td>{bid ? percent(((a.price - bid) / bid) * 100) : '–'}</td>; },
    },
    { key: 'set', name: 'Set', value: (a) => a.created, cell: (a) => <td>{alarmTime(a.created)}</td> },
    {
      key: 'reached', name: 'Reached', hidden: alarmView !== 'inactive', value: (a) => a.missed ?? a.triggered,
      cell: (a) => <td title={a.triggered && a.missed ? `${reachedWhen({ triggered: a.triggered, missed: a.missed })}. Found at ${alarmTime(a.triggered)}.` : undefined}>{a.triggered ? (a.missed ? `≈ ${alarmTime(a.missed)}` : alarmTime(a.triggered)) : '–'}</td>,
    },
    {
      // Alarms belong to this app, not to an account: they can be changed in either
      key: 'actions', name: '', fixed: true,
      cell: (a) => (
        <td>
          <span className="actions">
            {a.triggered && <button onClick={() => onAlarm('reset', a)}>Set again</button>}
            <button onClick={() => onAlarm('delete', a)}>Delete</button>
          </span>
        </td>
      ),
    },
  ];
  const orderColumns: Col<PendingOrder>[] = [
    tickerColumn<PendingOrder>(), sideColumn<PendingOrder>(),
    { key: 'amount', name: 'Amount', cell: (o) => <td>{dollars(o.amount)}</td> },
    { key: 'trigger', name: 'Trigger price', hint: 'Trigger price. Below: the chance of a fill today or on the next trading day, on a 1W chart this week or next. Framed from 25 %, dashed if only for the weeks.', cell: (o) => triggerCell(o.symbol, o.triggerRate, `order:${o.orderId}`, 'trigger') },
    { key: 'distance', name: 'Distance', cell: (o) => <td>{distance(o)}</td> },
    ...levelColumns<PendingOrder>(),
    {
      key: 'actions', name: '', fixed: true,
      cell: (o) => actions(working[o.orderId] ?? (o.busy && BUSY[o.busy]), (
        <>
          <button onClick={() => onModify('order', o)}>Modify</button>
          <button title="Cancels the order and keeps it in this app" onClick={() => park(o)}>To waiting list</button>
          <button onClick={() => cancel(o)}>Cancel order</button>
        </>
      )),
    },
  ];
  const waitingColumns: Col<WaitingOrder>[] = [
    tickerColumn<WaitingOrder>(), sideColumn<WaitingOrder>(),
    { key: 'amount', name: 'Amount', cell: (w) => <td className={account && w.amount > account.cash ? 'warn' : ''} title={account && w.amount > account.cash ? 'More than your available money' : undefined}>{dollars(w.amount)}</td> },
    { key: 'trigger', name: 'Trigger price', hint: 'Trigger price. Below: the chance that it is reached today or on the next trading day, on a 1W chart this week or next. Framed from 25 %, blue if automatic, otherwise cyan, dashed if only for the weeks.', cell: (w) => triggerCell(w.symbol, w.triggerRate, `waiting:${w.id}`, w.auto ? 'auto' : 'manual') },
    { key: 'distance', name: 'Distance', cell: (w) => <td>{distance(w)}</td> },
    ...levelColumns<WaitingOrder>(),
    {
      key: 'actions', name: '', fixed: true,
      cell: (w) => actions(working[w.id] ?? (w.sent ? 'Sent, not confirmed' : undefined), (
        question(w.id, 'Confirm order', () => place(w), w.side === 'buy' ? 'buy' : 'sell') || (
          <>
            <button aria-pressed={!!w.auto} title="Filled by the app once the price is reached and there is enough money" onClick={() => setAuto(w)}>Automatic</button>
            <button onClick={() => setAsking(w.id)}>Place order</button>
            <button onClick={() => onModify('waiting', w)}>Modify</button>
            <button onClick={() => remove(w)}>Delete</button>
          </>
        )
      )),
    },
  ];
  const alarmTable = useColumns('alarms', alarmColumns);
  const orderTable = useColumns('orders', orderColumns);
  const waitingTable = useColumns('waiting', waitingColumns);
  const sortedAlarms = [...alarmsInView].sort(compare(alarmColumns, alarmSort));
  const tabs: [AccountTab, string, number | null | undefined][] = [
    ['orders', 'Orders', account && orders.length], ['positions', 'Positions', account && positions.length], ['waiting', 'Waiting list', account && waiting.length],
    ['alarms', 'Alarms', shownAlarms.filter((a) => !a.triggered).length], ['history', 'History', closedFound ? ofTicker(closedFound).length : undefined],
    ['transfers', 'Transfers', undefined],
  ];
  const empty = tab !== 'history' && tab !== 'transfers' && (tab === 'alarms' ? !alarmsInView.length : account && !{ orders, positions, waiting }[tab].length);

  const sums = account && summary(account, quotes);
  /** The types of asset that the open tab has, for its filter */
  const listOfTab: { symbol: string }[] = tab === 'transfers' ? [] : (tab === 'history' ? closed.list : tab === 'alarms' ? alarms : account?.[tab]) ?? [];
  const inTab = searched(ofTicker(listOfTab));
  const found = new Set(inTab.map((x) => assetKind(x.symbol, types[x.symbol])));
  const searching = !!words || !!kind;

  return (
    <section ref={box} className="account" aria-label="Orders, positions, alarms, history and transfers" hidden={hidden} style={{ '--account-head': `${Math.max(0, headHeight - 8)}px` } as CSSProperties}>
      {tip.box}
      <div className="panel-head">
        <div className="set" role="group" aria-label="Show">
          {tabs.map(([t, name, count]) => (
            <button key={t} className="tab" aria-pressed={tab === t} onClick={() => { setAsking(null); onTab(t); }}>{name}{count === undefined || count === null ? '' : ` (${count})`}</button>
          ))}
        </div>
        {symbol && tab !== 'transfers' && (
          <div className="set" role="group" aria-label="Show the items of">
            <button aria-pressed={!filtering} onClick={() => setOnly(false)}>All tickers</button>
            <button aria-pressed={filtering} title={`Only the items of ${shownTicker(symbol)}, the ticker on the chart`} onClick={() => setOnly(true)}>{shownTicker(symbol)}</button>
          </div>
        )}
        {tab !== 'transfers' && (
          <div className="set find" role="group" aria-label="Find">
            <input type="search" aria-label="Search by ticker or name" placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
            <button aria-pressed={!kind} onClick={() => setKind(null)}>All</button>
            {ASSET_KINDS.filter((k) => found.has(k) || kind === k).map((k) => <button key={k} aria-pressed={kind === k} onClick={() => setKind(kind === k ? null : k)}>{k}</button>)}
          </div>
        )}
        {tab === 'alarms' && (
          <div className="set" role="group" aria-label="Show the alarms that">
            <button aria-pressed={alarmView === 'active'} title="Alarms that ring when the price reaches them" onClick={() => setAlarmView('active')}>Active</button>
            <button aria-pressed={alarmView === 'inactive'} title="Alarms that rang: they stay on the chart, marked with a bell, until you set them again or delete them" onClick={() => setAlarmView('inactive')}>
              Inactive{shownAlarms.some((a) => a.triggered) ? ` (${shownAlarms.filter((a) => a.triggered).length})` : ''}
            </button>
          </div>
        )}
        {onMode ? (
          <button className={`mode ${mode}`} onClick={onMode}
            title={mode !== 'real' ? 'eToro demo account. Click to switch to your real account.' : readOnly ? 'Your real eToro account, only shown: your key has no write permission for real trading. Click to switch to the demo account.' : 'Your real eToro account: orders and changes use real money. Click to switch to the demo account.'}>
            {mode !== 'real' ? 'Demo' : readOnly ? 'Real · read only' : 'Real'}
          </button>
        ) : <span className="mode" title="Invented prices and money">Simulator</span>}
        {tab !== 'positions' ? null : sums ? (
          <div className="sums" role="group" aria-label="Account">
            <span title="Cash you can still invest. Money for waiting orders is already taken off.">Cash <b>{dollars(sums.cash)}</b></span> +
            <span title="In open positions and waiting orders">Invested <b>{dollars(sums.invested)}</b></span> +
            <span title="Of the open positions, without fees">P/L <b className={tone(sums.profit)}>{signed(sums.profit, '$')}</b></span> =
            <span>Total <b className="total">{dollars(sums.total)}</b></span>
          </div>
        ) : <span className="muted">Loading…</span>}
        {tab === 'positions' && <PeriodSelect label="Realized P/L" hint="Which closed positions count for the realized P/L and the solid breakeven line, by when they were closed" value={period} onChange={onPeriod} />}
      </div>
      {empty && <span className="muted">{searching ? 'Nothing here matches the search and filter.' : tab === 'alarms' && alarmView === 'inactive' ? (filtering ? `No alarm of ${shownTicker(symbol)} has rung.` : 'No alarm has rung.') : filtering ? `Nothing of ${shownTicker(symbol)} here.` : EMPTY[tab as Exclude<AccountTab, Own>]}</span>}
      {tab === 'transfers' && !hidden && <Transfers mode={mode} onMessage={onMessage} />}
      {tab === 'history' && !hidden && <History symbol={symbol} all={!filtering} loaded={closedFound} problem={closed.problem} searching={searching} splits={splits} period={historyPeriod} onPeriod={onHistoryPeriod} held={held} holding={holding} onHolding={setHolding} priceDecimals={priceDecimals} onPick={pick} />}

      {tab === 'alarms' && etoroAlerts?.problem && (
        <p className="muted">{`Alerts set on eToro can't be read at the moment. ${etoroAlerts.problem}${/permission/i.test(etoroAlerts.problem) ? '. The key needs the permission "Notifications: Read".' : ''}`}<RequestLogLink text={etoroAlerts.problem} /></p>
      )}
      {tab === 'alarms' && permission === 'default' && (
        <p><button onClick={async () => setPermission(await Notification.requestPermission())}>Allow browser notifications</button> <span className="muted">Otherwise an alarm only sounds and shows on this page.</span></p>
      )}
      {tab === 'alarms' && alarmsInView.length > 0 && (
        <table className="alarms">
          <thead>{alarmTable.head(alarmSort, setAlarmSort)}</thead>
          <tbody>{sortedAlarms.map((a) => <tr key={a.id} className="clickable" onClick={rowClick(() => pick(a.symbol))}>{cells(alarmTable.shown, a)}</tr>)}</tbody>
        </table>
      )}

      {account && tab === 'orders' && orders.length > 0 && (
        <table>
          <thead>{orderTable.head()}</thead>
          <tbody>{orders.map((o) => <tr key={o.orderId} className={`clickable ${flash === o.orderId ? 'focused' : ''}`} onClick={rowClick(() => pick(o.symbol))}>{cells(orderTable.shown, o)}</tr>)}</tbody>
        </table>
      )}

      {account && tab === 'positions' && positions.length > 0 && (
        <Positions flash={flash} positions={positions} all={!filtering} alarms={alarms} near={account.near} chances={account.chances} week={week} frames={frames} closed={realized} quotes={quotes} priceDecimals={priceDecimals} onPick={pick} onMargin={onMargin}
          actions={(p) => actions(working[p.positionId] ?? (p.closing ? 'Closing…' : p.changing ? 'Changing…' : undefined), (
            question(p.positionId, 'Confirm close', () => close(p), 'sell') || (
              <>
                <button onClick={() => onModify('position', p)}>Modify</button>
                <button onClick={() => setAsking(p.positionId)}>Close</button>
              </>
            )
          ))} />
      )}

      {account && tab === 'waiting' && waiting.length > 0 && (
        <table>
          <thead>{waitingTable.head()}</thead>
          <tbody>{waiting.map((w) => <tr key={w.id} className={`clickable ${flash === w.id ? 'focused' : ''}`} onClick={rowClick(() => pick(w.symbol))}>{cells(waitingTable.shown, w)}</tr>)}</tbody>
        </table>
      )}
    </section>
  );
}
