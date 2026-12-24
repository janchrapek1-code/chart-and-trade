import { isIndex } from '../shared/external';
import { MAX_TICKERS, parseFormula, replaceTickers } from '../shared/formula';
import { guessTvSymbol, hasTvSymbol, sameTicker } from '../shared/tradingview';
import { calculationSymbol, candidates, crossOf, flagKey, flagOf, isKind, merged, outsideSymbol, tickersOf, visible, withoutStable, type TvList } from '../shared/tvWatchlist';
import type { Flag, Instrument, ListItem, SearchResult, WatchlistImport } from '../shared/types';
import type { Broker } from './broker';
import type { External } from './external';
import { FORMULA_ID } from './market';
import type { Store } from './store';

const MAX_SYMBOL = 2000;
/** Still listed by eToro, but their prices stopped years ago. The TradingView ticker finds the one that has prices. Also a formula that would take USDT off twice. */
const DEAD: Record<string, string> = { 'PALLADIUM.spot': 'TVC:PALLADIUM', 'CCC.WA': 'GPW:CCC', '(TOTAL3.CAP-USDT.CAP)/BTC.CAP': '(CRYPTOCAP:TOTAL3-CRYPTOCAP:USDT)/CRYPTOCAP:BTC' };
/** Single tickers, also those needed to work out a pair */
const needed = (tv: string) => [...(calculationSymbol(tv) ? [tv] : []), ...tickersOf(tv), ...tickersOf(withoutStable(tv)), ...tickersOf(crossOf(tv) ?? '')];

const AVAILABLE = 'available-parts';
/** TradingView tickers with prices within formulas that have none, because another ticker is missing */
export const availableParts = (store: Pick<Store, 'setting'>): string[] => JSON.parse(store.setting(AVAILABLE) ?? '[]');

/** Brings in watchlists copied on TradingView. What eToro doesn't have stays in the list without a price. */
export class WatchlistImporter {
  /** Single tickers that were looked up; null = without prices. Kept for an hour, so that the import after a preview is quick. */
  private found = new Map<string, Instrument | null>();
  private since = 0;

  constructor(private broker: Broker, private store: Store, private external?: External) {}

  /** Returns whether everything could be asked for: what the other sources didn't answer is tried again next time */
  private async lookUp(tickers: string[]): Promise<boolean> {
    if (Date.now() - this.since > 3_600_000) { this.found.clear(); this.since = Date.now(); }
    const open = [...new Set(tickers)].filter((t) => !this.found.has(t));
    if (!open.length) return true;
    const bySymbol = new Map<string, SearchResult[]>();
    for (const r of await this.broker.findMany([...new Set(open.flatMap((t) => candidates(t).map((c) => c.symbol)))])) {
      const key = r.symbol.toUpperCase();
      bySymbol.set(key, [...(bySymbol.get(key) ?? []), r]);
    }
    let complete = true;
    for (const t of open) {
      const outside = this.external ? outsideSymbol(t) : null;
      const hit = outside && (outside.endsWith('.WA') || isIndex(outside)) ? undefined : candidates(t).flatMap((c) => bySymbol.get(c.symbol.toUpperCase())?.filter((r) => isKind(r.type, c.kind)) ?? [])[0];
      if (hit || !outside) { this.found.set(t, hit ? { id: hit.id, symbol: hit.symbol, name: hit.name, market: hit.market } : null); continue; }
      try { this.found.set(t, await this.external!.findInstrument(outside)); } catch { complete = false; }
    }
    return complete;
  }

  /** The app's instrument for a TradingView ticker or calculation */
  private resolve(original: string): Instrument | null {
    const tv = withoutStable(original);
    const direct = parseFormula(tv) && !calculationSymbol(tv) ? null : this.found.get(tv);
    if (direct) return direct;
    const formula = parseFormula(tv) ?? parseFormula(crossOf(tv) ?? '');
    if (!formula) return null;
    const parts = new Map(formula.symbols.map((s) => [s, this.found.get(s)]));
    // Each ticker must still be readable inside the calculation
    if (![...parts.values()].every((p) => p && /^[A-Z0-9._&]+$/i.test(p.symbol))) return null;
    const text = parseFormula(replaceTickers(formula, (s) => parts.get(s)!.symbol));
    if (!text || text.text.length > MAX_SYMBOL || text.symbols.length > MAX_TICKERS) return null;
    return { id: FORMULA_ID, symbol: text.text, name: replaceTickers(formula, (s) => parts.get(s)!.name, ' ') };
  }

  private remember(found: { instrument: Instrument; tv: string }[], aliases: Map<string, string>) {
    const tvSymbols = this.store.tvSymbols();
    for (const { instrument, tv } of found) {
      const { symbol } = instrument;
      this.store.addInstrument(instrument);
      // So that the TradingView link opens the same thing, unless the user has chosen something else
      const guess = guessTvSymbol(symbol);
      // BTC stays BITSTAMP:BTCUSD even if a list has the future BTC1!: its notes are found by this
      if (!tvSymbols[symbol] && !hasTvSymbol(symbol) && (!guess.includes(':') || !sameTicker(guess, tv))) this.store.setTvSymbol(symbol, tv.toUpperCase());
    }
    for (const [tv, symbol] of aliases) this.store.setTvAlias(tv, symbol);
  }

  private saveAvailable() {
    const before = new Set(availableParts(this.store));
    const parts = new Set(this.store.lists().flatMap((l) => this.store.listItems(l.id) ?? []).flatMap((i) => (i.tv && !i.symbol ? parseFormula(i.tv)?.symbols ?? [] : [])));
    this.store.saveSetting(AVAILABLE, JSON.stringify([...parts].filter((p) => (this.found.has(p) ? this.found.get(p) : before.has(p)))));
  }

  /** Looks again for what had no price when the lists were imported, replaces it, and merges duplicates. Notes and flags follow. */
  async replaceMissing(): Promise<{ replaced: Record<string, string>; merged: number; complete: boolean }> {
    const lists = this.store.lists();
    const tvOf = (i: ListItem) => (i.symbol ? DEAD[i.symbol] : i.tv?.includes(':') ? i.tv : undefined);
    const open = [...new Set(lists.flatMap((l) => this.store.listItems(l.id) ?? []).flatMap((i) => tvOf(i) ?? []))];
    const complete = await this.lookUp(open.flatMap(needed));
    const found = new Map(open.flatMap((tv) => { const i = this.resolve(tv); return i ? [[tv, i] as const] : []; }));
    const result = { replaced: Object.fromEntries([...found].map(([tv, i]) => [tv, i.symbol])), merged: 0, complete };
    this.store.transaction(() => {
      const first = new Map<string, { instrument: Instrument; tv: string }>();
      for (const [tv, instrument] of found) if (!first.has(instrument.symbol)) first.set(instrument.symbol, { instrument, tv });
      this.remember([...first.values()], new Map([...found].map(([tv, i]) => [tv, i.symbol])));
      for (const { id } of lists) {
        // Read again: the list may have been changed during the search
        const items = this.store.listItems(id) ?? [];
        const next = items.map((i) => {
          const to = found.get(tvOf(i) ?? '');
          if (!to) return i;
          this.store.moveFlag(flagKey(i), to.symbol);
          return { symbol: to.symbol };
        });
        const all = merged(next);
        result.merged += next.length - all.length;
        this.store.saveListItems(id, all);
      }
      this.saveAvailable();
    });
    return result;
  }

  /** keys = the lists to save, undefined = only say what would happen */
  async run(lists: TvList[], keys?: string[]): Promise<WatchlistImport> {
    const own = lists.filter((l) => !flagOf(l.color) || l.type !== 'colored');
    const flagged = lists.filter((l) => l.type === 'colored' && flagOf(l.color));
    await this.lookUp(lists.flatMap((l) => l.symbols.flatMap(needed)));

    const instruments = new Map<string, { instrument: Instrument; tv: string }>();
    const aliases = new Map<string, string>();
    const item = (tv: string): ListItem => {
      if (tv.startsWith('###')) return { section: visible(tv.slice(3)) };
      const found = tickersOf(tv).length ? this.resolve(tv) : null;
      // TradingView's way to write an empty row or a label
      if (!found) return { tv: tv === 'SIMULATED:EMPTY' ? '' : visible(tv.replace(/^SIMULATED:/, '')) };
      // The link to TradingView opens the first one, rather not a future
      const before = instruments.get(found.symbol);
      if (!before || (before.tv.endsWith('!') && !tv.endsWith('!'))) instruments.set(found.symbol, { instrument: found, tv });
      aliases.set(tv, found.symbol);
      return { symbol: found.symbol };
    };
    const existing = new Map(this.store.lists().flatMap((l) => (l.tvKey ? [[l.tvKey, l.id] as const] : [])));
    const ready = own.map((l) => ({ list: l, name: visible(l.name ?? '') || 'TradingView', items: merged(l.symbols.map(item)) }));
    const result: WatchlistImport = {
      lists: ready.map(({ list, name, items }) => ({
        key: list.key, name, items: items.filter((i) => i.section === undefined).length, sections: items.filter((i) => i.section !== undefined).length,
        missing: items.filter((i) => i.tv?.includes(':')).length, exists: existing.has(list.key),
      })),
      flags: flagged.reduce((n, l) => n + l.symbols.length, 0),
    };
    if (!keys) return result;

    const flags = new Map<string, Flag>();
    for (const l of flagged) for (const s of l.symbols) if (!s.startsWith('###')) flags.set(flagKey(item(s)), flagOf(l.color)!);
    const wanted = ready.filter((r) => keys.includes(r.list.key));
    const used = new Set(wanted.flatMap((r) => r.items.flatMap((i) => i.symbol ?? [])));
    this.store.transaction(() => {
      this.remember([...instruments.values()].filter((i) => used.has(i.instrument.symbol)), aliases);
      for (const { list, name, items } of wanted) {
        const id = existing.get(list.key);
        if (!id) { this.store.addList(name, items, list.key); continue; }
        const folded = new Set(this.store.listItems(id)?.flatMap((i) => (i.folded ? [i.section] : [])));
        this.store.renameList(id, name);
        this.store.saveListItems(id, items.map((i) => (i.section !== undefined && folded.has(i.section) ? { ...i, folded: true } : i)));
      }
      this.saveAvailable();
      if (flagged.length) {
        this.store.replaceTvFlags(flags);
      }
    });
    return result;
  }
}
