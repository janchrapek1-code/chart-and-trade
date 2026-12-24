import { operatingCompany, sessionPart, trailingProfit, type Earnings, type EarningsReport, type Fact, type Profit, type Shares } from '../shared/columns';
import { fundamentals, type Fundamentals } from '../shared/fundamentals';
import type { Instrument } from '../shared/types';
import { shareAtYahoo } from './corporate';
import type { Store } from './store';

const HOUR = 3_600_000;
/** Read again after this long */
const FRESH = 12 * HOUR;
/** Zacks' feed takes several tickers at once */
const BATCH = 20;
/** Reports kept, the newest first */
const KEPT = 40;
/** Net income is read again after this long, or after a new report */
const PROFIT_FRESH = 7 * 24 * HOUR;
/** Earnings per share are read again after this long */
const EPS_FRESH = 24 * HOUR;
const EPS_CONCEPTS = ['us-gaap/EarningsPerShareDiluted', 'us-gaap/EarningsPerShareBasic'];
/** Raise when what counts as a company or as net income changes: all are read again */
const PROFIT_RULE = 8;
/** Tried in this order; the first with figures of the last 400 days counts, otherwise the newest */
const CONCEPTS = ['us-gaap/NetIncomeLoss', 'us-gaap/ProfitLoss', 'ifrs-full/ProfitLoss', 'us-gaap/NetIncomeLossAvailableToCommonStockholdersBasic'];

/** profit: null = not a company (a fund or trust); missing = not read or no figures */
interface Saved { at: number; data: Earnings; profit?: Profit | null; profitAt?: number; profitRule?: number; shares?: Shares | null; figures?: Fundamentals }

/**
 * When US companies reported their results and will next. Past reports are their 8-K filings with item 2.02 (results of
 * operations) at the SEC, with the time that the SEC accepted them; the next date is the one in Zacks' quote feed (the same
 * undocumented feed as the Zacks rank), confirmed or estimated. Also the company's net income of the last 12 months from its
 * XBRL figures at the SEC, read weekly and after each report. Kept in settings `earnings-…` (not in backups).
 */
export class EarningsWatch {
  private queue = new Map<string, Instrument>();
  private running = false;
  private stopped = false;
  private notAtSec = new Set<string>();

  constructor(private store: Store, private fetcher: typeof fetch = fetch, private now = () => Date.now(), private pauseMs = 400) {}

  /** US shares only: funds and others have no earnings */
  static covered(i: Instrument): string | null { return i.market === 'us' && i.id > 0 ? shareAtYahoo(i) : null; }

  private saved(symbol: string): Saved | null {
    const text = this.store.setting(`earnings-${symbol}`);
    return text ? JSON.parse(text) : null;
  }
  get(i: Instrument): Earnings | null {
    return EarningsWatch.covered(i) ? this.saved(i.symbol)?.data ?? null : null;
  }
  /** Shares outstanding of a company that files 10-K and 10-Q; null or undefined = not known */
  shares(i: Instrument): Shares | null | undefined {
    return EarningsWatch.covered(i) ? this.saved(i.symbol)?.shares : undefined;
  }
  /** Net income; null = not a company, undefined = not known (yet, or not at the SEC) */
  profit(i: Instrument): Profit | null | undefined {
    return EarningsWatch.covered(i) ? this.saved(i.symbol)?.profit : undefined;
  }

  /** For the valuation in hints; undefined = not a company, or not read */
  figures(i: Instrument): Fundamentals | undefined {
    return EarningsWatch.covered(i) ? this.saved(i.symbol)?.figures : undefined;
  }

  /** A US share not looked up yet: the page shows "…" where it waits for this */
  pending(i: Instrument): boolean { return !!EarningsWatch.covered(i) && !this.saved(i.symbol); }

  want(list: Instrument[]) {
    for (const i of list) {
      if (!EarningsWatch.covered(i)) continue;
      const s = this.saved(i.symbol);
      // Net income not read yet (saved before it was added, or it failed): again after 10 minutes
      if (!s || this.now() - s.at > FRESH || ((s.profitAt === undefined || s.profitRule !== PROFIT_RULE) && this.now() - s.at > 10 * 60_000)) this.queue.set(i.symbol, i);
    }
    if (this.queue.size && !this.running && !this.stopped) void this.run();
  }

  private async run() {
    this.running = true;
    try {
      while (this.queue.size && !this.stopped) {
        const batch = [...this.queue.values()].slice(0, BATCH);
        batch.forEach((i) => this.queue.delete(i.symbol));
        const next = await this.zacks(batch.map((i) => EarningsWatch.covered(i)!)).catch(() => null);
        for (const i of batch) {
          if (this.stopped) return;
          const name = EarningsWatch.covered(i)!;
          const old = this.saved(i.symbol);
          let failed = false;
          const found = await this.sec(name).catch(() => { failed = true; return null; });
          let past = found?.reports ?? null;
          // Without the SEC's (foreign companies), a passed date of Zacks' counts, at an unknown time
          const nextOf = next?.get(name) ?? (next ? null : old?.data.next ?? null);
          if (!past) {
            past = old?.data.past ?? [];
            const was = old?.data.next;
            if (was && Date.parse(`${was.day}T12:00:00Z`) < this.now() && !past.some((p) => new Date(p.time).toISOString().slice(0, 10) === was.day)) {
              past = [{ time: Date.parse(`${was.day}T14:00:00Z`), when: 'unknown' as const }, ...past];
            }
          }
          let profit = old?.profit;
          let profitAt = old?.profitAt;
          let shares = old?.shares;
          let figures = old?.figures;
          let missed = false;
          if (found && (!profitAt || old?.profitRule !== PROFIT_RULE || this.now() - profitAt > PROFIT_FRESH || (past[0]?.time ?? 0) > profitAt)) {
            const read = found.operating ? await this.netIncome(found.cik).catch(() => undefined) : null;
            // A company without figures (Brookfield's new registration) isn't known, rather than not a company
            if (read !== undefined) { profit = read === null && found.operating ? undefined : read; profitAt = this.now(); }
            if (found.operating) shares = await this.sharesOf(found.cik, name).catch(() => shares);
            // Not read (some MB, which can time out): again soon, not in a week
            if (found.operating) figures = await this.allFigures(found.cik).catch(() => { missed = true; return figures; });
          }
          // Not at the SEC: no net income to read, until the next look
          if (!found && !failed) profitAt = this.now();
          this.store.saveSetting(`earnings-${i.symbol}`, JSON.stringify({ at: this.now(), data: { past: past.slice(0, KEPT), next: nextOf }, profit, profitAt, profitRule: missed ? old?.profitRule : PROFIT_RULE, shares, figures } satisfies Saved));
          await new Promise((r) => setTimeout(r, this.pauseMs).unref());
        }
      }
    } finally { this.running = false; }
  }

  private async json(url: string): Promise<any> {
    const res = await this.fetcher(url, { headers: { 'user-agent': 'chart-and-trade', accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  /** Next dates by ticker; a ticker without one is null */
  private async zacks(names: string[]): Promise<Map<string, Earnings['next']>> {
    const found = await this.json(`https://quote-feed.zacks.com/index?t=${names.map(encodeURIComponent).join(',')}`);
    const day = (v: unknown): string | null => {
      const text = String(v ?? '').trim();
      if (/^\d{9,11}$/.test(text)) return new Date(Number(text) * 1000).toISOString().slice(0, 10);
      const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(text);
      if (us) return `${us[3]}-${us[1].padStart(2, '0')}-${us[2].padStart(2, '0')}`;
      return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : null;
    };
    return new Map(names.map((n) => {
      const q = found?.[n];
      const confirmed = day(q?.confirmed_reporting_date);
      const expected = day(q?.expected_reporting_date);
      return [n, confirmed ? { day: confirmed, confirmed: true } : expected ? { day: expected, confirmed: false } : null];
    }));
  }

  /** null = not a company that reports to the SEC. operating = a company, not a fund or trust */
  private async sec(name: string): Promise<{ reports: EarningsReport[]; cik: string; operating: boolean } | null> {
    const cik = await this.company(name);
    if (!cik) return null;
    const company = await this.json(`https://data.sec.gov/submissions/CIK${cik.padStart(10, '0')}.json`);
    const operating = operatingCompany(company?.entityType, company?.sic);
    const r = company?.filings?.recent;
    if (!Array.isArray(r?.form)) return null;
    const out: EarningsReport[] = [];
    r.form.forEach((form: string, i: number) => {
      if (!/^8-K/.test(form) || !String(r.items?.[i] ?? '').split(',').includes('2.02')) return;
      const time = Date.parse(String(r.acceptanceDateTime?.[i] ?? ''));
      if (!Number.isFinite(time)) return;
      // One report can have several filings (an amendment): the first counts
      if (out.some((x) => Math.abs(x.time - time) < 5 * 86_400_000)) return;
      out.push({ time, when: sessionPart(time) });
    });
    return { reports: out.sort((a, b) => b.time - a.time), cik, operating };
  }

  /**
   * Shares outstanding, all classes, from the cover of the latest 10-K or 10-Q (dei), else the diluted average of its newest
   * period (Visa and Mastercard stopped giving the cover figure in 2010, as each class is reported apart). null for companies
   * that file 20-F or 40-F (their US shares can be ADRs of several shares each: TSMC's are of 5) and for a class of shares
   * without a fresh cover figure: Berkshire's average is in class A shares, which BRK-B's price would make tiny.
   */
  private async sharesOf(cik: string, name: string): Promise<Shares | null> {
    const concept = async (path: string): Promise<(Fact & { accn?: string })[]> => {
      await new Promise((r) => setTimeout(r, this.pauseMs).unref());
      const res = await this.fetcher(`https://data.sec.gov/api/xbrl/companyconcept/CIK${cik.padStart(10, '0')}/${path}.json`,
        { headers: { 'user-agent': 'chart-and-trade', accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
      if (res.status === 404) return [];
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return Object.values(((await res.json())?.units ?? {}) as Record<string, (Fact & { accn?: string })[]>).flat();
    };
    const latest = <T extends Fact>(facts: T[]) => facts.reduce<T | null>((a, b) => (!a || b.end > a.end || (b.end === a.end && b.filed > a.filed) ? b : a), null);
    const cover = await concept('dei/EntityCommonStockSharesOutstanding');
    const top = latest(cover);
    const recent = (f: Fact) => this.now() - Date.parse(`${f.end}T00:00:00Z`) < 400 * 86_400_000;
    const fresh = top && recent(top);
    if (top && !/^10-[KQ]/.test(top.form)) return null;
    if (top && !fresh && name.includes('-')) return null;
    if (top && fresh) {
      // Each class is a figure of its own in the same filing
      const count = cover.filter((f) => f.end === top.end && (top.accn ? f.accn === top.accn : f.filed === top.filed)).reduce((a, f) => a + f.val, 0);
      return count > 0 ? { count, end: top.end } : null;
    }
    const diluted = (await concept('us-gaap/WeightedAverageNumberOfDilutedSharesOutstanding')).filter((f) => /^10-[KQ]/.test(f.form) && f.start);
    const newest = latest(diluted);
    if (!newest || !recent(newest)) return null;
    // The shortest period that ends then: the quarter's average rather than the year's
    const quarter = diluted.filter((f) => f.end === newest.end).sort((a, b) => b.start!.localeCompare(a.start!))[0];
    return quarter.val > 0 ? { count: quarter.val, end: quarter.end } : null;
  }

  /** All of a company's figures at the SEC in one answer (some MB), of which only what the hints show is kept */
  private async allFigures(cik: string): Promise<Fundamentals> {
    await new Promise((r) => setTimeout(r, this.pauseMs).unref());
    const res = await this.fetcher(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik.padStart(10, '0')}.json`,
      { headers: { 'user-agent': 'chart-and-trade', accept: 'application/json' }, signal: AbortSignal.timeout(90_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return fundamentals((await res.json())?.facts ?? {}, this.now());
  }

  /** null = no figures of net income */
  private async netIncome(cik: string): Promise<Profit | null> {
    let best: Profit | null = null;
    for (const concept of CONCEPTS) {
      await new Promise((r) => setTimeout(r, this.pauseMs).unref());
      const res = await this.fetcher(`https://data.sec.gov/api/xbrl/companyconcept/CIK${cik.padStart(10, '0')}/${concept}.json`,
        { headers: { 'user-agent': 'chart-and-trade', accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
      if (res.status === 404) continue;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const units: Record<string, Fact[]> = (await res.json())?.units ?? {};
      for (const [currency, facts] of Object.entries(units)) {
        const p = Array.isArray(facts) ? trailingProfit(facts) : null;
        if (p && (!best || p.to > best.to)) best = { ...p, concept, currency };
      }
      if (best && this.now() - Date.parse(`${best.to}T00:00:00Z`) < 400 * 86_400_000) break;
    }
    return best;
  }

  /** Its number at the SEC, shared with server/corporate.ts */
  private async company(name: string): Promise<string | null> {
    const key = `sec-${name}`;
    const saved = this.store.setting(key);
    if (saved) return saved;
    if (this.notAtSec.has(name)) return null;
    const hits: any[] = (await this.json(`https://efts.sec.gov/LATEST/search-index?keysTyped=${encodeURIComponent(name)}`)).hits?.hits ?? [];
    const cik = String(hits.find((h) => String(h._source?.tickers ?? '').split(/,\s*/).includes(name))?._id ?? '');
    if (cik) this.store.saveSetting(key, cik);
    else this.notAtSec.add(name);
    return cik || null;
  }

  /** All of a company's XBRL figures, for the valuation chart, which keeps what it takes from them. null = none at the SEC. */
  async facts(name: string): Promise<Record<string, any> | null> {
    const cik = await this.company(name.replace('.', '-'));
    if (!cik) return null;
    await new Promise((r) => setTimeout(r, this.pauseMs).unref());
    const res = await this.fetcher(`https://data.sec.gov/api/xbrl/companyfacts/CIK${cik.padStart(10, '0')}.json`,
      { headers: { 'user-agent': 'chart-and-trade', accept: 'application/json' }, signal: AbortSignal.timeout(90_000) });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json())?.facts ?? null;
  }

  stop() { this.stopped = true; this.queue.clear(); }
}
