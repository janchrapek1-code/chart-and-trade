import { asFeature } from './requestLog';
import { builtInAsset, learnAssets, reviewedAsset, variantParts } from '../shared/assets';
import type { CorporateEvent, SearchResult } from '../shared/types';
import { BrokerError, type Broker } from './broker';
import type { Store } from './store';
import { FIRST_COIN } from './variants';

/** A request each this often: a round through eToro's 60 pages of 1000 and the lookups takes about a day (the user's wish: slowly) */
export const STEP = 20 * 60_000;
/** Variants looked up with one request, each with X and X.US: eToro takes 150 names */
const BATCH = 50;
const LOOK = 60_000;
const KEY = 'asset-check';

const STOP = new Set('INC INCORPORATED CORP CORPORATION CO COMPANY LTD LIMITED PLC HOLDINGS HOLDING GROUP CLASS THE SA NV AG RTH 24 7 EXT EXTENDED HOURS ADR COM'.split(' '));
function plainName(name: string) {
  const all = name.toUpperCase().replace(/\.COM\b/g, '').split(/[^A-Z0-9]+/).filter(Boolean);
  const kept = all.filter((w) => !STOP.has(w));
  return (kept.length ? kept : all).join('');
}
const kindOf = (type: string) => (/^(stocks?|etf)$/i.test(type) ? 'share' : type.toLowerCase());

/** id = the asset's, which stays when its ticker changes (T could become T.US). 0 = none. */
interface Decision { asset: string; id: number; unclear?: true }

/**
 * Which asset a variant belongs to, of X and X.US in `listed`. Coins and other types aren't it, for RTH and EXT only a US share
 * is, and of two the one with the same name. Never a guess: otherwise the variant stays a ticker of its own.
 */
export function decide(variant: SearchResult, listed: SearchResult[], before?: Decision): Decision {
  const symbol = variant.symbol.toUpperCase();
  const { base, label } = variantParts(symbol)!;
  const named = (s: string) => listed.find((i) => i.symbol.toUpperCase() === s);
  const reviewed = reviewedAsset(symbol);
  if (reviewed) return { asset: reviewed, id: named(reviewed)?.id ?? 0 };
  const fitting = listed.filter((i) => [base, `${base}.US`].includes(i.symbol.toUpperCase())
    && (i.id >= FIRST_COIN) === (variant.id >= FIRST_COIN) && kindOf(i.type) === kindOf(variant.type) && (label === '24/7' || i.market === 'us'));
  const of = (i: SearchResult): Decision => ({ asset: i.symbol.toUpperCase(), id: i.id });
  // What was clear stays so, also when a second share with those letters appears
  const same = before?.id ? fitting.find((i) => i.id === before.id) : undefined;
  if (same) return of(same);
  const symbols = [...new Set(fitting.map((i) => i.symbol.toUpperCase()))];
  if (symbols.length === 1) return of(fitting[0]);
  if (symbols.length) {
    const alike = [...new Set(fitting.filter((i) => plainName(i.name) === plainName(variant.name)).map((i) => i.symbol.toUpperCase()))];
    if (alike.length === 1) return of(named(alike[0])!);
  } else if (before && !before.unclear) return before; // the asset was delisted, which makes it no other one
  return { asset: symbol, id: 0, unclear: true };
}

interface Saved {
  /** eToro's token is the place in its list, so it doesn't expire. '' = from the beginning. */
  token: string;
  /** When the next request may go out */
  next: number;
  /** Found on the pages, still to be looked up */
  queue: string[];
  decided: Record<string, Decision>;
}

/**
 * Finds new variants whose letters are also something else (T is a coin, T.RTH is AT&T's), a little at a time: one request
 * every 20 minutes. One in the account is looked up within a minute.
 */
export class Clashes {
  private saved: Saved;
  /** Variants with an asset other than the built-in rule's. The page needs them too. */
  assets: Record<string, string> = {};
  private urgent = new Set<string>();
  private asked = new Set<string>();
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private store: Store, private broker: Broker, private opts: { changed?: () => void; now?: () => number } = {}) {
    this.saved = { token: '', next: 0, queue: [], decided: {} };
    try { Object.assign(this.saved, JSON.parse(store.setting(KEY) ?? '{}')); } catch { /* from the beginning */ }
    this.learn(true);
  }

  private now() { return this.opts.now?.() ?? Date.now(); }
  private keep() { this.store.saveSetting(KEY, JSON.stringify(this.saved)); }
  /** start = what was known before: nothing that was kept is wrong. fresh = a new listing was found. */
  private learn(start = false, fresh = false) {
    const own = Object.entries(this.saved.decided).filter(([symbol, d]) => d.asset !== builtInAsset(symbol).toUpperCase());
    this.assets = Object.fromEntries(own.map(([symbol, d]) => [symbol, d.asset]).sort());
    if ((learnAssets(this.assets) && !start) || fresh) this.opts.changed?.();
  }

  /** Tickers of the account: new variants among them don't wait a day */
  seen(symbols: string[]) {
    for (const s of symbols.map((x) => x.toUpperCase())) {
      if (variantParts(s) && !this.saved.decided[s] && !this.asked.has(s)) this.urgent.add(s);
    }
  }

  private async lookUp(symbols: string[]) {
    const names = new Set(symbols.flatMap((s) => { const { base } = variantParts(s)!; return [s, base, `${base}.US`]; }));
    const listed = await this.broker.listed!([...names]);
    const unclear: Omit<CorporateEvent, 'time'>[] = [];
    let fresh = false;
    for (const s of symbols) {
      this.asked.add(s);
      this.urgent.delete(s);
      const variant = listed.find((i) => i.symbol.toUpperCase() === s);
      if (!variant) continue;
      const decision = decide(variant, listed, this.saved.decided[s]);
      fresh ||= !this.saved.decided[s];
      this.saved.decided[s] = decision;
      if (!decision.unclear) continue;
      const { base } = variantParts(s)!;
      const others = listed.filter((i) => [base, `${base}.US`].includes(i.symbol.toUpperCase())).map((i) => `${i.symbol} (${i.name})`);
      unclear.push({
        id: `listing:${variant.id}`, symbol: variant.symbol, kind: 'listing',
        text: `${variant.symbol} (${variant.name}): the app can't tell for sure which asset this listing belongs to${others.length ? `. Not certainly ${others.join(' or ')}` : ', as eToro has none with these letters'}. Until it can, it is shown as a ticker of its own, and it trades as before.`,
      });
    }
    this.saved.queue = this.saved.queue.filter((s) => !symbols.includes(s));
    this.learn(false, fresh);
    // Each is told once, as the id stays
    for (const e of unclear) this.store.addCorporateEvent({ ...e, time: this.now() });
  }

  private async readPage() {
    try {
      const { items, next } = await this.broker.listedPage!(this.saved.token);
      const found = items.filter((i) => variantParts(i.symbol)).map((i) => i.symbol.toUpperCase());
      this.saved.queue = [...new Set([...this.saved.queue, ...found])];
      this.saved.token = next ?? '';
    } catch (e) {
      // A place that eToro no longer takes
      if (e instanceof BrokerError && (e.status === 400 || e.status === 404)) this.saved.token = '';
      throw e;
    }
  }

  /** At most one request */
  async step() {
    if (this.running || !this.broker.listed || !this.broker.listedPage) return;
    const urgent = [...this.urgent].slice(0, BATCH);
    if (!urgent.length && this.now() < this.saved.next) return;
    this.running = true;
    // Saved first, so that restarts (node --watch) don't bring more requests
    this.saved.next = this.now() + STEP;
    this.keep();
    try {
      const { queue, token } = this.saved;
      if (urgent.length) await this.lookUp(urgent);
      // At a round's end what is left is looked up before the next one begins
      else if (queue.length >= BATCH || (queue.length && !token)) await this.lookUp(queue.slice(0, BATCH));
      else await this.readPage();
      this.keep();
    } catch {
      // Too many requests or no connection: what was urgent also waits for the next turn
      for (const s of urgent) { this.urgent.delete(s); this.asked.add(s); }
      this.saved.queue = [...new Set([...this.saved.queue, ...urgent])];
      this.keep();
    } finally { this.running = false; }
  }

  start(everyMs = LOOK) { this.timer = setInterval(() => void asFeature('check for tickers with the same letters', () => this.step()), everyMs); }
  stop() { clearInterval(this.timer); }
}
