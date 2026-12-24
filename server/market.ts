import { asFeature } from './requestLog';
import { assetOf } from '../shared/assets';
import { hasStopped, isEconomic, isPublished, sourceOf } from '../shared/external';
import { MAX_TICKERS, parseFormula, replaceTickers, type Formula } from '../shared/formula';
import { renamed, shownTicker } from '../shared/names';
import { INTERVALS, type BaseInterval, type Candle, type ChangePeriod, type Instrument, type Interval, type MarketQuote, type PeriodStart, type SearchResult } from '../shared/types';
import { repairedSlips } from '../shared/columns';
import { PERIOD_KEYS } from '../shared/watchlist';
import { BrokerError, type Broker } from './broker';
import { fromMonths, loadCandles, weekOf } from './candles';
import { dayView, type Closings } from './closings';
import type { External } from './external';
import { calculated, figures } from './fred';
import type { Periods } from './periods';

/** Formulas are kept like instruments, with this id. The broker doesn't know them, so they can't be traded. */
export const FORMULA_ID = 0;

/** Six digits are plenty for a chart, and keep the price scale short */
const round = (n: number) => Number(n.toPrecision(6));

/** What can be a whole ticker, without an ending */
const PLAIN = /^[A-Z0-9]{1,6}$/;
/** How long a typed ticker's lookup is kept: the ticker window asks at each pause in typing, and eToro limits the requests */
const NAMESAKES_KEPT = 10 * 60_000;

/** Prices of the broker's instruments, and of formulas worked out from them */
export class Market {
  private parts = new Map<string, Instrument>();
  /** Lookups for prices that failed, with when to try again: prices are asked for all the time, and eToro limits the number of requests */
  private failed = new Map<string, number>();
  private typed = new Map<string, { until: number; value: SearchResult[] }>();
  /** Set where the watchlist's changes of weeks, months and years and the colours of the bars are wanted */
  periods?: Periods;

  constructor(private broker: Broker, private known: () => Instrument[], private closings?: Closings, private bars: { candles(i: Instrument, interval: BaseInterval, count: number): Promise<Candle[]> } = broker, private external?: External) {}

  /** Whether its prices come from outside eToro, even if eToro lists it too */
  private outside = (symbol: string) => !!this.external && sourceOf(symbol) !== null;
  private source: Pick<Broker, 'candles'> = {
    candles: (i, interval, count) => (this.outside(i.symbol) ? this.external! : this.bars).candles(i, interval, count),
  };

  private async ticker(symbol: string): Promise<Instrument> {
    const found = this.parts.get(symbol) ?? this.known().find((i) => i.id !== FORMULA_ID && i.symbol.toUpperCase() === symbol.toUpperCase()) ?? await (this.outside(symbol) ? this.external! : this.broker).findInstrument(symbol);
    if (!found) throw new BrokerError(`No instrument found for "${symbol}". Use its exact eToro symbol.`, 404);
    this.parts.set(symbol, found);
    return found;
  }
  private tickers = (f: Formula) => Promise.all(f.symbols.map((s) => this.ticker(s)));

  private async patientTickers(f: Formula): Promise<Instrument[] | null> {
    if ((this.failed.get(f.text) ?? 0) > Date.now()) return null;
    try { return await this.tickers(f); } catch {
      this.failed.set(f.text, Date.now() + 20_000 + Math.random() * 20_000);
      return null;
    }
  }

  /** Whose daily bars the watchlist needs, in its order: of a formula those of its tickers. Economic data show only Last. */
  barsWanted(instruments: Instrument[]): Instrument[] {
    const all = instruments.flatMap((i) => {
      if (isEconomic(i.symbol)) return [];
      if (i.id !== FORMULA_ID) return [i];
      return parseFormula(i.symbol)?.symbols.flatMap((s) => this.parts.get(s) ?? []) ?? [];
    });
    return [...new Map(all.map((i) => [i.symbol, i])).values()];
  }

  async find(symbol: string): Promise<Instrument> {
    const listed = this.known().find((i) => i.symbol === symbol);
    if (listed) return listed;
    // Exactly that one, such as TSLA.24-7 for a position in it
    if (assetOf(symbol) !== symbol) return this.ticker(symbol);
    // Such as WIG-BANKI.WA, which isn't a subtraction
    const outside = this.outside(symbol) ? await this.external!.findInstrument(symbol) : null;
    if (outside) return outside;
    const formula = parseFormula(symbol);
    if (!formula) return this.ticker(symbol);
    // Some tickers contain a hyphen
    const single = /[+*/()\s]/.test(symbol) ? null : await this.broker.findInstrument(symbol);
    if (single) return single;
    if (formula.symbols.length > MAX_TICKERS) throw new BrokerError(`A formula can have up to ${MAX_TICKERS} different tickers.`, 400);
    const parts = await this.tickers(formula);
    return { id: FORMULA_ID, symbol: formula.text, name: replaceTickers(formula, (s) => parts[formula.symbols.indexOf(s)].name, ' ') };
  }

  /** The indices that have other names here come first: eToro doesn't find NDQ, and SPX is a coin there */
  private async withRenamed(search: Promise<SearchResult[]>, text: string): Promise<SearchResult[]> {
    const [found, own] = await Promise.all([search, Promise.all(renamed(text).map((s) => this.ticker(s).catch(() => null)))]);
    const first = own.flatMap((i): SearchResult[] => (i ? [found.find((r) => r.symbol === i.symbol) ?? { ...i, type: i.symbol === 'SPX' ? 'Crypto' : /\.FUT$|^NATGAS$/i.test(i.symbol) ? 'Commodity' : 'Indices' }] : []));
    return [...first, ...found.filter((r) => !first.some((f) => f.symbol === r.symbol))];
  }

  /** The ticker typed, and the share X.US if X is also something else (T is a coin). Of two, the one that still has prices is first. */
  private async namesakes(text: string): Promise<SearchResult[]> {
    const kept = this.typed.get(text);
    if (kept && kept.until > Date.now()) return kept.value;
    try {
      const names = [text, `${text}.US`];
      const found = await this.broker.findMany(names);
      // eToro lists some twice: the first one that has prices
      const value = names.flatMap((s) => found.find((r) => r.symbol.toUpperCase() === s) ?? []);
      if (value.length === 2) {
        const quotes = await this.broker.quotes(value);
        const stopped = value.map((r) => hasStopped(quotes.find((q) => q.symbol === r.symbol)?.time));
        if (stopped[0] && !stopped[1]) value.reverse();
      }
      this.typed.set(text, { until: Date.now() + NAMESAKES_KEPT, value });
      return value;
    } catch { return []; } // the search's own results still help
  }

  /** eToro's search leaves out some tickers that are typed in full (T, SI, G.US). Looked up only where it may have, as each is a request. */
  private async withTyped(search: Promise<SearchResult[]>, text: string): Promise<SearchResult[]> {
    const found = await search;
    if (!PLAIN.test(text) || this.outside(text)) return found;
    const has = (s: string) => found.find((r) => r.symbol.toUpperCase() === s);
    const own = has(text);
    if (own && own.type !== 'Crypto' && !has(`${text}.US`)) return found;
    const first = (await this.namesakes(text)).map((r) => found.find((x) => x.symbol === r.symbol) ?? r);
    return [...first, ...found.filter((r) => !first.some((f) => f.symbol === r.symbol))];
  }

  /** MSTR.RTH is found as MSTR */
  private async withAssets(search: Promise<SearchResult[]>): Promise<SearchResult[]> {
    const found = await search;
    const all = await Promise.all(found.map(async (r): Promise<SearchResult[]> => {
      const asset = assetOf(r.symbol);
      if (asset === r.symbol) return [r];
      const own = found.find((x) => x.symbol === asset) ?? await this.ticker(asset).catch(() => null);
      return [own ? { ...own, type: r.type } : r];
    }));
    const symbols = new Set<string>();
    return all.flat().filter((r) => !symbols.has(r.symbol) && symbols.add(r.symbol));
  }

  /** eToro's search, and tickers from elsewhere: those known by name, and any other that is typed in full */
  async search(q: string): Promise<SearchResult[]> {
    const text = assetOf(q.trim().toUpperCase());
    const etoro = this.withRenamed(this.withTyped(this.withAssets(this.broker.search(text === q.trim().toUpperCase() ? q : text)), text), text);
    if (!this.external || !text) return etoro;
    etoro.catch(() => {});
    const known = this.known().filter((i) => i.id !== FORMULA_ID && this.outside(i.symbol));
    const all = [...known, ...this.external.catalog().filter((c) => !known.some((i) => i.symbol === c.symbol))];
    const hits = all.filter((i) => i.symbol.startsWith(text) || shownTicker(i.symbol).startsWith(text) || (text.length > 2 && i.name.toUpperCase().includes(text)));
    // Not for formulas, or for endings of other markets
    const warsaw = /^[A-Z0-9][A-Z0-9 -]*(\.(WA?)?)?$/.test(text) ? await this.external.warsaw(text).catch(() => []) : [];
    hits.push(...warsaw.filter((w) => !hits.some((h) => h.symbol === w.symbol)));
    if (this.outside(text) && !hits.some((i) => i.symbol === text)) {
      const found = await this.external.findInstrument(text).catch(() => null);
      if (found) hits.unshift(found);
    }
    const results = hits.slice(0, 20).map((i): SearchResult => ({ ...i, type: sourceOf(i.symbol)! }));
    // Enter opens the first one
    const found = await etoro;
    // MRB is MRB.WA where eToro has no MRB
    const exact = (r: SearchResult) => r.symbol === text || (r.symbol === `${text}.WA` && !found.some((f) => f.symbol.toUpperCase() === text));
    // eToro still lists some Warsaw shares, with old prices
    return [...results.filter(exact), ...found.filter((f) => !results.some((r) => r.symbol === f.symbol)), ...results.filter((r) => !exact(r))];
  }

  async quotes(instruments: Instrument[]): Promise<MarketQuote[]> {
    // A ticker that can't be found must not stop the other prices
    const formulas = (await Promise.all(instruments.filter((i) => i.id === FORMULA_ID).map(async (i) => {
      const formula = parseFormula(i.symbol)!;
      return { symbol: i.symbol, formula, parts: await this.patientTickers(formula) };
    })));
    const plain = instruments.filter((i) => i.id !== FORMULA_ID);
    const tickers = [...formulas.flatMap((f) => f.parts ?? []), ...plain];
    const all = new Map(tickers.filter((i) => !this.outside(i.symbol)).map((i) => [i.id, i]));
    const others = new Map((this.external?.quotes([...new Set(tickers.map((i) => i.symbol).filter(this.outside))]) ?? []).map((q) => [q.symbol, q]));
    void asFeature('closing prices', () => this.closings?.refresh());
    const now = Date.now();
    const bySymbol = new Map([...await this.broker.quotes([...all.values()]), ...[...others.values()].map(({ previous: _, ...q }) => q)].map((q) => [q.symbol, q]));
    const byName = new Map([...all.values()].map((i) => [i.symbol, i]));
    const anyName = new Map(tickers.map((i) => [i.symbol, i]));
    const starts = (symbol: string, time: string, previous: number | null) => {
      const i = anyName.get(symbol);
      return this.periods && i ? { periods: this.periods.of(i, time, previous, now, bySymbol.get(symbol)?.bid) } : {};
    };
    const view = (symbol: string) => {
      const other = others.get(symbol);
      if (other) return { last: other.bid, previous: other.previous, ext: null, dayStart: null, ...starts(symbol, other.time, other.previous) };
      const [i, q] = [byName.get(symbol)!, bySymbol.get(symbol)!];
      const closing = this.closings?.get(i);
      const day = dayView(i.market ?? 'always', q.bid, q.time, closing, now);
      return { ...day, dayStart: closing ? { price: closing.price, date: closing.date } : null, ...starts(symbol, q.time, day.previous) };
    };
    const change = (last: number, previous: number | null) => (previous ? ((last - previous) / Math.abs(previous)) * 100 : null);
    return [
      ...plain.flatMap((i): MarketQuote[] => {
        const q = bySymbol.get(i.symbol);
        if (!q) return [];
        const { previous, ...v } = view(i.symbol);
        return [{ ...q, ...v, change: change(v.last, previous) }];
      }),
      ...formulas.flatMap(({ symbol, formula, parts }): MarketQuote[] => {
        const quotes = parts?.flatMap((p) => bySymbol.get(p.symbol) ?? []) ?? [];
        const value = quotes.length === formula.symbols.length ? round(formula.run(quotes.map((q) => q.bid))) : NaN;
        // The chart is made of bid prices too. Nobody buys or sells a formula, so it has no separate ask.
        if (!Number.isFinite(value)) return [];
        this.formulaPrices.set(symbol, { at: now, bid: value });
        const views = parts!.map((p) => view(p.symbol));
        const last = round(formula.run(views.map((v) => v.last)));
        const previous = views.every((v) => v.previous) ? formula.run(views.map((v) => v.previous!)) : null;
        return [{
          symbol, bid: value, ask: value, time: quotes.map((q) => q.time).sort()[0], delayed: quotes.some((q) => q.delayed),
          last, change: change(last, previous), ext: views.some((v) => v.ext !== null) ? change(value, last) : null, dayStart: null,
          ...(this.periods ? { periods: combinedStarts(formula, views) } : {}),
        }];
      }),
    ];
  }

  private histories = new Map<string, { count: number; until: number; used: number; value: Promise<Candle[]> }>();
  private formulaPrices = new Map<string, { at: number; bid: number }>();

  async candles(instrument: Instrument, interval: Interval, count: number): Promise<Candle[]> {
    if (this.external && isPublished(instrument.symbol)) {
      const formula = instrument.id === FORMULA_ID ? parseFormula(instrument.symbol)! : null;
      const lists = await Promise.all((formula?.symbols ?? [instrument.symbol]).map((s) => this.external!.figures(s)));
      const points = formula ? calculated(lists, formula.run) : lists[0];
      return loadCandles({ candles: async (_, base, n) => figures(points, base).slice(-n) }, instrument, interval, count);
    }
    if (instrument.id !== FORMULA_ID) {
      return this.repaired(instrument, interval, await loadCandles(this.source, instrument, interval, count));
    }
    return this.formulaBars(parseFormula(instrument.symbol)!, instrument, interval, count);
  }

  /**
   * The page asks every few seconds, and reading a formula's bars is a few requests for each of its tickers. So its history is kept,
   * and only the newest bar follows the price, which is one request for all of them together.
   */
  private async formulaBars(formula: Formula, instrument: Instrument, interval: Interval, count: number): Promise<Candle[]> {
    const [key, now] = [`${instrument.symbol}|${interval}`, Date.now()];
    for (const [k, c] of this.histories) if (now - c.used > HISTORY_KEPT) this.histories.delete(k);
    let entry = this.histories.get(key);
    if (!entry || entry.until <= now || entry.count < count) {
      const size = Math.max(count, entry?.count ?? 0);
      const made = { count: size, until: Infinity, used: now, value: this.combinedCandles(formula, instrument, interval, size) };
      this.histories.set(key, made);
      made.value.then((bars) => { made.until = nextRead(bars.at(-1), interval, Date.now()); }, () => this.histories.delete(key));
      entry = made;
    }
    entry.used = now;
    const bars = await entry.value;
    const last = bars.at(-1);
    // Only a bar that is still running: while a market is closed, the newest one that all tickers have is a finished one
    if (last && now / 1000 < last.time + INTERVALS[interval].seconds) {
      const price = await this.formulaPrice(instrument);
      if (price !== undefined) bars[bars.length - 1] = { ...last, close: price, high: Math.max(last.high, price), low: Math.min(last.low, price) };
    }
    return bars.slice(-count);
  }

  /** The page asks for the open ticker's price anyway: that answer is used where it is new enough */
  private async formulaPrice(instrument: Instrument): Promise<number | undefined> {
    const seen = this.formulaPrices.get(instrument.symbol);
    if (seen && Date.now() - seen.at < PRICE_NEW) return seen.bid;
    const [quote] = await this.quotes([instrument]).catch(() => []);
    return quote?.bid;
  }

  /** eToro's days and longer have single bars adjusted wrongly for a split (NVDA's week of 27 May 2024) */
  private repaired(instrument: Instrument, interval: Interval, bars: Candle[]) {
    return instrument.id > 0 && INTERVALS[interval].seconds >= 86_400 ? repairedSlips(bars) : bars;
  }

  private async combinedCandles(formula: Formula, instrument: Instrument, interval: Interval, count: number): Promise<Candle[]> {
    const parts = await this.tickers(formula);
    const combined = async (i: Interval, n: number) => {
      // While one market is closed, the newest bars of another have no partner
      // Each ticker's bars are repaired like its own chart's, or one bad bar gives the formula a false all-time high
      const lists = await Promise.all(parts.map(async (p) => this.repaired(p, i, await loadCandles(this.source, p, i, Math.min(1000, Math.max(100, n * 5))))));
      return combine(formula, lists, i).slice(-n);
    };
    // Days are paired differently for markets that are open at weekends, so pair the finished days
    if (interval === 'TwoDays') return loadCandles({ candles: (_, base, n) => combined(base, n) }, instrument, interval, count);
    // Calculated from the extremes of a whole year, highs and lows would be far off those of the months
    if (interval === 'ThreeMonths' || interval === 'TwelveMonths') return fromMonths(await combined('OneMonth', 1000), interval).slice(-count);
    return combined(interval, count);
  }
}

/** A formula's history is forgotten after this long without a look, and a price for its running bar may be this old */
const HISTORY_KEPT = 5 * 60_000;
const PRICE_NEW = 10_000;

/**
 * When a formula's history is read again: only for a new bar, as finished ones don't change. eToro's days begin in the evening
 * before their date (17:00 in New York), hence the lead. Where the bar isn't there yet (a market opens later, or is closed),
 * it is asked for again after a while.
 */
function nextRead(last: Candle | undefined, interval: Interval, now: number): number {
  if (!last) return now + 60_000;
  const seconds = INTERVALS[interval].seconds;
  const daily = seconds >= 86_400;
  const start = (last.time + seconds - (daily ? 3 * 3600 : 0)) * 1000;
  if (now < start) return start;
  return now + (now - start < 120_000 ? 20_000 : daily ? 15 * 60_000 : Math.min(5 * 60_000, seconds * 1000));
}

/** A formula's period begins with the formula of its tickers' beginnings, as its bars do */
function combinedStarts(formula: Formula, views: { periods?: Partial<Record<ChangePeriod, PeriodStart>> }[]) {
  const out: Partial<Record<ChangePeriod, PeriodStart>> = {};
  for (const p of PERIOD_KEYS) {
    const of = (what: keyof PeriodStart) => {
      const values = views.map((v) => v.periods?.[p]?.[what] ?? null);
      const n = values.every((v) => v !== null) ? formula.run(values as number[]) : NaN;
      return Number.isFinite(n) ? round(n) : null;
    };
    out[p] = { before: of('before'), open: of('open'), barBefore: of('barBefore') };
  }
  return out;
}

/**
 * Calculates each bar from the bars of the same time, like TradingView does; times that a ticker has no bar for are left out.
 * Highs and lows are approximate: the tickers rarely reach theirs at the same moment.
 */
function combine(formula: Formula, lists: Candle[][], interval: Interval): Candle[] {
  // Weeks of different markets can start at different hours
  const key = (c: Candle) => (interval === 'OneWeek' ? weekOf(c.time) : interval === 'TwoWeeks' ? Math.floor(weekOf(c.time) / 2) : c.time);
  const others = lists.slice(1).map((l) => new Map(l.map((c) => [key(c), c])));
  return lists[0].flatMap((first) => {
    const bars = [first, ...others.flatMap((o) => o.get(key(first)) ?? [])];
    if (bars.length < lists.length) return [];
    const [open, high, low, close] = (['open', 'high', 'low', 'close'] as const).map((k) => round(formula.run(bars.map((b) => b[k]))));
    const all = [open, high, low, close];
    return all.every(Number.isFinite) ? [{ time: first.time, open, high: Math.max(...all), low: Math.min(...all), close }] : [];
  });
}
