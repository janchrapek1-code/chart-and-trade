import { CAPS, CHANGES, ESTIMATES, WORLD, EXTERNAL_ID, FUNDS_FUTURE, GAS, cnbcSymbol, indexName, isBreadth, isCommodity, minutesLate, namedSymbols, olderAtYahoo, sourceOf, yahooSymbol } from '../shared/external';
import { INTERVALS, type BaseInterval, type Candle, type Instrument, type Quote } from '../shared/types';
import { Breadth } from './breadth';
import { BrokerError, type Broker } from './broker';
import { join, weekOf } from './candles';
import { Fred, steps, type Point, type SettingStore } from './fred';
import { frontFunds, fundsBars } from './fedfunds';
import { MarketCap } from './marketcap';
import { VixFutures } from './vixfutures';
import { below, exact as gasPrice, frontGas, rolls, spotDays, spotHours, type Roll } from './spotgas';
import { World } from './world';
import { IndexCoop, type HoldingStore } from './indexcoop';

const DAY = 86400;
const YAHOO = 'https://query1.finance.yahoo.com';
const GATE = 'https://api.gateio.ws/api/v4/spot';
const CNBC = 'https://quote.cnbc.com/quote-html-webservice/restQuote/symbolType/symbol';
const FED = 'https://markets.newyorkfed.org/api/rates/unsecured/effr';
const CNBC_BARS = 'https://ts-api.cnbc.com/harmony/app/bars';
/** How long prices are used before they are asked for again. Many of Yahoo's are 15 minutes late anyway. */
const FRESH = { 'eToro and Cboe': 10_000, 'Yahoo Finance': 60_000, 'Gate.io': 15_000, 'Index Coop': 15_000, CNBC: 15_000, 'New York Fed': 600_000, FRED: 60_000, 'Central banks and OECD': 60_000, CoinMarketCap: 15_000 };
const fredId = (symbol: string) => symbol.toUpperCase().replace(/\.FRED$/, '');

/** As far back as Yahoo goes. Four hours and weeks are put together from these. */
const YAHOO_BARS = { OneMinute: ['1m', '7d'], FiveMinutes: ['5m', '60d'], FifteenMinutes: ['15m', '60d'], OneHour: ['1h', '2y'], OneDay: ['1d', '10y'] } as const;
/** Size and days back. The other lengths are put together from these. */
const CNBC_SIZES = { OneMinute: ['1M', 5], FiveMinutes: ['5M', 60], OneHour: ['1H', 730] } as const;
const GATE_BARS: Record<BaseInterval, string> = { OneMinute: '1m', FiveMinutes: '5m', FifteenMinutes: '15m', OneHour: '1h', FourHours: '4h', OneDay: '1d', OneWeek: '7d' };

/** Yahoo still lists shares and funds that are gone, with their last price */
const GONE = 14 * DAY;

/** previous = the close of the day before */
export type ExternalQuote = Quote & { previous: number | null };

const exact = (n: number) => Number(n.toPrecision(8));
const gatePair = (symbol: string) => `${symbol.toUpperCase().replace(/\.GATE$/, '')}_USDT`;

/** Prices of tickers that eToro doesn't have (shared/external.ts). Yahoo's feed is undocumented, so it may change or stop. */
export class External {
  private bars = new Map<string, { until: number; value: Promise<Candle[]> }>();
  private latest = new Map<string, { quote: ExternalQuote | null; at: number }>();
  private refreshing: Promise<void> | null = null;

  private tokens: IndexCoop | null;
  private fred: Fred | null;
  private caps: MarketCap | null;
  private vix: VixFutures | null;
  private breadth: Breadth | null;
  /** For Fear & Greed: the S&P 500's members and FRED */
  get sources() { return { breadth: this.breadth, fred: this.fred }; }
  private world: World | null;

  /** store = for Index Coop's tokens, market caps and FRED, which are missing without one; FRED also without its key. broker = for the VIX futures. */
  constructor(private fetcher: typeof fetch = fetch, private now = () => Date.now(), store?: HoldingStore & SettingStore, fredKey = '', broker?: Pick<Broker, 'findMany' | 'quotes' | 'candles'>) {
    this.vix = store && broker ? new VixFutures(fetcher, now, store, broker) : null;
    this.breadth = store ? new Breadth(fetcher, now, store) : null;
    this.caps = store ? new MarketCap(fetcher, now, store) : null;
    this.fred = store && fredKey ? new Fred(fetcher, now, store, fredKey) : null;
    this.world = store && this.fred ? new World(fetcher, now, store, (id) => this.fred!.points(id)) : null;
    this.tokens = store ? new IndexCoop(fetcher, now, store, (coin, interval, count, before) => this.gateBars(`${coin}.GATE`, interval, count, before)) : null;
  }

  /** null = there is no such thing */
  private async get(url: string): Promise<any> {
    const source = url.startsWith(YAHOO) ? 'Yahoo Finance' : url.startsWith(GATE) ? 'Gate.io' : url.startsWith(FED) ? 'The New York Fed' : 'CNBC';
    let res: Response;
    let data: any;
    try {
      res = await this.fetcher(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(10_000) });
      data = await res.json();
    } catch { throw new BrokerError(`${source} could not be read.`, 502); }
    if (res.status === 404 || res.status === 400) return null;
    if (!res.ok) throw new BrokerError(`${source} could not be read (HTTP ${res.status}).`, 502);
    return data;
  }

  private warsawFound = new Map<string, { until: number; value: Promise<Instrument[]> }>();

  /** Warsaw shares that Yahoo finds by a ticker or a name (the user's wish: all that it has). Kept for an hour. */
  warsaw(text: string): Promise<Instrument[]> {
    const q = text.toUpperCase().replace(/\.(WA?)?$/, '');
    if (q.length < 2) return Promise.resolve([]);
    const kept = this.warsawFound.get(q);
    if (kept && kept.until > this.now()) return kept.value;
    const value = this.get(`${YAHOO}/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=20&newsCount=0&listsCount=0`).then((data) => (data?.quotes ?? [])
      .filter((r: any) => r.quoteType === 'EQUITY' && sourceOf(String(r.symbol)) === 'Yahoo Finance' && /\.WA$/.test(r.symbol))
      .map((r: any): Instrument => ({ id: EXTERNAL_ID, symbol: String(r.symbol), name: String(r.longname || r.shortname || r.symbol), market: 'stock' })));
    this.warsawFound.set(q, { until: this.now() + 3_600_000, value });
    // A failure isn't kept
    value.catch(() => this.warsawFound.delete(q));
    return value;
  }

  /** What can be searched for by name */
  catalog(): Instrument[] {
    const tokens = this.tokens ? ['BTC3X', 'BTC2X', 'ETH3X', 'ETH2X'].map((s) => ({ symbol: s, name: this.tokens!.name(s)! })) : [];
    return [...namedSymbols().filter((s) => (this.fred || !(Object.hasOwn(ESTIMATES, s) || Object.hasOwn(WORLD, s) || Object.hasOwn(CHANGES, s))) && (this.breadth || !isBreadth(s))).map((s) => ({ symbol: s, name: indexName(s) ?? CAPS[s.replace(/\.CAP$/, '')] ?? s.replace(/\.YF$/, '') })), ...tokens].map((i) => ({ ...i, id: EXTERNAL_ID, market: 'stock' as const }));
  }

  async findInstrument(symbol: string): Promise<Instrument | null> {
    const s = symbol.toUpperCase();
    if (sourceOf(s) === 'Central banks and OECD') return this.world && { id: EXTERNAL_ID, symbol: s, name: indexName(s)!, market: 'always' };
    if (isBreadth(s)) return this.breadth && { id: EXTERNAL_ID, symbol: s, name: indexName(s)!, market: 'stock' };
    if (sourceOf(s) === 'Yahoo Finance') {
      const meta = (await this.yahooMeta([s])).get(s);
      return meta && this.now() / 1000 - meta.regularMarketTime < GONE ? { id: EXTERNAL_ID, symbol: s, name: indexName(s) ?? String(meta.longName ?? meta.shortName ?? s).replace(/ D\.WIND PLN$/, ''), market: isCommodity(s) ? 'always' : 'stock' } : null;
    }
    if (sourceOf(s) === 'New York Fed') return { id: EXTERNAL_ID, symbol: s, name: indexName(s)!, market: 'always' };
    if (sourceOf(s) === 'CoinMarketCap') {
      const name = await this.caps?.name(s);
      return name ? { id: EXTERNAL_ID, symbol: s, name, market: 'always' } : null;
    }
    if (sourceOf(s) === 'FRED') {
      const name = await this.fred?.name(fredId(s));
      return name ? { id: EXTERNAL_ID, symbol: s, name, market: 'always' } : null;
    }
    if (sourceOf(s) === 'eToro and Cboe') return this.vix && { id: EXTERNAL_ID, symbol: s, name: indexName(s)!, market: 'always' };
    if (sourceOf(s) === 'CNBC') return { id: EXTERNAL_ID, symbol: s, name: indexName(s)!, market: 'stock' };
    const token = sourceOf(s) === 'Index Coop' ? this.tokens?.name(s) : null;
    if (token) return { id: EXTERNAL_ID, symbol: s, name: token, market: 'always' };
    if (sourceOf(s) === 'Gate.io') {
      const pair = await this.get(`${GATE}/currency_pairs/${gatePair(s)}`);
      return pair?.id && pair.trade_status !== 'untradable' ? { id: EXTERNAL_ID, symbol: s, name: String(pair.base_name || pair.base), market: 'always' } : null;
    }
    return null;
  }

  /** Spot gas is calculated from the future that ends next, and Yahoo's newest fed funds price can be of a later month */
  private yahooName = (symbol: string) => (symbol.toUpperCase() === GAS ? frontGas(this.now()).yahoo : symbol.toUpperCase() === FUNDS_FUTURE ? frontFunds(this.now()).yahoo : yahooSymbol(symbol));

  /** By the symbol here */
  private async yahooMeta(symbols: string[]): Promise<Map<string, any>> {
    const found = new Map<string, any>();
    const own = new Map(symbols.map((s) => [this.yahooName(s), s.toUpperCase()]));
    // More at once are refused
    for (let i = 0; i < symbols.length; i += 20) {
      const data = await this.get(`${YAHOO}/v7/finance/spark?symbols=${symbols.slice(i, i + 20).map((s) => encodeURIComponent(this.yahooName(s))).join(',')}&range=1d&interval=1d`);
      for (const r of data?.spark?.result ?? []) {
        const meta = r.response?.[0]?.meta;
        if (meta?.regularMarketPrice > 0) found.set(own.get(String(r.symbol).toUpperCase()) ?? '', meta);
      }
    }
    return found;
  }

  /** What is known now: the others' prices must not wait for these. Newer ones are fetched meanwhile. */
  quotes(symbols: string[]): ExternalQuote[] {
    const old = symbols.filter((s) => this.now() - (this.latest.get(s)?.at ?? -Infinity) > FRESH[sourceOf(s)!]);
    if (old.length) this.refreshing ??= this.refresh(old).finally(() => { this.refreshing = null; });
    return symbols.flatMap((s) => this.latest.get(s)?.quote ?? []);
  }

  private async refresh(symbols: string[]) {
    // After a failure the old price stays, with its time
    const keep = (s: string, quote?: ExternalQuote) => this.latest.set(s, { quote: quote ?? this.latest.get(s)?.quote ?? null, at: this.now() });
    // Those that load in the background are looked at again soon, so that their first value doesn't take a minute
    const soon = (s: string) => { const l = this.latest.get(s)!; if (!l.quote) l.at = this.now() - FRESH[sourceOf(s)!] + 5000; };
    for (const s of symbols.filter(isBreadth)) {
      const q = this.breadth?.latest(s);
      keep(s, q ? { symbol: s, bid: q.value, ask: q.value, time: new Date(q.time * 1000).toISOString(), delayed: false, previous: q.previous } : undefined);
      soon(s);
    }
    const yahoo = symbols.filter((s) => sourceOf(s) === 'Yahoo Finance' && !isBreadth(s));
    const metas = yahoo.length ? await this.yahooMeta(yahoo).catch(() => new Map<string, any>()) : new Map<string, any>();
    for (const s of yahoo) {
      const m = metas.get(s.toUpperCase());
      if (!m) { keep(s); continue; }
      const price = exact(m.regularMarketPrice);
      const percent = m.regularMarketChangePercent;
      const previous = typeof percent === 'number' && percent > -100 ? price / (1 + percent / 100) : null;
      const time = new Date(m.regularMarketTime * 1000).toISOString();
      if (s.toUpperCase() === GAS) {
        // Without the futures' history it isn't the spot price
        const gas = await this.gas().catch(() => null);
        const today = Math.floor(m.regularMarketTime / DAY) * DAY;
        const before = gas?.days.findLast((d) => d.time < today)?.time;
        const spot = gas && gasPrice(price - below(gas.rolls, today));
        keep(s, spot ? { symbol: s, bid: spot, ask: spot, time, delayed: true, previous: previous && before ? previous - below(gas.rolls, before) : null } : undefined);
        continue;
      }
      keep(s, { symbol: s, bid: price, ask: price, time, delayed: minutesLate(s) > 0, previous });
    }
    for (const s of symbols.filter((x) => sourceOf(x) === 'CoinMarketCap')) {
      const q = this.caps?.latest(s.toUpperCase());
      keep(s, q ? { symbol: s, bid: q.value, ask: q.value, time: new Date(q.time * 1000).toISOString(), delayed: false, previous: q.previous } : undefined);
    }
    for (const s of symbols.filter((x) => sourceOf(x) === 'FRED')) {
      const found = this.fred?.latest(fredId(s));
      keep(s, found ? { symbol: s, bid: found.last.value, ask: found.last.value, time: new Date(found.last.time * 1000).toISOString(), delayed: false, previous: found.previous?.value ?? null } : undefined);
      soon(s);
    }
    for (const s of symbols.filter((x) => sourceOf(x) === 'Central banks and OECD')) {
      // The first time takes some seconds, and the other prices must not wait for it
      const points = await Promise.race([this.world?.points(s).catch(() => []) ?? [], new Promise<Point[]>((r) => setTimeout(() => r([]), 500))]);
      const [before, last] = points.slice(-2);
      keep(s, last && { symbol: s, bid: last.value, ask: last.value, time: new Date(last.time * 1000).toISOString(), delayed: false, previous: before.value });
      soon(s);
    }
    for (const s of symbols.filter((x) => sourceOf(x) === 'New York Fed')) {
      const [before, last] = (await this.fedRates(`${FED}/last/5.json`).catch(() => [])).slice(-2);
      keep(s, last && { symbol: s, bid: last.value, ask: last.value, time: new Date(last.time * 1000).toISOString(), delayed: false, previous: before.value });
    }
    for (const s of symbols.filter((x) => sourceOf(x) === 'eToro and Cboe')) {
      const q = await this.vix?.quote(s).catch(() => null);
      keep(s, q ? { symbol: s, ...q, delayed: false } : undefined);
    }
    const yields = symbols.filter((s) => sourceOf(s) === 'CNBC');
    if (yields.length) {
      const data = await this.get(`${CNBC}?symbols=${yields.map(cnbcSymbol).join('%7C')}&requestMethod=itv&noform=1&partnerId=2&fund=1&exthrs=1&output=json`).catch(() => null);
      const found = new Map<string, any>([data?.FormattedQuoteResult?.FormattedQuote ?? []].flat().map((q: any) => [q.symbol, q]));
      for (const s of yields) {
        const q = found.get(cnbcSymbol(s)!);
        // Written 4.772%
        const [price, previous, time] = [parseFloat(q?.last), parseFloat(q?.previous_day_closing), Date.parse(String(q?.last_time).replace(/([+-]\d\d)(\d\d)$/, '$1:$2'))];
        keep(s, price > 0 && time ? { symbol: s, bid: price, ask: price, time: new Date(time).toISOString(), delayed: false, previous: previous > 0 ? previous : null } : undefined);
      }
    }
    for (const s of symbols.filter((x) => sourceOf(x) === 'Gate.io')) {
      const days = await this.gateBars(s, 'OneDay', 2).catch(() => []);
      const [last, before] = [days.at(-1), days.at(-2)];
      keep(s, last && { symbol: s, bid: last.close, ask: last.close, time: new Date(this.now()).toISOString(), delayed: false, previous: before?.close ?? null });
    }
    for (const s of symbols.filter((x) => sourceOf(x) === 'Index Coop')) {
      // The first time takes a minute or so, and the other prices must not wait for it
      void this.tokens?.update(s.toUpperCase()).catch(() => {});
      const q = await this.tokens?.quote(s.toUpperCase()).catch(() => null);
      keep(s, q ? { symbol: s, bid: q.price, ask: q.price, time: new Date(this.now()).toISOString(), delayed: false, previous: q.previous } : undefined);
    }
  }

  async candles({ symbol }: Instrument, interval: BaseInterval, count: number): Promise<Candle[]> {
    const source = sourceOf(symbol)!;
    const [key, now] = [`${symbol}|${interval}`, this.now()];
    // The page asks every few seconds
    for (const [k, b] of this.bars) if (b.until < now) this.bars.delete(k);
    let cached = this.bars.get(key);
    if (!cached) {
      // CNBC sends a megabyte of bars
      cached = { until: now + (source === 'CNBC' ? 60_000 : FRESH[source]), value: source === 'Central banks and OECD' ? this.figures(symbol).then((p) => steps(p, interval, this.now())) : source === 'eToro and Cboe' ? this.vix?.bars(symbol, interval) ?? Promise.resolve([]) : source === 'CoinMarketCap' ? this.caps?.bars(symbol.toUpperCase(), interval) ?? Promise.resolve([]) : source === 'FRED' ? this.fred?.bars(fredId(symbol), interval) ?? Promise.resolve([]) : source === 'New York Fed' ? this.fedBars(interval) : source === 'CNBC' ? this.cnbcBars(symbol, interval) : source === 'Index Coop' ? this.tokens?.bars(symbol.toUpperCase(), interval) ?? Promise.resolve([]) : source === 'Gate.io' ? this.gateBars(symbol, interval, 1000) : isBreadth(symbol) ? this.breadth?.bars(symbol, interval) ?? Promise.resolve([]) : symbol.toUpperCase() === GAS ? this.gasBars(interval) : symbol.toUpperCase() === FUNDS_FUTURE ? this.fundsBars(interval) : this.yahooBars(symbol, interval) };
      this.bars.set(key, cached);
      cached.value.catch(() => this.bars.delete(key));
    }
    // In a formula, the others' bars can be further apart than these, which are at every moment
    return (await cached.value).slice((source === 'New York Fed' || source === 'FRED' || source === 'Central banks and OECD') && INTERVALS[interval].seconds < DAY ? -3000 : -count);
  }

  private async gateBars(symbol: string, interval: BaseInterval, count: number, before?: number): Promise<Candle[]> {
    // With a time, Gate.io wants both ends instead of a number
    const range = before ? `from=${before - count * INTERVALS[interval].seconds}&to=${before - INTERVALS[interval].seconds}` : `limit=${count}`;
    const rows: string[][] = await this.get(`${GATE}/candlesticks?currency_pair=${gatePair(symbol)}&interval=${GATE_BARS[interval]}&${range}`) ?? [];
    return rows.map(([time, , close, high, low, open, volume]) => ({ time: Number(time), open: Number(open), high: Number(high), low: Number(low), close: Number(close), volume: Number(volume) }))
      .filter((c) => c.close > 0).sort((a, b) => a.time - b.time);
  }

  /** The oldest first; time = midnight UTC of the day it is for */
  private async fedRates(url: string): Promise<Point[]> {
    const rows: any[] = (await this.get(url))?.refRates ?? [];
    return rows.filter((r) => typeof r.percentRate === 'number').map((r) => ({ time: Date.parse(r.effectiveDate) / 1000, value: r.percentRate })).sort((a, b) => a.time - b.time);
  }

  private allRates: { until: number; value: Promise<Point[]> } | null = null;
  private fedPoints(): Promise<Point[]> {
    if (!this.allRates || this.allRates.until < this.now()) {
      const day = new Date(this.now()).toISOString().slice(0, 10);
      const value = this.fedRates(`${FED}/search.json?startDate=2000-07-03&endDate=${day}&type=rate`);
      this.allRates = { until: this.now() + FRESH['New York Fed'], value };
      value.catch(() => { this.allRates = null; });
    }
    return this.allRates.value;
  }

  private async fedBars(interval: BaseInterval): Promise<Candle[]> { return steps(await this.fedPoints(), interval, this.now()); }

  /** Economic data as published, without the bars in between */
  async figures(symbol: string): Promise<Point[]> {
    if (sourceOf(symbol) === 'Central banks and OECD') return this.world?.points(symbol) ?? [];
    return sourceOf(symbol) === 'New York Fed' ? this.fedPoints() : await this.fred?.points(fredId(symbol)) ?? [];
  }

  private async cnbcRows(symbol: string, size: string, days: number): Promise<{ date: string; bar: Candle }[]> {
    const day = (ms: number) => `${new Date(ms).toISOString().slice(0, 10).replaceAll('-', '')}000000`;
    const data = await this.get(`${CNBC_BARS}/${cnbcSymbol(symbol)}/${size}/${day(this.now() - days * DAY * 1000)}/${day(this.now() + 2 * DAY * 1000)}/adjusted/EST5EDT.json`);
    return (data?.barData?.priceBars ?? []).flatMap((b: any) => {
      const close = Number(b.close);
      if (!(close > 0)) return [];
      // In many older days only the close is known, and the rest is 0
      const [open, high, low] = [b.open, b.high, b.low].map((x) => (Number(x) > 0 ? Number(x) : close));
      return [{ date: String(b.tradeTime), bar: { time: Math.floor(Number(b.tradeTimeinMills) / 1000), open, high: Math.max(open, high, close), low: Math.min(open, low, close), close } }];
    });
  }

  /** years = enough for the 1000 bars that the page asks for at most */
  private async cnbcBars(symbol: string, interval: BaseInterval, years = 5): Promise<Candle[]> {
    if (interval === 'OneWeek') return join(await this.cnbcBars(symbol, 'OneDay', 20), (c) => weekOf(c.time), (_, week) => (week * 7 + 4) * DAY);
    if (interval === 'FifteenMinutes') return group(await this.cnbcBars(symbol, 'FiveMinutes'), INTERVALS.FifteenMinutes.seconds);
    if (interval === 'FourHours') return group(await this.cnbcBars(symbol, 'OneHour'), INTERVALS.FourHours.seconds);
    if (interval !== 'OneDay') {
      const [size, back] = CNBC_SIZES[interval];
      const bars = (await this.cnbcRows(symbol, size, back)).map((r) => r.bar);
      if (interval !== 'OneHour' || !olderAtYahoo(symbol)) return bars;
      // CNBC keeps hours for about three months, Yahoo for two years
      const older = await this.yahooBars(symbol, interval).catch(() => []);
      return [...older.filter((b) => b.time < (bars[0]?.time ?? Infinity)), ...bars];
    }
    const days = (await this.cnbcRows(symbol, '1D', years * 365)).map(({ date, bar }) => ({ ...bar, time: Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`) / 1000 }));
    // Today is missing there. A trading day begins in New York's evening before.
    const hours = (await this.cnbcRows(symbol, '1H', 10)).map(({ date, bar }) => ({ ...bar, time: Date.parse(`${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${date.slice(8, 10)}:00:00Z`) / 1000 + 6 * 3600 }));
    return [...days, ...group(hours, DAY).filter((d) => d.time > (days.at(-1)?.time ?? 0))];
  }

  private futures: { until: number; name: string; value: Promise<{ days: Candle[]; rolls: Roll[] }> } | null = null;
  /** Days of the gas futures, and how far the next one was above the last each month */
  private gas() {
    const { yahoo } = frontGas(this.now());
    if (!this.futures || this.futures.until < this.now() || this.futures.name !== yahoo) {
      const value = (async () => {
        const [days, own] = [await this.yahooBars(GAS, 'OneDay'), await this.yahooBars(GAS, 'OneDay', yahoo)];
        if (!days.length || !own.length) throw new BrokerError('Yahoo Finance could not be read.', 502);
        return { days, rolls: rolls(days, own, this.now()) };
      })();
      this.futures = { until: this.now() + 600_000, name: yahoo, value };
      value.catch(() => { this.futures = null; });
    }
    return this.futures.value;
  }

  private async gasBars(interval: BaseInterval): Promise<Candle[]> {
    if (interval === 'FourHours') return group(await this.gasBars('OneHour'), INTERVALS.FourHours.seconds);
    if (interval === 'OneWeek') return join(await this.gasBars('OneDay'), (c) => weekOf(c.time), (_, week) => (week * 7 + 4) * DAY);
    const gas = await this.gas();
    const front = frontGas(this.now());
    const [joined, own] = [await this.yahooBars(GAS, interval), await this.yahooBars(GAS, interval, front.yahoo)];
    const now = front.start + DAY;
    const bars = [...joined.filter((b) => b.time < now), ...own.filter((b) => b.time >= now)];
    return interval === 'OneDay' ? spotDays(bars, gas.rolls) : spotHours(bars, gas.days, gas.rolls);
  }

  private async fundsBars(interval: BaseInterval): Promise<Candle[]> {
    if (interval === 'FourHours') return group(await this.fundsBars('OneHour'), INTERVALS.FourHours.seconds);
    if (interval === 'OneWeek') return join(await this.fundsBars('OneDay'), (c) => weekOf(c.time), (_, week) => (week * 7 + 4) * DAY);
    const { yahoo, start } = frontFunds(this.now());
    const [joined, own] = [await this.yahooBars(FUNDS_FUTURE, interval), await this.yahooBars(FUNDS_FUTURE, interval, yahoo)];
    return fundsBars(joined, own, start, interval === 'OneDay' ? undefined : await this.yahooBars(FUNDS_FUTURE, 'OneDay'));
  }

  private async yahooBars(symbol: string, interval: BaseInterval, name = yahooSymbol(symbol)): Promise<Candle[]> {
    if (interval === 'FourHours') return group(await this.yahooBars(symbol, 'OneHour', name), INTERVALS.FourHours.seconds);
    if (interval === 'OneWeek') return join(await this.yahooBars(symbol, 'OneDay', name), (c) => weekOf(c.time), (_, week) => (week * 7 + 4) * DAY);
    const [size, range] = YAHOO_BARS[interval];
    const found = (await this.get(`${YAHOO}/v8/finance/chart/${encodeURIComponent(name)}?range=${range}&interval=${size}`))?.chart?.result?.[0];
    const q = found?.indicators?.quote?.[0];
    // The offset is today's, so in the other half of the year days that begin at midnight would be an hour into the day before
    const offset = interval === 'OneDay' ? Number(found?.meta?.gmtoffset ?? 0) + 3600 : 0;
    const bars = (found?.timestamp ?? []).flatMap((t: number, i: number): Candle[] => {
      const [open, high, low, close] = [q?.open?.[i], q?.high?.[i], q?.low?.[i], q?.close?.[i]];
      if (![open, high, low, close].every((n) => n > 0)) return [];
      return [{ time: t + offset, open: exact(open), high: exact(high), low: exact(low), close: exact(close), ...(q.volume?.[i] ? { volume: q.volume[i] } : {}) }];
    });
    // The newest price comes as a bar of its own, which belongs to the one before
    const grouped = group(bars, INTERVALS[interval].seconds);
    // Of Warsaw's and some other indices Yahoo has no days but today, only hours of the last two years
    return interval === 'OneDay' && grouped.length < 5 ? group(await this.yahooBars(symbol, 'OneHour', name), DAY) : grouped;
  }
}

const group = (bars: Candle[], seconds: number) => join(bars, (c) => Math.floor(c.time / seconds), (_, k) => k * seconds);
