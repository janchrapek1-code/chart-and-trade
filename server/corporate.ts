import { asFeature } from './requestLog';
import { isIndex, sourceOf, yahooSymbol } from '../shared/external';
import { assetOf } from '../shared/assets';
import { parseFormula } from '../shared/formula';
import { guessTvSymbol } from '../shared/tradingview';
import type { Candle, CorporateEvent, Instrument, Quote, Split } from '../shared/types';
import { BrokerError } from './broker';
import type { Store } from './store';

const DAY = 86_400_000;
/** The broker trades at the new prices some hours before New York opens */
const EARLIER = 6 * 3600;
/** How long the broker gets to change its older prices after a split */
const PATIENCE = 5 * DAY;
/** Yahoo's names of exchanges that the broker writes differently */
const EXCHANGES: Record<string, string> = { ZU: 'SW', LSB: 'LS', ASX: 'AX', NV: 'AS' };

/** Yahoo's name of a share or fund, null for everything else */
export function shareAtYahoo({ symbol, market, id }: Instrument): string | null {
  if (id < 0) return /\.(WA|YF)$/.test(symbol) && !isIndex(symbol) ? yahooSymbol(symbol) : null;
  if (market !== 'us' && market !== 'stock') return null;
  const plain = symbol.toUpperCase().replace(/\.(RTH|US)$/, '');
  const [, name, end] = /^(.+)\.([A-Z]+)$/.exec(plain) ?? [];
  if (!end) return /^[A-Z0-9-]+$/.test(plain) ? plain : null;
  // BRK.B is a class of shares, BP.L is in London
  if (market === 'us') return /^[A-Z]$/.test(end) ? `${name}-${end}` : null;
  return `${end === 'HK' ? name.replace(/^0(?=\d{4})/, '') : name}.${EXCHANGES[end] ?? end}`;
}

interface DayClose { day: string; close: number }
const dayOf = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);
const median = (n: number[]) => [...n].sort((a, b) => a - b)[Math.floor(n.length / 2)];
const apart = (n: number) => Math.abs(Math.log(n));

/**
 * Whether the broker changed its prices from before a split to fit those after it. Yahoo's always are. ratio = new shares
 * for an old one. null = can't be told, or the two don't have the same share. Splits older than the broker's prices don't matter.
 */
export function isAdjusted(broker: DayClose[], yahoo: DayClose[], split: { time: number; ratio: number }): boolean | null {
  const theirs = new Map(broker.map((d) => [d.day, d.close]));
  const shared = yahoo.flatMap(({ day, close }) => (theirs.has(day) ? [{ day, times: theirs.get(day)! / close }] : []));
  const at = dayOf(split.time);
  const before = shared.filter((d) => d.day < at).slice(-5).map((d) => d.times);
  const after = shared.filter((d) => d.day >= at).slice(0, 5).map((d) => d.times);
  if (!before.length) return shared.length ? true : null;
  // The same share moves alike in both, even in another currency
  if ([before, after].some((x) => x.length && apart(Math.max(...x) / Math.min(...x)) > 0.1)) return null;
  const jump = median(before) / (after.length ? median(after) : 1);
  const [yes, no] = [apart(jump), apart(jump / split.ratio)];
  return Math.min(yes, no) > 0.1 ? null : yes < no;
}

const when = (seconds: number) => new Date(seconds * 1000).toLocaleDateString('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });
/** "10-for-1 share split". Spin-offs come as odd ratios, such as 1253 for 1000. */
export function describeSplit({ numerator, denominator }: { numerator: number; denominator: number }) {
  const ratio = numerator / denominator;
  if (!Number.isInteger(ratio) && !Number.isInteger(1 / ratio) && Math.max(numerator, denominator) >= 100) return `spin-off or similar (older prices × ${(1 / ratio).toFixed(3)})`;
  return ratio >= 1 ? `${numerator}-for-${denominator} share split` : `${numerator}-for-${denominator} share consolidation`;
}

/** What companies must tell the SEC, with what it means for someone who holds the shares */
const FORMS: [RegExp, string][] = [
  [/^SC TO-T$/, 'takeover bid to the shareholders'], [/^SC 14D9$/, 'the company answers a takeover bid'], [/^SC 13E3$/, 'plan to take the company private'],
  [/^(PREM14A|DEFM14A)$/, 'shareholders vote on a merger or takeover'], [/^425$/, 'document about a merger or takeover'],
  [/^25(-NSE)?$/, 'a security of the company leaves the exchange (the shares, or only a bond or warrant)'],
];
const ITEMS: Record<string, string> = {
  '2.01': 'completed an acquisition, sale or spin-off', '3.01': 'notice about leaving the exchange or breaking its rules',
  '3.03': 'the rights of shareholders change (for example a split or consolidation)', '5.01': 'the company has a new owner',
};
export interface Filing { id: string; date: string; kind: string; text: string; url: string }

/** Only of companies: the trusts behind funds file for hundreds of them at once */
export function importantFilings(company: any): Filing[] {
  const r = company?.filings?.recent;
  if (company?.entityType !== 'operating' || !Array.isArray(r?.form)) return [];
  return r.form.flatMap((form: string, i: number): Filing[] => {
    const items = form === '8-K' ? String(r.items?.[i] ?? '').split(',').filter((x) => Object.hasOwn(ITEMS, x)) : [];
    const text = items.length ? items.map((x) => ITEMS[x]).join('; ') : FORMS.find(([f]) => f.test(form))?.[1];
    const id = String(r.accessionNumber[i]);
    return text ? [{
      id, date: String(r.filingDate[i]), kind: items.length ? items.join() : form, text,
      url: `https://www.sec.gov/Archives/edgar/data/${Number(company.cik)}/${id.replaceAll('-', '')}/${r.primaryDocument?.[i] ?? ''}`,
    }] : [];
  });
}

interface Options {
  /** Tickers with orders and positions */
  held: () => Promise<string[]>;
  find: (symbol: string) => Promise<Instrument>;
  candles: (instrument: Instrument) => Promise<Candle[]>;
  quotes: (instruments: Instrument[]) => Promise<Quote[]>;
  describe: (ids: number[]) => Promise<Instrument[]>;
  /** The databases of all accounts, the main one among them: in each, tickers are renamed and waiting orders moved after a split */
  stores: Store[];
  /** Called before the app changes something of the user's */
  backup?: () => void;
  /** The broker's remembered closes of it are no longer right */
  forget?: (id: number) => void;
  fetcher?: typeof fetch;
  now?: () => number;
  pauseMs?: number;
}

/**
 * Splits, consolidations and spin-offs (from Yahoo, which has them all as ratios), new ticker names (from the broker),
 * mergers, takeovers and delistings of US companies (from the SEC), and shares without new prices. Drawings, alarms and
 * waiting orders are moved to the new prices; the broker itself changes positions and its orders.
 */
export class Corporate {
  private fetcher: typeof fetch;
  private now: () => number;
  private timers: NodeJS.Timeout[] = [];
  private running = false;
  private asked = new Map<string, Promise<Split[]>>();
  /** Funds and foreign companies, asked for again after a restart */
  private notAtSec = new Set<string>();

  constructor(private store: Store, private opts: Options) {
    this.fetcher = opts.fetcher ?? fetch;
    this.now = opts.now ?? (() => Date.now());
  }

  private async json(url: string, agent: string): Promise<any> {
    const res = await this.fetcher(url, { headers: { 'user-agent': agent, accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new BrokerError(`HTTP ${res.status}`, 502);
    return res.json();
  }
  private say(e: Omit<CorporateEvent, 'time'> & { time?: number }) { this.store.addCorporateEvent({ time: this.now(), ...e }); }

  /** Splits of a share, the oldest first. The first time they are only noted: what was drawn before can't be told from what was drawn after. */
  async check(instrument: Instrument): Promise<Split[]> {
    const { symbol } = instrument;
    const name = shareAtYahoo(instrument);
    if (!name) return [];
    const r = (await this.json(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(name)}?range=10y&interval=1d&events=split`, 'Mozilla/5.0'))?.chart?.result?.[0];
    const known = this.store.splits(symbol);
    if (!r) return known?.list ?? [];
    const list = [...known?.list ?? []];
    const fresh = Object.values<any>(r.events?.splits ?? {})
      .filter((s) => s.numerator > 0 && s.denominator > 0 && s.numerator !== s.denominator && s.date * 1000 <= this.now() && !list.some((k) => Math.abs(k.time - s.date) < 3 * 86400))
      .map((s) => ({ time: Number(s.date), ratio: s.numerator / s.denominator, numerator: Number(s.numerator), denominator: Number(s.denominator) })).sort((a, b) => a.time - b.time);
    if (fresh.length) {
      const zone = Number(r.meta?.gmtoffset ?? 0);
      const yahoo: DayClose[] = (r.timestamp ?? []).flatMap((t: number, i: number) => {
        const close = r.indicators?.quote?.[0]?.close?.[i];
        return close > 0 ? [{ day: dayOf(t + zone), close }] : [];
      });
      // Outside eToro the prices are Yahoo's own
      const broker = instrument.id > 0 ? (await this.opts.candles(instrument)).map((c) => ({ day: dayOf(c.time), close: c.close })) : yahoo;
      for (const s of fresh) {
        const adjusted = isAdjusted(broker, yahoo, s);
        if (adjusted === null) continue;
        const age = this.now() - s.time * 1000;
        const text = `${symbol}: ${describeSplit(s)} on ${when(s.time)}.`;
        if (!known) {
          if (age < 14 * DAY) this.say({ id: `split:${symbol}:${s.time}`, symbol, kind: 'split', text: `${text} Check your drawings and alarms: those from before it may be at the old prices.` });
        } else if (adjusted) this.apply(instrument, s, text);
        else {
          this.say({ id: `split-waits:${symbol}:${s.time}`, symbol, kind: 'split', text: `${text} eToro still shows the older prices unchanged, so your drawings and alarms were left as they are.` });
          if (age < PATIENCE) continue;
        }
        list.push({ time: s.time, ratio: s.ratio, adjusted });
      }
      list.sort((a, b) => a.time - b.time);
    }
    this.store.saveSplits(symbol, list, this.now());
    return list;
  }

  private apply(instrument: Instrument, s: { time: number; ratio: number }, text: string) {
    const { symbol } = instrument;
    if (this.opts.stores.some((x) => x.drawnSymbols().includes(symbol))) this.opts.backup?.();
    const all = this.opts.stores.map((x) => x.scale(symbol, 1 / s.ratio, (s.time - EARLIER) * 1000));
    const changed = { drawings: all.flatMap((x) => x.drawings), alarms: all.flatMap((x) => x.alarms), waiting: all.flatMap((x) => x.waiting) };
    this.opts.forget?.(instrument.id);
    const count = (n: number, what: string) => (n ? [`${n} ${what}${n === 1 ? '' : 's'}`] : []);
    const parts = [...count(changed.drawings.length, 'drawing'), ...count(changed.alarms.length, 'alarm'), ...count(changed.waiting.length, 'waiting order')];
    const formulas = this.store.drawnSymbols().filter((x) => x !== symbol && parseFormula(x)?.symbols.includes(symbol.toUpperCase()));
    this.say({
      id: `split:${symbol}:${s.time}`, symbol, kind: 'split',
      text: `${text}${parts.length ? ` Moved to the new prices: ${parts.join(', ')}.` : ''}${formulas.length ? ` Not moved: drawings and alarms on ${formulas.join(', ')}.` : ''}`,
      ...(parts.length ? { undo: { symbol, factor: s.ratio, ...changed } } : {}),
    });
  }

  /** Puts what was moved after a split back to the old prices */
  undo(id: string) {
    const e = this.store.corporateEvents().find((x) => x.id === id);
    if (!e?.undo) throw new BrokerError('There is nothing to put back.', 404);
    for (const x of this.opts.stores) x.scale(e.undo.symbol, e.undo.factor, Infinity, e.undo);
    const { undo: _, ...rest } = e;
    this.store.saveCorporateEvent({ ...rest, text: `${e.text} Put back.` });
  }

  /** For the chart: kept for a day */
  async splits(symbol: string): Promise<Split[]> {
    const saved = this.store.splits(symbol);
    if (saved && this.now() - saved.checked < DAY) return saved.list;
    let asking = this.asked.get(symbol);
    if (!asking) {
      asking = this.opts.find(symbol).then((i) => this.check(i)).catch(() => saved?.list ?? []);
      this.asked.set(symbol, asking);
      setTimeout(() => this.asked.delete(symbol), 60_000).unref();
    }
    return asking;
  }

  /** The broker keeps the number of an instrument when its ticker changes */
  async names() {
    const known = this.store.instruments().filter((i) => i.id > 0);
    if (!known.length) return;
    const found = new Map((await this.opts.describe(known.map((i) => i.id))).map((i) => [i.id, i]));
    const changed = known.filter((i) => found.has(i.id) && found.get(i.id)!.symbol !== i.symbol);
    if (changed.length) this.opts.backup?.();
    for (const old of changed) {
      const now = found.get(old.id)!;
      for (const s of this.opts.stores) s.rename(old.symbol, now, guessTvSymbol(old.symbol));
      this.say({ id: `renamed:${old.id}:${now.symbol}`, symbol: now.symbol, kind: 'renamed', text: `${old.symbol} is now called ${now.symbol} (${now.name}). Your lists, drawings, notes and alarms moved with it.` });
    }
  }

  /** Its number at the SEC, null = no company that reports there */
  private async company(symbol: string): Promise<string | null> {
    const key = `sec-${symbol}`;
    const saved = this.store.setting(key);
    if (saved) return saved;
    if (this.notAtSec.has(symbol)) return null;
    const hits: any[] = (await this.json(`https://efts.sec.gov/LATEST/search-index?keysTyped=${encodeURIComponent(symbol)}`, 'chart-and-trade')).hits?.hits ?? [];
    const cik = String(hits.find((h) => String(h._source?.tickers ?? '').split(/,\s*/).includes(symbol))?._id ?? '');
    if (cik) this.store.saveSetting(key, cik);
    else this.notAtSec.add(symbol);
    return cik || null;
  }
  async filings(instrument: Instrument) {
    const { symbol } = instrument;
    const name = instrument.market === 'us' ? shareAtYahoo(instrument) : null;
    const cik = name && await this.company(name);
    if (!cik) return;
    const company = await this.json(`https://data.sec.gov/submissions/CIK${cik.padStart(10, '0')}.json`, 'chart-and-trade');
    const recent = importantFilings(company).filter((f) => this.now() - Date.parse(f.date) < 30 * DAY);
    // A merger brings many papers of the same kind: the first one in two months is enough
    // Also those told of a variant, before it counted as the asset
    const told = this.store.corporateEvents().filter((e) => e.kind === 'filing' && this.now() - e.time < 60 * DAY).map((e) => `filing:${assetOf(e.symbol)}:${e.id.split(':').slice(2).join(':')}`);
    for (const f of recent.reverse()) {
      const start = `filing:${symbol}:${f.kind}:`;
      if (told.some((id) => id.startsWith(start))) continue;
      told.push(start);
      this.say({ id: start + f.id, symbol, kind: 'filing', text: `${company.name}: ${f.text}.`, url: f.url, time: Date.parse(f.date) });
    }
  }

  /** Shares whose price no longer changes: halted, taken over or delisted */
  async quiet(instruments: Instrument[]) {
    const shares = instruments.filter((i) => i.id > 0 && shareAtYahoo(i));
    if (!shares.length) return;
    for (const q of await this.opts.quotes(shares)) {
      const time = Date.parse(q.time);
      if (this.now() - time > 7 * DAY) this.say({ id: `quiet:${q.symbol}:${q.time.slice(0, 10)}`, symbol: q.symbol, kind: 'quiet', text: `${q.symbol} has had no new price on eToro since ${when(time / 1000)}. Trading may be halted, or the company was taken over or delisted.` });
    }
  }

  /** One thing at a time, slowly. What fails is tried again the next time. */
  async run() {
    if (this.running) return;
    this.running = true;
    const attempt = async (task: () => Promise<unknown>) => {
      try { await task(); } catch { /* next time */ }
      await new Promise((r) => setTimeout(r, this.opts.pauseMs ?? 1500));
    };
    try {
      await attempt(() => this.names());
      // Drawings are on the asset. Waiting orders in a variant are in drawnSymbols(), so those move with a split too.
      const held = new Set((await this.opts.held().catch(() => [])).map(assetOf));
      const found: Instrument[] = [];
      for (const s of new Set([...held, ...this.store.drawnSymbols()])) {
        const i = await this.opts.find(s).catch(() => null);
        if (i && shareAtYahoo(i)) found.push(i);
      }
      for (const i of found) await attempt(() => this.check(i));
      await attempt(() => this.quiet(found));
      // AVGO and AVGO.RTH are the same company
      const companies = new Map(found.filter((i) => held.has(i.symbol) && i.market === 'us' && !sourceOf(i.symbol)).reverse().map((i) => [shareAtYahoo(i), i]));
      for (const i of companies.values()) await attempt(() => this.filings(i));
    } finally { this.running = false; }
  }
  start(everyMs: number) { const run = () => void asFeature('splits and other corporate actions', () => this.run());
    this.timers = [setTimeout(run, 90_000), setInterval(run, everyMs)]; }
  stop() { this.timers.forEach((t) => clearTimeout(t)); }
}
