import { onChain, type ChainDay, type ChainPoint, type Valuation } from '../shared/belowCharts';
import { assetOf } from '../shared/assets';
import { isCoin } from '../shared/decimals';
import type { YearEstimate } from '../shared/estimates';
import type { Instrument, Split } from '../shared/types';
import { periodsFrom, type Ahead, type Holding, type Period } from '../shared/valuationSeries';
import { EarningsWatch } from './earnings';
import type { Store } from './store';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A company's figures and a holding's prices: read again after a day; a fund's holdings after a month */
const FIGURES_FRESH = DAY;
const HOLDINGS_FRESH = 30 * DAY;
/** How many of a fund's largest holdings stand for it */
const TOP = 10;
/**
 * The largest holdings of the big index funds, roughly as in mid-2026, while Alpha Vantage can't give today's (no key, or its
 * free requests of the day are used up): better than nothing, and the chart says which it is.
 */
const BUILT_IN: Record<string, [string, number][]> = {
  SPY: [['NVDA', 0.078], ['AAPL', 0.065], ['MSFT', 0.05], ['AMZN', 0.04], ['GOOGL', 0.033], ['AVGO', 0.03], ['GOOG', 0.027], ['META', 0.022], ['TSLA', 0.018], ['LLY', 0.014]],
  QQQ: [['NVDA', 0.085], ['AAPL', 0.075], ['MSFT', 0.055], ['AMZN', 0.047], ['AVGO', 0.045], ['GOOGL', 0.035], ['GOOG', 0.032], ['META', 0.032], ['TSLA', 0.032], ['COST', 0.022]],
  DIA: [['GS', 0.115], ['CAT', 0.1], ['MSFT', 0.06], ['UNH', 0.048], ['HD', 0.045], ['AMGN', 0.045], ['V', 0.043], ['AXP', 0.043], ['SHW', 0.042], ['MCD', 0.04]],
};
/** A US index is valued by a fund that holds its members */
const INDEX_FUND: Record<string, string> = {
  SPX500: 'SPY', 'SPX.YF': 'SPY', NSDQ100: 'QQQ', 'NDX.YF': 'QQQ', DJ30: 'DIA', 'DJI.YF': 'DIA', RTY: 'IWM', 'RUT.YF': 'IWM',
};
/** Reports earnings per share of another class of its shares, which would be far off */
const OTHER_CLASS = new Set(['BRK.B', 'BRK-B']);
/** CBBI's figures are daily: read again after this long */
const CBBI_FRESH = 6 * HOUR;
/** The data file of colintalkscrypto.com/cbbi (its code is open: github.com/Zaczero/CBBI) */
const CBBI_URL = 'https://colintalkscrypto.com/cbbi/data/latest.json';
/** CoinMetrics' free community API (no key, CC BY-NC 4.0): all days in one answer */
const CHAIN_URL = 'https://community-api.coinmetrics.io/v4/timeseries/asset-metrics?assets=btc'
  + '&metrics=CapMVRVCur,HashRate,IssTotUSD,PriceUSD,SplyCur&frequency=1d&page_size=10000&start_time=2010-01-01';

interface Needs {
  store: Store;
  earnings: EarningsWatch | null;
  splits: (symbol: string) => Promise<Split[]>;
  /** Alpha Vantage, with the user's key: a fund's holdings, and analysts' estimates of a share */
  alphaKey: string;
  estimates: ((i: Instrument) => Promise<YearEstimate[] | null>) | null;
  /** Zacks' forward P/E, for the holdings of a fund */
  forwardPe: (symbol: string) => Promise<number | null>;
  fetcher?: typeof fetch;
  now?: () => number;
}

/**
 * What the valuation chart below the price shows (the user's wish, 2026-12-19): for US shares, funds and indices the figures
 * of the companies from the SEC (`shared/valuationSeries.ts`), and for Bitcoin the CBBI (Colin Talks Crypto Bitcoin Bull Run Index, 0–100), a composite of nine indicators.
 */
export class Valuations {
  private cbbiAsked: Promise<[number, number][]> | null = null;
  private chainAsked: Promise<ChainPoint[]> | null = null;
  constructor(private n: Needs) {}

  private get fetcher() { return this.n.fetcher ?? fetch; }
  private now() { return (this.n.now ?? Date.now)(); }

  async of(i: Instrument): Promise<Valuation> {
    if (assetOf(i.symbol) === 'BTC') {
      const [points, chain] = await Promise.all([this.cbbi(), this.chain().catch((e: Error) => e)]);
      return chain instanceof Error
        ? { kind: 'cbbi', points, chainNote: `No on-chain composite now: ${chain.message}` }
        : { kind: 'cbbi', points, chain };
    }
    if (isCoin(i.symbol, i)) return { kind: 'none', reason: 'For coins only Bitcoin has a valuation here: the CBBI' };
    if (!this.n.earnings) return { kind: 'none', reason: 'No valuation in the simulator' };
    const index = INDEX_FUND[assetOf(i.symbol)];
    if (index) return this.fund(index);
    const name = EarningsWatch.covered(i);
    if (!name) return { kind: 'none', reason: 'A valuation only for US shares, funds and indices' };
    const periods = await this.periods(name, () => this.n.splits(i.symbol).catch(() => []));
    if (periods.length) return { kind: 'figures', holdings: [{ symbol: i.symbol, weight: 1, periods, ahead: await this.ahead(i, name, periods) }] };
    return this.fund(name);
  }

  private saved<T>(key: string, fresh: number): T | undefined {
    try {
      const s = JSON.parse(this.n.store.setting(key) ?? 'null') as { at: number; data: T } | null;
      return s && this.now() - s.at < fresh ? s.data : undefined;
    } catch { return undefined; }
  }
  private keep<T>(key: string, data: T): T {
    this.n.store.saveSetting(key, JSON.stringify({ at: this.now(), data }));
    return data;
  }

  /** [] = no figures at the SEC */
  private async periods(name: string, splits: () => Promise<Split[]>): Promise<Period[]> {
    const key = `eps-figures-${name}`;
    const kept = this.saved<Period[]>(key, FIGURES_FRESH);
    if (kept) return kept;
    if (OTHER_CLASS.has(name)) return [];
    const facts = await this.n.earnings!.facts(name);
    return this.keep(key, facts ? periodsFrom(facts, await splits()) : []);
  }

  /**
   * The next 12 months from analysts' estimates of this fiscal year and the next, by how much of this one is left. Without
   * estimates of earnings (the day's requests used up), Zacks' forward P/E at the newest price.
   */
  private async ahead(i: Instrument, name: string, periods: Period[]): Promise<Ahead | null> {
    const years = await this.n.estimates?.(i).catch(() => null);
    const [first, second] = (years ?? []).filter((y) => Date.parse(`${y.end}T00:00:00Z`) >= this.now());
    const left = first ? Math.min(1, Math.max(0, (Date.parse(`${first.end}T00:00:00Z`) - this.now()) / (365 * DAY))) : 0;
    const blend = (a?: number, b?: number) => (a === undefined ? null : b === undefined ? a : a * left + b * (1 - left));
    let eps = blend(first?.eps, second?.eps);
    if (eps === null) {
      const pe = await this.n.forwardPe(name).catch(() => null);
      const last = pe && pe > 0 ? (await this.prices(name).catch(() => null))?.closes.at(-1)?.[1] : undefined;
      if (last) eps = last / pe!;
    }
    // Revenue per share with the shares of the newest report
    const shares = periods.findLast((p) => p.revenue !== null && p.sps);
    const revenue = blend(first?.revenue, second?.revenue);
    const sps = shares && revenue !== null ? revenue / (shares.revenue! / shares.sps!) : null;
    return eps === null && sps === null ? null : { eps, sps };
  }

  private async fund(name: string): Promise<Valuation> {
    let holdings = this.saved<{ symbol: string; weight: number }[]>(`etf-${name}`, HOLDINGS_FRESH);
    let builtIn = false;
    if (!holdings) {
      // Its refusals come as a text in place of the figures
      const data = !this.n.alphaKey ? null
        : await this.json(`https://www.alphavantage.co/query?function=ETF_PROFILE&symbol=${encodeURIComponent(name)}&apikey=${encodeURIComponent(this.n.alphaKey)}`, 'Alpha Vantage').catch(() => null);
      if (data && !data.Information && !data.Note) {
        holdings = this.keep(`etf-${name}`, ((data.holdings ?? []) as { symbol?: string; weight?: string }[])
          .map((h) => ({ symbol: String(h.symbol ?? '').toUpperCase(), weight: Number(h.weight) }))
          .filter((h) => /^[A-Z]{1,5}([.-][A-Z])?$/.test(h.symbol) && h.weight > 0)
          .sort((a, b) => b.weight - a.weight).slice(0, TOP));
      } else if (BUILT_IN[name]) {
        builtIn = true;
        holdings = BUILT_IN[name].map(([symbol, weight]) => ({ symbol, weight }));
      } else {
        return { kind: 'none', reason: this.n.alphaKey
          ? `The holdings of ${name} could not be read: Alpha Vantage's free requests of the day may be used up`
          : 'The holdings of funds need a free Alpha Vantage key (ALPHAVANTAGE_API_KEY in config.env)' };
      }
    }
    const found: Holding[] = [];
    // One after the other, to go easy on the SEC
    for (const h of holdings) {
      try {
        const prices = await this.prices(h.symbol);
        const periods = await this.periods(h.symbol, async () => prices.splits);
        if (!periods.length || !prices.closes.length) continue;
        const pe = await this.n.forwardPe(h.symbol).catch(() => null);
        const last = prices.closes.at(-1)![1];
        found.push({ ...h, periods, closes: prices.closes, ahead: pe && pe > 0 ? { eps: last / pe, sps: null } : null });
      } catch { /* left out; the others count */ }
    }
    if (!found.length) return { kind: 'none', reason: `No earnings of ${name} or of its holdings: valuations are for US companies that report to the SEC, and for funds and indices of them` };
    return { kind: 'figures', holdings: found, fund: { of: name, weight: found.reduce((a, h) => a + h.weight, 0), count: found.length, ...(builtIn ? { builtIn } : {}) } };
  }

  private async json(url: string, from: string): Promise<any> {
    const res = await this.fetcher(url, { headers: { 'user-agent': 'chart-and-trade', accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`${from}: HTTP ${res.status}`);
    return res.json();
  }

  /** A holding's weekly closes of 10 years from Yahoo, adjusted for its splits */
  private async prices(symbol: string): Promise<{ closes: [number, number][]; splits: Split[] }> {
    const key = `eps-closes-${symbol}`;
    const kept = this.saved<{ closes: [number, number][]; splits: Split[] }>(key, FIGURES_FRESH);
    if (kept) return kept;
    const found = (await this.json(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol.replace('.', '-'))}?range=10y&interval=1wk&events=split`, 'Yahoo'))?.chart?.result?.[0];
    const at: number[] = found?.timestamp ?? [];
    const close: (number | null)[] = found?.indicators?.quote?.[0]?.close ?? [];
    // A week's bar is dated at its start and closes days later
    const closes = at.flatMap((t, i) => (close[i] ? [[Math.min(t + 4 * 86_400, Math.floor(this.now() / 1000)), Math.round(close[i]! * 100) / 100] as [number, number]] : []));
    const splits = Object.values((found?.events?.splits ?? {}) as Record<string, { date: number; numerator: number; denominator: number }>)
      .map((s) => ({ time: s.date, ratio: s.numerator / s.denominator, adjusted: true }));
    return this.keep(key, { closes, splits });
  }

  /** The on-chain composite of Bitcoin (`onChain()`), daily */
  private async chain(): Promise<ChainPoint[]> {
    try {
      const saved = JSON.parse(this.n.store.setting('onchain') ?? 'null') as { at: number; points: ChainPoint[] } | null;
      if (saved && this.now() - saved.at < CBBI_FRESH) return saved.points;
    } catch { /* read again */ }
    this.chainAsked ??= (async () => {
      try {
        const res = await this.fetcher(CHAIN_URL, { headers: { 'user-agent': 'chart-and-trade', accept: 'application/json' }, signal: AbortSignal.timeout(60_000) });
        if (!res.ok) throw new Error(`CoinMetrics: HTTP ${res.status}`);
        const rows = ((await res.json())?.data ?? []) as Record<string, string>[];
        const num = (v: string | undefined) => (v === undefined || v === null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
        const days: ChainDay[] = rows.map((r) => ({
          time: Math.floor(Date.parse(r.time) / 1000), mvrv: num(r.CapMVRVCur), hash: num(r.HashRate),
          issuance: num(r.IssTotUSD), price: num(r.PriceUSD), supply: num(r.SplyCur),
        })).filter((d) => Number.isFinite(d.time));
        const round = (v: number, k: number) => Math.round(v * 10 ** k) / 10 ** k;
        const points = onChain(days).map((p) => ({
          time: p.time, score: round(p.score, 1), nupl: round(p.nupl, 3), mvrvZ: round(p.mvrvZ, 2),
          realized: round(p.realized, 2), puell: round(p.puell, 2), ribbon: round(p.ribbon, 3),
        }));
        if (!points.length) throw new Error('CoinMetrics sent no figures');
        this.n.store.saveSetting('onchain', JSON.stringify({ at: this.now(), points }));
        return points;
      } finally { setTimeout(() => { this.chainAsked = null; }, 1000).unref?.(); }
    })();
    return this.chainAsked;
  }

  /** [time in seconds, 0–100], daily since 2011 */
  private async cbbi(): Promise<[number, number][]> {
    try {
      const saved = JSON.parse(this.n.store.setting('cbbi') ?? 'null') as { at: number; points: [number, number][] } | null;
      if (saved && this.now() - saved.at < CBBI_FRESH) return saved.points;
    } catch { /* read again */ }
    this.cbbiAsked ??= (async () => {
      try {
        const res = await this.fetcher(CBBI_URL, { headers: { 'user-agent': 'chart-and-trade', accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
        if (!res.ok) throw new Error(`CBBI: HTTP ${res.status}`);
        const confidence = ((await res.json())?.Confidence ?? {}) as Record<string, number>;
        const points = Object.entries(confidence).map(([t, v]) => [Number(t), Math.round(v * 1000) / 10] as [number, number])
          .filter(([t, v]) => Number.isFinite(t) && Number.isFinite(v)).sort((a, b) => a[0] - b[0]);
        if (!points.length) throw new Error('CBBI sent no figures');
        this.n.store.saveSetting('cbbi', JSON.stringify({ at: this.now(), points }));
        return points;
      } finally { setTimeout(() => { this.cbbiAsked = null; }, 1000).unref?.(); }
    })();
    return this.cbbiAsked;
  }
}
