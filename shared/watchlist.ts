// What the watchlist works out from its entries: subitems, the change of a period, positions, and moving to other sections.
import { assetOf } from './assets';
import { bold } from './hints';
import { parseFormula } from './formula';
import { candleTone } from './indicators';
import { shownTicker } from './names';
import { guessTvSymbol, sameTicker } from './tradingview';
import { areaOf, candidates, entryKey, withTickerBelow } from './tvWatchlist';
import type { ChangePeriod, ListItem, MarketQuote, PendingOrder, Position } from './types';

const DAY = 86_400_000;
const WEEK_DAYS = 7;

/** label = on its button, name = in the hint. A period is that of the chart's bar, not so many days back. */
export const CHANGE_PERIODS: Record<ChangePeriod, { label: string; name: string }> = {
  D: { label: '1D', name: "since the previous day's close" },
  W: { label: '1W', name: "this week: since the last week's close" },
  M: { label: '1M', name: "this month: since the last month's close" },
  Y: { label: '1Y', name: "this year: since the last year's close" },
};
export const PERIOD_KEYS = Object.keys(CHANGE_PERIODS) as ChangePeriod[];

/** Days since 1970 of a date like 2026-12-15 */
export const dayNumber = (date: string) => Math.floor(Date.parse(`${date.slice(0, 10)}T00:00:00Z`) / DAY);
/** The same for all days in one period. Weeks begin on Monday. */
export function periodKey(day: number, period: ChangePeriod): number {
  if (period === 'D') return day;
  if (period === 'W') return Math.floor((day + 3) / WEEK_DAYS);
  const d = new Date(day * DAY);
  return period === 'Y' ? d.getUTCFullYear() : d.getUTCFullYear() * 12 + d.getUTCMonth();
}

/** The change of a period in percent, and the colour of that period's bar where it isn't just the sign's */
export function periodChange(q: MarketQuote | undefined, period: ChangePeriod): { change: number | null; bar: 'blue' | 'orange' | null } {
  if (!q) return { change: null, bar: null };
  const of = q.periods?.[period];
  const change = period === 'D' ? q.change : of?.before ? ((q.last - of.before) / Math.abs(of.before)) * 100 : null;
  if (change === null || Math.abs(change) < 0.005 || of?.open == null || of.barBefore == null) return { change, bar: null };
  const tone = candleTone({ open: of.open, close: q.last }, { close: of.barBefore });
  // Never another colour than the bar's, and none that contradicts the number's sign (the official close can differ from the bar's)
  return { change, bar: (tone === 'blue' && change > 0) || (tone === 'orange' && change < 0) ? tone : null };
}
/** Percentages in the watchlist have one decimal, rounded (the user's wish, 2026-12-18) */
export const PERCENT_DECIMALS = 1;
/** As shown, for the colour: no green or red 0.0% */
/** Tgt and ↓: whole percent and thousands as k, both cut off toward 0 to be conservative: +12% for 12.6, +9k% for 9,826 (the user's wishes, 2026-12-18) */
export function wholePercent(n: number) {
  const whole = Math.trunc(Math.abs(n));
  const text = whole >= 1000 ? `${Math.floor(whole / 1000)}k` : String(whole);
  return `${whole === 0 ? '' : n < 0 ? '−' : '+'}${text}%`;
}
export const shownPercent = (n: number) => Math.round(n * 10 ** PERCENT_DECIMALS) / 10 ** PERCENT_DECIMALS;

/** isFormula = of this app's symbols, as WIG-BANKI.WA is none. tvSymbols = those set by hand. */
export interface Known { isFormula: (symbol: string) => boolean; tvSymbols: Record<string, string> }

function belongsTo(child: ListItem, parent: ListItem, known: Known): boolean {
  const text = child.symbol ?? child.tv;
  if (!text || (child.symbol ? !known.isFormula(child.symbol) : !text.includes(':'))) return false;
  const first = parseFormula(text)?.symbols[0];
  if (!first) return false;
  const own = (parent.symbol ?? parent.tv!).toUpperCase();
  if (assetOf(first).toUpperCase() === own) return true;
  // A ticker with a hyphen looks like a subtraction
  if (own.includes('-') && text.toUpperCase().startsWith(own) && /[-+*/)\s]/.test(text[own.length] ?? '')) return true;
  if (child.symbol && parent.symbol) return false;
  // One of them is only known by its TradingView name
  if (!parent.symbol) return sameTicker(child.symbol ? guessTvSymbol(first) : first, own);
  return sameTicker(known.tvSymbols[parent.symbol] ?? guessTvSymbol(parent.symbol), first) || candidates(first).some((c) => c.symbol.toUpperCase() === own);
}

/** For each entry the ticker that it is a subitem of: calculations directly after the ticker that they begin with */
export function parentsOf(items: ListItem[], known: Known): (number | null)[] {
  let parent: number | null = null;
  return items.map((item, at) => {
    if (parent !== null && belongsTo(item, items[parent], known)) return parent;
    const text = item.symbol ?? (item.tv?.includes(':') ? item.tv : undefined);
    const single = !!text && (item.symbol ? !known.isFormula(item.symbol) : !parseFormula(text));
    parent = single ? at : null;
    return null;
  });
}
/** Where a ticker with subitems can be: its section's name and its key; a ticker is once in a section */
interface Place { key: string; parent: string; at: number; end: number; subs: ListItem[] }
function placesOf(items: ListItem[], known: Known): Place[] {
  const parents = parentsOf(items, known);
  let section = '';
  const out: Place[] = [];
  items.forEach((item, at) => {
    if (item.section !== undefined) { section = item.section; return; }
    const parent = entryKey(item);
    if (parents[at] !== null || !parent) return;
    const end = groupEnd(parents, at);
    out.push({ key: `${section}\u0000${parent}`, parent, at, end, subs: items.slice(at + 1, end) });
  });
  return out;
}
const subKeys = (subs: ListItem[]) => subs.map((s) => entryKey(s) ?? '').join('\u0000');

/**
 * Subitems belong to their ticker (the user's wish, 2026-12-19): when a list's change gives a ticker other subitems (added,
 * removed, in another order), all its other places, in this list and the others, get the same; a ticker newly put somewhere
 * without subitems gets those it has elsewhere. Folds stay as they are at each place; a subitem that its section already has
 * elsewhere isn't added there. Returns this list as it is saved and the other lists that changed.
 */
export function syncSubitems(before: ListItem[], after: ListItem[], readOthers: () => ReadonlyMap<string, ListItem[]>, known: Known): { items: ListItem[]; others: Map<string, ListItem[]> } {
  const was = new Map(placesOf(before, known).map((p) => [p.key, p]));
  const now = placesOf(after, known);
  const changed = new Map<string, ListItem[]>();
  const fresh = new Set<string>();
  for (const p of now) {
    const old = was.get(p.key);
    if (old && subKeys(old.subs) !== subKeys(p.subs) && !changed.has(p.parent)) changed.set(p.parent, p.subs);
    if (!old && !p.subs.length) fresh.add(p.parent);
  }
  if (!changed.size && !fresh.size) return { items: after, others: new Map() };
  const others = readOthers();
  // What a ticker newly put somewhere gets: its subitems at its first other place that has any
  const wanted = new Map(changed);
  if ([...fresh].some((parent) => !wanted.has(parent))) {
    const first = new Map<string, ListItem[]>();
    for (const list of [after, ...others.values()]) for (const p of placesOf(list, known)) if (p.subs.length && !first.has(p.parent)) first.set(p.parent, p.subs);
    for (const parent of fresh) if (!wanted.has(parent) && first.has(parent)) wanted.set(parent, first.get(parent)!);
  }
  const apply = (items: ListItem[], only?: (p: Place) => boolean): ListItem[] => {
    let out = items;
    // From the end, so that the places before stay where they are
    for (const p of placesOf(items, known).reverse()) {
      const subs = wanted.get(p.parent);
      if (!subs || (only && !only(p)) || subKeys(subs) === subKeys(p.subs)) continue;
      const { start, end } = areaOf(out, p.at);
      const elsewhere = new Set(out.slice(start, end).filter((_, n) => start + n <= p.at || start + n >= p.end).map((i) => entryKey(i)));
      const folds = new Map(p.subs.map((s) => [entryKey(s), s.folded]));
      const folded = p.subs.some((s) => s.folded);
      const put = subs.filter((s) => !elsewhere.has(entryKey(s))).map((s) => {
        const copy: ListItem = { ...s };
        const fold = folds.has(entryKey(s)) ? folds.get(entryKey(s)) : folded;
        if (fold) copy.folded = true; else delete copy.folded;
        return copy;
      });
      out = [...out.slice(0, p.at + 1), ...put, ...out.slice(p.end)];
    }
    return out;
  };
  // In this list: the changed tickers' other places, and the new places without subitems
  const items = apply(after, (p) => changed.has(p.parent) || (fresh.has(p.parent) && !was.has(p.key)));
  const changedOthers = new Map<string, ListItem[]>();
  for (const [id, list] of changed.size ? others : []) {
    const next = apply(list, (p) => changed.has(p.parent));
    if (next !== list) changedOthers.set(id, next);
  }
  return { items, others: changedOthers };
}

/** Behind an entry and its subitems */
export function groupEnd(parents: (number | null)[], at: number): number {
  let end = at + 1;
  while (end < parents.length && parents[end] === at) end++;
  return end;
}

/** Hides a ticker's subitems, or shows all if one of them is hidden. Each has the fold itself, so that one that comes later shows. */
export function toggleSubitems(items: ListItem[], parents: (number | null)[], at: number): ListItem[] {
  const end = groupEnd(parents, at);
  const fold = !items.slice(at + 1, end).some((i) => i.folded);
  return items.map((i, n) => (n > at && n < end ? { ...i, folded: fold } : i));
}
/** A list as it was, but folded as it is now: folding isn't undone */
export function keepFolds(items: ListItem[], now: ListItem[]): ListItem[] {
  const keys = (list: ListItem[]) => {
    let section = '';
    return list.map((i) => {
      if (i.section !== undefined) section = i.section;
      return JSON.stringify([section, i.symbol, i.tv]);
    });
  };
  const nowKeys = keys(now);
  const folds = new Map(now.map((i, n) => [nowKeys[n], i.folded]));
  const own = keys(items);
  return items.map((i, n) => (folds.has(own[n]) ? { ...i, folded: folds.get(own[n]) } : i));
}

/** A ticker added below another doesn't part it from its subitems, unless it becomes one */
export function addedBelow(items: ListItem[], symbol: string, rows: ListItem[], known: Known): ListItem[] {
  const at = items.findLastIndex((i) => rows.includes(i));
  if (at < 0 || items[at].section !== undefined || belongsTo({ symbol }, items[at], known)) return withTickerBelow(items, symbol, rows);
  return withTickerBelow(items, symbol, [items[groupEnd(parentsOf(items, known), at) - 1]]);
}

/** One on each line, with the names that the app shows; what has no price with its exchange, so that it can be found */
export function tickerText(items: ListItem[]): { text: string; count: number } {
  const all = new Set(items.flatMap((i) => (i.symbol ? shownTicker(i.symbol) : i.tv?.includes(':') ? i.tv : [])));
  return { text: [...all].join('\n'), count: all.size };
}

/**
 * Entries put at the end of a section (an index in `to`, -1 = above the first one). A ticker that is there already isn't put
 * there again; when moved it still leaves its old place. In one list, `to` is `from`.
 */
export function transfer(from: ListItem[], picks: number[], to: ListItem[], section: number, copy: boolean): { from: ListItem[]; to: ListItem[]; added: number; there: number } {
  const picked = new Set(picks.map((at) => from[at]));
  const rest = copy ? from : from.filter((i) => !picked.has(i));
  const base = from === to ? rest : to;
  const head = section < 0 ? null : to[section];
  const start = head ? base.indexOf(head) + 1 : 0;
  const next = base.findIndex((i, at) => at >= start && i.section !== undefined);
  const end = next < 0 ? base.length : next;
  const has = new Set(base.slice(start, end).flatMap((i) => entryKey(i) ?? []));
  const add: ListItem[] = [];
  let there = 0;
  for (const item of from) {
    if (!picked.has(item) || item.section !== undefined) continue;
    const key = entryKey(item);
    if (key && has.has(key)) { there++; continue; }
    if (key) has.add(key);
    add.push({ ...item });
  }
  const result = [...base.slice(0, end), ...add, ...base.slice(end)];
  return { from: from === to ? result : rest, to: result, added: add.length, there };
}

/** Of each asset: positions by their units, and the orders that wait at the broker */
export function holdings(positions: Position[], orders: PendingOrder[]): Map<string, { side: 'long' | 'short' | null; positions: number; orders: number; leveraged: boolean }> {
  const sums = new Map<string, { net: number; gross: number; positions: number; orders: number; leveraged: boolean }>();
  const sum = (symbol: string) => {
    const key = assetOf(symbol);
    if (!sums.has(key)) sums.set(key, { net: 0, gross: 0, positions: 0, orders: 0, leveraged: false });
    return sums.get(key)!;
  };
  for (const p of positions) {
    const s = sum(p.symbol);
    s.positions++;
    s.gross += p.units;
    s.net += p.side === 'buy' ? p.units : -p.units;
    if ((p.leverage ?? 1) > 1) s.leveraged = true;
  }
  for (const o of orders) sum(o.symbol).orders++;
  // As many units long as short are neither
  return new Map([...sums].map(([key, s]) => [key, { side: Math.abs(s.net) <= s.gross * 1e-6 ? null : s.net > 0 ? 'long' : 'short', positions: s.positions, orders: s.orders, leveraged: s.leveraged }]));
}

/** What a row and the ticker's button say of those */
export function holdingText(own: { side: 'long' | 'short' | null; positions: number; orders: number; leveraged: boolean } | undefined): string {
  if (!own) return '';
  const count = (n: number, what: string) => `${bold(n)} ${what}${n === 1 ? '' : 's'}`;
  return [
    own.positions ? `${own.side ? `Net ${own.side}` : 'As much long as short'}: ${count(own.positions, 'open position')}${own.leveraged ? '' : ' without leverage'}` : '',
    own.orders ? count(own.orders, 'open limit order') : '',
  ].filter(Boolean).join(', ');
}

/** at 0 = above the first section (or all of a list without any), then the sections in their order. has = the ticker is in it. */
export interface Part { at: number; name: string | null; has: boolean }
export function partsOf(items: ListItem[], symbol: string): Part[] {
  const parts: Part[] = [{ at: 0, name: null, has: false }];
  for (const i of items) {
    if (i.section !== undefined) parts.push({ at: parts.length, name: i.section, has: false });
    else if (i.symbol && assetOf(i.symbol) === symbol) parts[parts.length - 1].has = true;
  }
  return parts;
}
/**
 * A ticker put at the end of a part, or taken out of it. Without a part: put above the first section, taken out of the whole list.
 * null = that section isn't at its place anymore.
 */
export function setListed(items: ListItem[], symbol: string, part: Part | null, on: boolean): ListItem[] | null {
  const now = partsOf(items, symbol);
  if (part && (now.length <= part.at || now[part.at].name !== part.name)) return null;
  const at = part?.at ?? 0;
  if (on) {
    if (part ? now[at].has : now.some((p) => p.has)) return items;
    const end = items.flatMap((i, n) => (i.section === undefined ? [] : [n]))[at] ?? items.length;
    return [...items.slice(0, end), { symbol }, ...items.slice(end)];
  }
  let inPart = 0;
  return items.filter((i) => {
    if (i.section !== undefined) inPart++;
    return !(i.symbol && assetOf(i.symbol) === symbol && (!part || inPart === at));
  });
}
/** Where a ticker is, for its hint: a line for each section */
export function listedText(lists: { id: string; name: string }[], contents: Record<string, ListItem[]>, symbol: string): string {
  if (!lists.every((l) => Object.hasOwn(contents, l.id))) return '';
  const places = lists.flatMap((l) => partsOf(contents[l.id], symbol).filter((p) => p.has)
    .map((p) => `  ${l.name}${p.name === null ? '' : ` › ${p.name || '(no name)'}`}`));
  return places.length ? ['On watchlists:', ...places].join('\n') : 'Not on a watchlist';
}

/** The index of the section that an entry is in, -1 = none */
export const sectionAt = (items: ListItem[], at: number) => areaOf(items, at).start - 1;

const UNUSED = 7 * DAY;
/**
 * Folds the sections that were neither used nor changed for 7 days. For those without a record, the time the app began to note it counts.
 * next = when the first of those left open can be folded.
 */
export function foldUnused(items: ListItem[], uses: { since: number; sections: Record<string, { modified?: number; used?: number }> }, now: number) {
  let folded = 0;
  let next: number | null = null;
  const result = items.map((i) => {
    if (i.section === undefined || i.folded) return i;
    const own = uses.sections[i.section];
    const last = Math.max(own?.modified ?? 0, own?.used ?? 0) || uses.since;
    if (now - last >= UNUSED) { folded++; return { ...i, folded: true }; }
    next = Math.min(next ?? Infinity, last + UNUSED);
    return i;
  });
  return { items: result, folded, next: next as number | null };
}
