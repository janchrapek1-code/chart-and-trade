'use client';

import { RequestLogLink } from './RequestLogLink';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { assetOf } from '@/shared/assets';
import { shownTicker } from '@/shared/names';
import type { Alarm, CorporateEvent, Mode, NotificationsView } from '@/shared/types';
import { alarmTime, reachedWhen, type Reached } from './Alarms';
import { api, usePoll } from './api';
import Logo from './Logo';
import Menu from './Menu';
import { noticeFrameKeys, type Frames } from './nearLevels';
import NoticeSettingsDialog from './NoticeSettings';
import { isListed, NOTICE_SETTINGS_KEY, parseNoticeSettings, popsUp, type NoticeSettings, type NoticeType } from '@/shared/noticeSettings';
import { dollars, formatPrice } from './numbers';
import { priceText } from '@/shared/decimals';

const MAX_SHOWN = 100;
const TOLD_KEY = 'etoro-trading-told-events';
/** Where the popup was moved to; none = in the middle */
const PLACE_KEY = 'etoro-trading-notice-place';
type Place = { x: number; y: number };
/** The popup and the badge only tell what is this new at most, also when the list was never opened */
const NEW_FOR_MS = 7 * 24 * 3600_000;

type Kind = 'etoro' | 'fill' | 'alert' | 'company';
const KINDS: [Kind | 'all', string][] = [['all', 'All'], ['etoro', 'eToro'], ['fill', 'Filled orders'], ['alert', 'Alerts'], ['company', 'Other']];
const EVENTS = { split: 'Split or spin-off', renamed: 'New ticker', filing: 'Reported to the SEC', quiet: 'No prices', waiting: 'Waiting list', listing: 'Unclear listing', near: 'Close to stop loss, take profit or order', expiry: 'Contract expired' };
/**
 * The badge's colour (the user's wish, 2026-12-19): purple for a stop loss reached, else orange for alarms, eToro's price alerts and
 * levels that may be reached, else green for a take profit reached, else blue. The items have faint versions of the same.
 */
type Tone = 'sl' | 'alert' | 'tp' | 'info';
const TONES: Tone[] = ['sl', 'alert', 'tp', 'info'];
/** What a notification about a level close to being reached is about: a position, an order or a waiting order */
export type NearTarget = { kind: 'position' | 'order' | 'waiting'; id: string };
/** id as the service remembers it: etoro:<id>, fill:<positionId>, alarm:<id>:<time reached> or company:<id> */
interface Item {
  id: string; kind: Kind; tone: Tone; text: string; label: string; time: number; read: boolean; symbol?: string; link?: string; url?: string; undo?: string;
  type: NoticeType; near?: NearTarget; frames?: string[]; margin?: boolean; reopen?: 'stopLoss' | 'takeProfit';
}

/** "BuyStopLossReached" → "Buy stop loss reached" */
const words = (type: string) => type.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()).replace(/(?<=\s)[A-Z](?=[a-z])/g, (c) => c.toLowerCase());

/**
 * From the event, or for older ones from its id: near:<account>:<position id | order:<id> | waiting:<id>>:<level>:<price>, before
 * 2026-12-19 near:<account>:<day>:<…>:<level>
 */
function nearTarget(e: CorporateEvent): NearTarget | undefined {
  const of = e.of ?? (() => {
    const parts = e.id.split(':');
    const [first, second] = parts.slice(/^[a-zA-Z]+$/.test(parts.at(-1)!) ? 3 : 2);
    if (first === 'order' || first === 'waiting') return { kind: first, id: `${first}:${second}` } as const;
    return first && first !== 'alarm' ? { kind: 'position', id: first } as const : undefined;
  })();
  return of && { kind: of.kind, id: of.id.replace(/^(order|waiting):/, '') };
}

interface Props {
  mode: Mode;
  alarms: Alarm[];
  /** Alarms and eToro's price alerts that rang and weren't confirmed: reading their notification confirms them */
  reached: Reached[];
  /** Changes when something else marked notifications as read */
  version: number;
  /** The frames of levels close to being reached, and those that are there now */
  frames: Frames;
  framed: ReadonlyMap<string, number>;
  /** Assets with open positions in the account shown, for "Change margin" */
  held: Set<string>;
  onOpen: (symbol: string) => void;
  /** A level close to being reached: shows what it belongs to in its tab */
  onShow: (symbol: string, target: NearTarget) => void;
  onMargin: (symbol: string) => void;
  /** A position closed at its stop loss or take profit about then: an order for as many units again */
  onReopen: (symbol: string, time: number, cause: 'stopLoss' | 'takeProfit') => void;
  onSeen: (r: Reached) => void;
  /** Drawings and alarms have other prices now */
  onChanged: () => void;
}

/**
 * eToro's notifications, orders that were filled, and alarms and alerts that were reached, all of the account shown. Each stays new
 * until it is read: opened on eToro, clicked here or marked here. What came since the list was last opened shows in a popup too.
 */
export default function Notifications({ mode, alarms, reached, version, frames, framed, held, onOpen, onShow, onMargin, onReopen, onSeen, onChanged }: Props) {
  const [view, setView] = useState<NotificationsView>({ etoro: [], fills: [], corporate: [], problem: null, read: [], unread: [], seen: 0 });
  const [kind, setKind] = useState<Kind | 'all'>('all');

  const [settings, setSettings] = useState<NoticeSettings>(() => parseNoticeSettings(null));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [place, setPlace] = useState<Place | null>(null);
  useEffect(() => {
    setSettings(parseNoticeSettings(localStorage.getItem(NOTICE_SETTINGS_KEY)));
    try { setPlace(JSON.parse(localStorage.getItem(PLACE_KEY) ?? 'null')); } catch { /* the middle */ }
  }, []);
  const changeSettings = (next: NoticeSettings) => { setSettings(next); localStorage.setItem(NOTICE_SETTINGS_KEY, JSON.stringify(next)); };
  const movePopup = (next: Place | null) => {
    setPlace(next);
    if (next) localStorage.setItem(PLACE_KEY, JSON.stringify(next));
    else localStorage.removeItem(PLACE_KEY);
  };
  const popup = useRef<HTMLDivElement>(null);
  /** The moved popup is kept whole in the window, also when that gets smaller or the popup larger */
  const settle = () => {
    const el = popup.current;
    if (!el) return;
    if (!place) { el.style.left = el.style.top = el.style.transform = ''; return; }
    el.style.transform = 'none';
    el.style.left = `${Math.max(0, Math.min(place.x, window.innerWidth - el.offsetWidth))}px`;
    el.style.top = `${Math.max(0, Math.min(place.y, window.innerHeight - el.offsetHeight))}px`;
  };
  useLayoutEffect(settle);
  useEffect(() => {
    window.addEventListener('resize', settle);
    return () => window.removeEventListener('resize', settle);
  });
  const drag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest('button')) return;
    e.preventDefault();
    const bar = e.currentTarget;
    const { left, top, width, height } = popup.current!.getBoundingClientRect();
    const [dx, dy] = [e.clientX - left, e.clientY - top];
    let at: Place | null = null;
    const move = (m: PointerEvent) => {
      at = { x: Math.max(0, Math.min(m.clientX - dx, window.innerWidth - width)), y: Math.max(0, Math.min(m.clientY - dy, window.innerHeight - height)) };
      setPlace(at);
    };
    const up = () => {
      bar.removeEventListener('pointermove', move);
      bar.removeEventListener('pointerup', up);
      bar.removeEventListener('pointercancel', up);
      if (at) movePopup(at);
    };
    bar.setPointerCapture(e.pointerId);
    bar.addEventListener('pointermove', move);
    bar.addEventListener('pointerup', up);
    bar.addEventListener('pointercancel', up);
  };

  usePoll(async () => {
    try {
      const next = await api<NotificationsView>('GET', '/notifications');
      // Drawings and alarms that moved with a split are reloaded once
      const told = new Set<string>(JSON.parse(localStorage.getItem(TOLD_KEY) ?? '[]'));
      const fresh = next.corporate.filter((e) => !told.has(e.id));
      if (fresh.length) {
        localStorage.setItem(TOLD_KEY, JSON.stringify([...new Set([...told, ...next.corporate.map((e) => e.id)])].slice(-2000)));
        if (fresh.some((e) => e.undo || e.kind === 'renamed')) onChanged();
      }
      setView((old) => {
        const merged = { ...next, seen: Math.max(next.seen, old.seen) };
        return JSON.stringify(old) === JSON.stringify(merged) ? old : merged;
      });
    } catch { /* the alarms report a missing service */ }
  }, 15_000, `${mode}|${version}`);

  const items = useMemo(() => {
    const [read, unread] = [new Set(view.read), new Set(view.unread)];
    const all: Omit<Item, 'read'>[] = [];
    for (const n of view.etoro) {
      const common = { id: `etoro:${n.id}`, text: shownTicker(n.text), time: n.time, symbol: n.symbol, link: n.link };
      if (n.type === 'PriceAlert') { all.push({ ...common, kind: 'alert', type: 'priceAlert', tone: 'alert', label: 'eToro alert', margin: true }); continue; }
      const cause = /stop ?loss/i.test(n.type) ? 'stopLoss' : /take ?profit/i.test(n.type) ? 'takeProfit' : undefined;
      all.push({ ...common, kind: 'etoro', type: cause ?? 'etoro', tone: cause === 'stopLoss' ? 'sl' : cause === 'takeProfit' ? 'tp' : 'info', label: words(n.type) || 'eToro', reopen: cause });
    }
    // Only fills of limit orders: a market order is filled at once, which is no news (the user's wish, 2026-12-19)
    for (const f of view.fills.filter((x) => x.limit)) {
      all.push({
        id: `fill:${f.positionId}`, kind: 'fill', type: 'fill', tone: 'info', time: f.time, symbol: f.symbol,
        text: `${f.side === 'buy' ? 'Bought' : 'Shorted'} ${shownTicker(f.symbol)} at ${formatPrice(f.rate)}`, label: `Limit order filled, ${dollars(f.amount)}`,
      });
    }
    for (const a of alarms) {
      if (a.triggered) all.push({ id: `alarm:${a.id}:${a.triggered}`, kind: 'alert', type: 'alarm', tone: 'alert', text: `${shownTicker(a.symbol)} reached ${a.price === undefined ? a.price : priceText(a.price)}`, label: a.missed ? `Alarm: ${reachedWhen({ triggered: a.triggered, missed: a.missed })}` : 'Alarm', time: a.triggered, symbol: a.symbol, margin: true });
    }
    for (const e of view.corporate) {
      const near = e.kind === 'near' ? nearTarget(e) : undefined;
      all.push({
        id: `company:${e.id}`, type: e.kind === 'near' || e.kind === 'expiry' || e.kind === 'waiting' ? e.kind : 'company',
        frames: e.kind === 'near' ? noticeFrameKeys(mode, e) : undefined, kind: e.kind === 'near' ? 'alert' : 'company', tone: e.kind === 'near' ? 'alert' : 'info', text: shownTicker(e.text), label: EVENTS[e.kind],
        time: e.time, symbol: e.symbol, url: e.url, undo: e.undo && e.id, near, margin: near?.kind === 'position',
      });
    }
    const readOnEtoro = new Set(view.etoro.filter((n) => n.read).map((n) => `etoro:${n.id}`));
    return all.map((i): Item => ({ ...i, read: !unread.has(i.id) && (read.has(i.id) || readOnEtoro.has(i.id)) })).sort((a, b) => b.time - a.time);
  }, [view, alarms, mode]);

  /** Reading the notification of an alarm or eToro alert confirms it, so it stops being in the page's title */
  const reachedOf = (id: string) => reached.find((r) => (r.etoro ? `etoro:${r.id}` : `alarm:${r.id}:${r.triggered}`) === id);
  const markRead = (ids: string[], read = true) => {
    if (!ids.length) return;
    const gone = new Set(ids);
    setView((v) => ({
      ...v,
      read: read ? [...ids, ...v.read] : v.read.filter((id) => !gone.has(id)),
      unread: read ? v.unread.filter((id) => !gone.has(id)) : [...ids, ...v.unread],
    }));
    api('POST', '/notifications/read', { ids, read }).catch(() => { /* shown as before again at the next look */ });
    if (read) for (const id of ids) { const r = reachedOf(id); if (r) onSeen(r); }
  };
  /** Like eToro's and Facebook's: the badge counts what came since the list was last opened; those stay unread */
  const markSeen = () => {
    const time = Math.max(Date.now(), ...items.map((i) => i.time));
    setView((v) => ({ ...v, seen: time }));
    api('POST', '/notifications/seen', { time }).catch(() => { /* counted again at the next look */ });
  };

  const putBack = async (i: Item) => {
    try { await api('POST', '/corporate/undo', { id: i.undo }); } catch { return; }
    setView((v) => ({ ...v, corporate: v.corporate.map((e) => (e.id === i.undo ? { ...e, undo: undefined } : e)) }));
    onChanged();
  };

  const listed = items.filter((i) => isListed(settings, i.type));
  const unread = listed.filter((i) => !i.read);
  const since = Math.max(view.seen, Date.now() - NEW_FOR_MS);
  const fresh = unread.filter((i) => i.time > since);
  const tone = TONES.find((t) => fresh.some((i) => i.tone === t));
  const popped = fresh.filter((i) => popsUp(settings, i.type));
  const inKind = listed.filter((i) => kind === 'all' || i.kind === kind);
  const shown = inKind.slice(0, MAX_SHOWN);
  const unreadHere = inKind.filter((i) => !i.read);
  const kinds = KINDS.filter(([k]) => k !== 'etoro' || mode !== 'sim');
  const count = (k: Kind | 'all') => unread.filter((i) => k === 'all' || i.kind === k).length;

  /** A link that opens a window: the list closes, or it would cover it */
  const closing = (act: () => void) => (e: React.MouseEvent) => { e.currentTarget.closest('details')?.removeAttribute('open'); act(); };
  /** "Hide frame" for the levels of a near notification that still have frames; "Show frame" once all are hidden */
  const frameLink = (i: Item) => {
    const keys = (i.frames ?? []).filter((k) => framed.has(k));
    if (!keys.length) return null;
    const left = keys.filter((k) => !Object.hasOwn(frames.hidden, k));
    const several = keys.length > 1 ? 's' : '';
    return (
      <> · <button className="plain link" title={left.length ? `Hides the frame${several} around the level${several} in the watchlist and the tables below` : `Shows the frame${several} again`}
        onClick={() => frames.onHide(left.length ? left : keys, left.length > 0)}>{left.length ? 'Hide' : 'Show'} frame{several}</button></>
    );
  };
  const openSettings = closing(() => setSettingsOpen(true));
  const gear = <button className="plain gear" aria-label="Notification settings" title="Notification settings" onClick={openSettings}>⚙</button>;
  /** What an item says and links to, in the list and in the popup */
  const body = (i: Item) => {
    const open = () => {
      markRead(i.read ? [] : [i.id]);
      if (i.near) onShow(i.symbol!, i.near);
      else onOpen(i.symbol!);
    };
    return (
      <>
        <div className="line">
          {i.symbol
            ? <button className="plain" title={i.near ? `Open the chart of ${shownTicker(i.symbol)} and show the ${i.near.kind === 'waiting' ? 'waiting order' : i.near.kind} in the panel below` : `Open the chart of ${shownTicker(i.symbol)}`} onClick={open}><Logo symbol={i.symbol} />{i.text}</button>
            : <span>{i.text}</span>}
          {i.read
            ? <button className="plain mark" aria-label={`Mark as unread: ${i.text}`} title="Mark as unread" onClick={() => markRead([i.id], false)}>✓</button>
            : <button className="plain mark" aria-label={`Mark as read: ${i.text}`} title="Mark as read" onClick={() => markRead([i.id])}>●</button>}
        </div>
        <span className="muted">
          {i.label} · {alarmTime(i.time)}
          {frameLink(i)}
          {i.margin && i.symbol && held.has(assetOf(i.symbol)) && <> · <button className="plain link" onClick={closing(() => onMargin(i.symbol!))}>Change margin</button></>}
          {i.reopen && i.symbol && <> · <button className="plain link" title="Opens an order for as many units as were closed" onClick={closing(() => onReopen(i.symbol!, i.time, i.reopen!))}>Reopen</button></>}
          {i.link?.startsWith('/') && <> · <a href={`https://www.etoro.com${i.link}`} target="_blank" rel="noopener noreferrer" onClick={() => markRead(i.read ? [] : [i.id])}>eToro ↗</a></>}
          {i.url && <> · <a href={i.url} target="_blank" rel="noopener noreferrer" onClick={() => markRead(i.read ? [] : [i.id])}>Document ↗</a></>}
          {i.undo && <> · <button className="plain link" title="Puts your drawings, alarms and waiting orders back to the old prices" onClick={() => putBack(i)}>Put back</button></>}
        </span>
      </>
    );
  };

  return (
    <>
      <Menu className={`notifications tone-${tone ?? 'info'}`} right label={fresh.length ? `Notifications, ${fresh.length} new, ${unread.length} unread` : unread.length ? `Notifications, ${unread.length} unread` : 'Notifications'}
        title="Notifications from eToro, filled limit orders, alerts, and splits, mergers and the like" onToggle={markSeen}
        name={<><svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" aria-hidden="true"><path d="M4 11V7a4 4 0 0 1 8 0v4l1.5 1.5h-11zM6.5 14a1.5 1.5 0 0 0 3 0" /></svg>{fresh.length > 0 && <span className="badge">{fresh.length > 99 ? '99+' : fresh.length}</span>}</>}>
        <div className="notifications-head">
          <div className="set" role="group" aria-label="Show">
            {kinds.map(([k, name]) => <button key={k} className="tab" aria-pressed={kind === k} onClick={() => setKind(k)}>{name}{count(k) ? ` (${count(k)})` : ''}</button>)}
          </div>
          <button className="plain" disabled={!unreadHere.length} title="Only in this app: eToro keeps its own marks" onClick={() => markRead(unreadHere.map((i) => i.id))}>Mark all as read</button>
          {gear}
        </div>
        <ul>
          {shown.map((i) => <li key={i.id} className={`tone-${i.tone} ${i.read ? '' : 'new'}`}>{body(i)}</li>)}
        </ul>
        {!shown.length && <p className="muted">{kind === 'fill' ? 'No filled limit orders yet. They show here once their position appears.' : 'Nothing yet.'}</p>}
        {view.problem && kind !== 'fill' && mode !== 'sim' && (
          <p className="problem">eToro&apos;s notifications can&apos;t be read at the moment. {view.problem}{/permission/i.test(view.problem) ? '. The key needs the permission "Notifications: Read".' : ''}<RequestLogLink text={view.problem} /></p>
        )}
      </Menu>
      {popped.length > 0 && (
        <div ref={popup} className="alerts notices" role="alert" aria-label="New notifications">
          <div className="notices-head" title="Drag to move. Double-click to put it back in the middle." onPointerDown={drag} onDoubleClick={(e) => { if (!(e.target as Element).closest('button')) movePopup(null); }}>
            <b>New notifications</b>
          </div>
          <ul>{popped.map((i) => <li key={i.id} className={`tone-${i.tone} new`}>{body(i)}</li>)}</ul>
          <div className="notices-foot">
            <button onClick={() => markRead(popped.map((i) => i.id))}>Mark all as read</button>
            <button title="They stay unread in the notifications menu" onClick={markSeen}>Close</button>
            <button aria-label="Notification settings" title="Notification settings" onClick={() => setSettingsOpen(true)}>⚙</button>
          </div>
        </div>
      )}
      {settingsOpen && <NoticeSettingsDialog settings={settings} onChange={changeSettings} onResetPlace={place ? () => movePopup(null) : undefined} onClose={() => setSettingsOpen(false)} />}
    </>
  );
}
