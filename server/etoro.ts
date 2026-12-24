import { caller, noteRequest } from './requestLog';
import { randomUUID } from 'node:crypto';
import {
  type Account, type EtoroNotification, type BaseInterval, type Candle, type ClosedPosition, type CloseResult, type Instrument, type Leverages, type MarketKind, type OrderRequest, type Quote, type SearchResult, type Side, type About, type EtoroList } from '../shared/types';
import { BrokerError, type Broker, type CashTransfer, type Closing, type CloseStatus, type Levels, type LogoSource, type OrderState, type OrderStatus } from './broker';

const BASE = 'https://public-api.etoro.com';

// Order status ids from eToro's orders:lookup reference. Anything not listed is still in progress.
const FINAL_STATES: Record<number, OrderState> = {
  3: 'filled', 4: 'rejected', 7: 'cancelled', 8: 'cancelled', 9: 'filled', 10: 'filled',
};

/** eToro's times are in UTC, but not all of them say so */
const utc = (s: unknown) => (typeof s !== 'string' || !s ? undefined : /Z$|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);
/** Nasdaq, NYSE and Cboe, whose shares eToro also trades outside regular hours */
const US_EXCHANGES = new Set([4, 5, 20]);
const marketOf = (r: any): MarketKind => (!/stock|etf/i.test(r.type ?? '') ? 'always' : US_EXCHANGES.has(r.exchangeId) ? 'us' : 'stock');
const optional = (n: unknown) => (typeof n === 'number' && n > 0 ? n : undefined);
/** A stop loss or take profit in the history. Without one eToro sends a placeholder such as 0.0001, far from any real price. */
const level = <K extends string>(key: K, rate: unknown, open: number): { [k in K]?: number } =>
  (typeof rate === 'number' && rate > open / 1000 && rate < open * 1000 ? { [key]: rate } as { [k in K]: number } : {});

export type Environment = 'demo' | 'real';
/** What lets a key trade with the real account: one of them is enough (api-portal.etoro.com, December 2026) */
const REAL_WRITE = ['etoro-public:trade.real:write', 'etoro-public:real:write'];

/** The price of a price alert is only in the text, such as "$AAPL just hit 340.0000" */
export function reachedAlerts(list: EtoroNotification[]) {
  return list.filter((n) => n.type === 'PriceAlert' && n.symbol).map((n) => {
    const price = Number(/\d[\d.,]*(?=\D*$)/.exec(n.text.replace(`$${n.symbol}`, ''))?.[0].replace(/,(?=\d{3}(\D|$))/g, '').replace(/\.$/, ''));
    return { id: n.id, symbol: n.symbol!, ...(price > 0 ? { price } : {}), reached: n.time, unread: n.unread };
  });
}

/** Closed positions asked for at once */
const HISTORY_PAGE = 1000;
/** A limit on pages, in case eToro keeps answering */
const MAX_PAGES = 200;

/** Client for eToro's public API, for one of the two accounts. The requests are the same, only their paths differ. */
export class EtoroBroker implements Broker {
  private byId = new Map<number, Instrument>();
  private images = new Map<string, LogoSource>();
  /** Of the prices and bars (market data), by their newest answer's headers: the account's requests have limits of their own. */
  private left: { count: number; until: number } | null = null;

  constructor(private apiKey: string, private userKey: string, private fetcher: typeof fetch = fetch, private pollMs = 1000, readonly env: Environment = 'demo') {}

  /** Paths of the account's own data, which differ between the two accounts (api-portal.etoro.com, December 2026) */
  private paths() {
    const real = this.env === 'real';
    return {
      pnl: `/api/v1/trading/info/${this.env}/pnl`,
      portfolio: `/api/v1/trading/info/${this.env}/portfolio`,
      history: `/api/v1/trading/info/${this.env}/trade/history`,
      lookup: real ? '/api/v2/trading/info/orders:lookup' : '/api/v2/trading/info/demo/orders:lookup',
      closeOrders: `/api/v1/trading/info/${this.env}/close-orders`,
      eligibility: `/api/v2/trading/info/${real ? '' : 'demo/'}eligibility`,
      orders: `/api/v2/trading/execution/${real ? '' : 'demo/'}orders`,
      positions: `/api/v2/trading/${real ? '' : 'demo/'}positions`,
      close: `/api/v1/trading/execution/${real ? '' : 'demo/'}market-close-orders/positions`,
    };
  }

  spare() { return this.left && this.left.until > Date.now() ? this.left.count : Infinity; }

  /** Whether the key may trade with the real account, which eToro says itself. The demo account is this app's normal one. */
  async canTrade() {
    if (this.env === 'demo') return true;
    const { scopes } = await this.request('GET', '/api/v1/me');
    return Array.isArray(scopes) && REAL_WRITE.some((s) => scopes.includes(s));
  }

  private async request(method: string, path: string, opts: { body?: unknown; requestId?: string } = {}): Promise<any> {
    const write = method !== 'GET';
    let res: Response;
    let text: string;
    const from = caller();
    const note = (status: number, header: (name: string) => string | null = () => null) => noteRequest({
      at: Date.now(), env: this.env, method, path, status, ...from, limit: header('ratelimit-limit'), remaining: header('ratelimit-remaining'), reset: header('ratelimit-reset'),
    });
    try {
      res = await this.fetcher(BASE + path, {
        method,
        headers: {
          'x-api-key': this.apiKey,
          'x-user-key': this.userKey,
          'x-request-id': opts.requestId ?? randomUUID(),
          ...(opts.body ? { 'content-type': 'application/json' } : {}),
        },
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: AbortSignal.timeout(15_000),
      });
      text = await res.text();
      note(res.status, (name) => res.headers?.get?.(name) ?? null);
      const [count, seconds] = ['ratelimit-remaining', 'ratelimit-reset'].map((h) => res.headers?.get?.(h) ?? null);
      if (count !== null && seconds !== null && path.includes('/market-data/')) this.left = { count: Number(count), until: Date.now() + Number(seconds) * 1000 };
    } catch {
      note(0);
      throw new BrokerError('eToro could not be reached.', 504, write);
    }
    let data: any = null;
    try { data = JSON.parse(text); } catch { /* handled below */ }
    if (!res.ok) {
      const detail = data?.errorMessage ?? data?.detail ?? data?.title ?? `HTTP ${res.status}`;
      if (write && [401, 403].includes(res.status)) throw new BrokerError(`eToro refused this: the key may not trade with the ${this.env} account (${detail}).`, 403);
      const status = [400, 404, 429].includes(res.status) ? res.status : 502;
      // The page offers the log of requests beside this wording
      const limited = res.status === 429 && !/too many requests/i.test(detail) ? 'Too many requests: ' : '';
      throw new BrokerError(`eToro: ${limited}${detail}`, status, write && res.status >= 500);
    }
    if (data === null) throw new BrokerError('eToro sent an unreadable answer.', 502, write);
    return data;
  }

  private keepImages(results: any[]) {
    for (const r of results) if (r.symbol && r.image?.uri) this.images.set(r.symbol, { url: r.image.uri, background: r.image.backgroundColor });
  }
  async logos(symbols: string[]) {
    const missing = symbols.filter((s) => !this.images.has(s));
    for (let i = 0; i < missing.length; i += 150) await this.instruments(`symbols=${missing.slice(i, i + 150).map(encodeURIComponent).join(',')}&pageSize=1000`);
    return this.images;
  }

  private async instruments(query: string): Promise<SearchResult[]> {
    try {
      const data = await this.request('GET', `/api/v2/market-data/instruments?${query}`);
      this.keepImages(data.results ?? []);
      const found: SearchResult[] = (data.results ?? []).filter((r: any) => r.symbol).map((r: any) => ({ id: r.instrumentId, symbol: r.symbol, name: r.displayName ?? r.symbol, type: r.type ?? '', market: marketOf(r) }));
      found.forEach(({ type: _, ...i }) => this.byId.set(i.id, i));
      return found;
    } catch (e) {
      if (e instanceof BrokerError && e.status === 404) return [];
      throw e;
    }
  }

  async expiries(symbols: string[]) {
    try {
      const data = await this.request('GET', `/api/v2/market-data/instruments?symbols=${symbols.map(encodeURIComponent).join(',')}&pageSize=100`);
      return (data.results ?? []).flatMap((r: any) => (r.symbol && utc(r.expirationDateTime) ? [{ symbol: r.symbol as string, expires: utc(r.expirationDateTime)! }] : []));
    } catch (e) {
      if (e instanceof BrokerError && e.status === 404) return [];
      throw e;
    }
  }

  async watchlists(): Promise<EtoroList[]> {
    // eToro gives at most the first 100 of a list at once
    const data = await this.request('GET', '/api/v1/watchlists?itemsPerPageForSingle=100&ensureBuiltinWatchlists=false');
    return (data?.watchlists ?? []).map((w: any) => {
      const items = (w.items ?? []).filter((i: any) => i.itemType === 'Instrument' && i.market?.symbolName)
        .map((i: any) => ({ symbol: String(i.market.symbolName), name: String(i.market.displayName ?? i.market.symbolName) }));
      // Traders that are followed are in the lists too: the number counts only what could be instruments
      const users = (w.items?.length ?? 0) - items.length;
      return { id: String(w.watchlistId), name: String(w.name), total: Math.max(items.length, Number(w.totalItems ?? 0) - users), items };
    });
  }

  async about(symbol: string): Promise<About | null> {
    const data = await this.request('GET', `/api/v1/market-data/search?internalSymbolFull=${encodeURIComponent(symbol)}`);
    const found = (data?.items ?? []).find((i: any) => String(i.internalSymbolFull).toUpperCase() === symbol.toUpperCase());
    if (!found) return null;
    const of = (...keys: string[]) => keys.map((k) => found[k]).find((v) => typeof v === 'string' && v.trim()) as string | undefined;
    const text = of('longBusinessDescription-TTM', 'longBusinessDescription-Annual', 'longBio-en-us', 'longBio-en-gb', 'shortBio-en-us', 'shortBio-en-gb');
    if (!text) return null;
    const employees = Number(found['numberOfEmployees-TTM'] ?? found['numberOfEmployees-Annual']);
    const site = of('website-TTM', 'website-Annual', 'cryptoWebSite');
    const founded = of('companyFoundedDate-TTM', 'companyFoundedDate-Annual');
    const ceo = of('ceO-TTM', 'ceO-Annual');
    const industry = of('internalStockIndustryName');
    return {
      text: text.trim(), ...(site && /^https?:\/\//i.test(site) ? { website: site } : {}), ...(employees > 0 ? { employees } : {}),
      ...(founded ? { founded } : {}), ...(ceo ? { ceo } : {}), ...(industry ? { industry } : {}),
    };
  }

  async findInstrument(symbol: string) {
    const wanted = symbol.toUpperCase();
    let found = (await this.instruments(`symbols=${encodeURIComponent(wanted)}`)).filter((i) => i.symbol.toUpperCase() === wanted);
    // Some shares are listed twice, and only one of them has prices
    if (found.length > 1) found = [...await this.priced(found), ...found];
    return found.length ? this.byId.get(found[0].id)! : null;
  }

  private async priced<T extends Instrument>(found: T[]): Promise<T[]> {
    const ids = new Set<number>();
    for (let i = 0; i < found.length; i += 500) {
      const data = await this.request('GET', `/api/v2/market-data/rates?instrumentIds=${found.slice(i, i + 500).map((x) => x.id).join(',')}`);
      for (const r of data.results ?? []) if (Number(r.bid) > 0) ids.add(r.instrumentId);
    }
    return found.filter((i) => ids.has(i.id));
  }

  async findMany(symbols: string[]) {
    const found: SearchResult[] = [];
    for (let i = 0; i < symbols.length; i += 150) {
      found.push(...await this.instruments(`symbols=${symbols.slice(i, i + 150).map(encodeURIComponent).join(',')}&pageSize=1000`));
    }
    return this.priced(found);
  }

  async listed(symbols: string[]) {
    return this.instruments(`symbols=${symbols.slice(0, 150).map(encodeURIComponent).join(',')}&pageSize=1000`);
  }

  /** Not through instruments(), which would keep all 60,000 and their logos in memory */
  async listedPage(token: string): Promise<{ items: SearchResult[]; next: string | null }> {
    const data = await this.request('GET', `/api/v2/market-data/instruments?pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
    const items = (data.results ?? []).filter((r: any) => r.symbol).map((r: any) => ({ id: r.instrumentId, symbol: r.symbol, name: r.displayName ?? r.symbol, type: r.type ?? '', market: marketOf(r) }));
    return { items, next: data.pagination?.hasNext ? String(data.pagination.nextPageToken) : null };
  }

  async describe(ids: number[]): Promise<Instrument[]> {
    const found: Instrument[] = [];
    for (let i = 0; i < ids.length; i += 100) found.push(...await this.instruments(`instrumentsIds=${ids.slice(i, i + 100).join(',')}`));
    return found.map((i) => this.byId.get(i.id)!);
  }

  async closings(): Promise<Closing[]> {
    const data = await this.request('GET', '/api/v1/market-data/instruments/history/closing-price');
    const all: any[] = Array.isArray(data) ? data : Object.values(data ?? {}).find(Array.isArray) ?? [];
    return all.flatMap((x: any) => {
      const { price, date } = x.closingPrices?.daily ?? {};
      if (!(price > 0 && date)) return [];
      const longer = (c: any) => (c?.price > 0 && c.date ? { price: c.price, date: String(c.date).slice(0, 10) } : undefined);
      const [week, month] = [longer(x.closingPrices.weekly), longer(x.closingPrices.monthly)];
      return [{ id: x.instrumentId, price, date: String(date).slice(0, 10), official: x.officialClosingPrice > 0 ? x.officialClosingPrice : price, ...(week && { week }), ...(month && { month }) }];
    });
  }

  async search(text: string): Promise<SearchResult[]> {
    if (!text) return [];
    const data = await this.request('GET', `/api/v2/market-data/instruments/search?query=${encodeURIComponent(text)}&limit=50`);
    this.keepImages(data.results ?? []);
    return (data.results ?? []).filter((r: any) => r.symbol)
      .map((r: any) => ({ id: r.instrumentId, symbol: r.symbol, name: r.displayName ?? r.symbol, type: r.type ?? '' }));
  }

  halfHours(instrument: Instrument) { return this.candles(instrument, 'ThirtyMinutes', 1000); }

  async candles({ id }: Instrument, interval: BaseInterval | 'ThirtyMinutes', count: number): Promise<Candle[]> {
    const data = await this.request('GET', `/api/v1/market-data/instruments/${id}/history/candles/desc/${interval}/${count}`);
    const byTime = new Map<number, Candle>();
    for (const c of data.candles?.[0]?.candles ?? []) {
      const time = Math.floor(Date.parse(c.fromDate) / 1000);
      byTime.set(time, { time, open: c.open, high: c.high, low: c.low, close: c.close, ...(c.volume ? { volume: c.volume } : {}) });
    }
    return [...byTime.values()].sort((a, b) => a.time - b.time);
  }

  /**
   * Only the real account's, and only those through eToro Money: its transfers to the trading platform's deposit account and
   * from its withdrawal account. Deposits by card or bank straight into the trading account are in no endpoint of eToro's public
   * API (api-portal.etoro.com, December 2026).
   */
  async cashTransfers(): Promise<CashTransfer[]> {
    if (this.env !== 'real') return [];
    const { balances } = await this.request('GET', '/api/v1/balances/cash?includeZeroBalances=true');
    const found: CashTransfer[] = [];
    for (const { accountId } of balances ?? []) {
      let token = '';
      for (let page = 0; page < 50; page++) {
        const r = await this.request('GET', `/api/v1/money/accounts/cash/${encodeURIComponent(accountId)}/transactions?pageSize=500${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
        for (const t of r.results ?? []) {
          if (t.status !== 'settled' || t.transactionType !== 'internalTransfer' || !/^eToro Trading/i.test(t.counterparty?.name ?? '')) continue;
          const amount = Math.abs(Number(t.amount));
          if (amount > 0) found.push({ time: utc(t.postedAt)!, kind: t.direction === 'debit' ? 'deposit' : 'withdrawal', amount, currency: t.currency, source: 'eToro Money' });
        }
        token = r.pagination?.hasNext ? r.pagination.nextPageToken : '';
        if (!token) break;
      }
    }
    return found.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
  }

  async quotes(instruments: Instrument[]): Promise<Quote[]> {
    if (!instruments.length) return [];
    const symbols = new Map(instruments.map((i) => [i.id, i.symbol]));
    const data = await this.request('GET', `/api/v2/market-data/rates?instrumentIds=${[...symbols.keys()].join(',')}`);
    return (data.results ?? []).filter((r: any) => symbols.has(r.instrumentId)).map((r: any) => ({
      symbol: symbols.get(r.instrumentId)!, bid: Number(r.bid), ask: Number(r.ask), time: utc(r.date) ?? '', delayed: r.quoteType === 'delayed',
    }));
  }

  /** All of eToro's in-app notifications, the newest first */
  async notifications(): Promise<EtoroNotification[]> {
    const { messages } = await this.request('GET', '/api/v1/notifications/messages');
    return (messages ?? []).flatMap((m: any): EtoroNotification[] => {
      const symbol = new URLSearchParams(String(m.actionLink ?? '').split('?')[1]).get('InstrumentSymbol') ?? m.imageTitle;
      const time = Date.parse(utc(m.publishDate) ?? '');
      if (!m.messageId || !time) return [];
      return [{
        // eToro escapes some characters as if for Markdown, such as "TP \\@ 73.6"
        id: String(m.messageId), type: String(m.notificationType ?? ''), text: String(m.message ?? '').replace(/\\+(?=[^\w\s])/g, ''), time, unread: m.readStatus === 'New', read: m.readStatus === 'Read',
        ...(symbol ? { symbol: String(symbol) } : {}), ...(typeof m.actionLink === 'string' && m.actionLink ? { link: m.actionLink } : {}),
      }];
    });
  }

  async reachedAlerts() {
    return reachedAlerts(await this.notifications());
  }

  private async portfolio(): Promise<any> {
    const { clientPortfolio } = await this.request('GET', this.paths().portfolio);
    if (!clientPortfolio) throw new BrokerError('eToro sent a portfolio in an unexpected format.');
    return clientPortfolio;
  }

  async account(): Promise<Account> {
    // The portfolio, with the exchange rate for each position's profit
    const { clientPortfolio: p } = await this.request('GET', this.paths().pnl);
    if (!p) throw new BrokerError('eToro sent a portfolio in an unexpected format.');
    const orders: any[] = p.orders ?? [];
    const positions: any[] = p.positions ?? [];
    const missing = [...new Set([...orders, ...positions].map((x) => x.instrumentID))].filter((id) => !this.byId.has(id));
    if (missing.length) await this.instruments(`instrumentsIds=${missing.join(',')}`);
    const closing = new Set((p.ordersForClose ?? []).map((x: any) => x.positionID));
    const common = (x: any) => ({
      symbol: this.byId.get(x.instrumentID)?.symbol ?? `#${x.instrumentID}`,
      side: x.isBuy ? ('buy' as const) : ('sellShort' as const),
      amount: x.amount,
      // Without a stop loss eToro still sends a placeholder rate such as 0.0001
      stopLoss: x.isNoStopLoss ? undefined : optional(x.stopLossRate),
      takeProfit: x.isNoTakeProfit ? undefined : optional(x.takeProfitRate),
    });
    const sum = (list: any[] | undefined, value: (x: any) => number | undefined): number => (list ?? []).reduce((n, x) => n + (value(x) ?? 0), 0);
    const opening = (p.ordersForOpen ?? []).filter((o: any) => !o.mirrorID);
    const ordered = sum(opening, (o) => o.amount) + sum(orders, (o) => o.amount);
    // The formulas of eToro's guides "Calculate available cash", "… total invested" and "… profit/loss"
    return {
      cash: p.credit - ordered,
      invested: sum(positions, (x) => x.amount) + ordered + sum(opening, (o) => o.totalExternalCosts)
        + sum(p.mirrors, (m) => sum(m.positions, (x) => x.amount) + (m.availableAmount ?? 0) - (m.closedPositionsNetProfit ?? 0)),
      copyProfit: sum(p.mirrors, (m) => sum(m.positions, (x) => x.unrealizedPnL?.pnL) + (m.closedPositionsNetProfit ?? 0)),
      orders: orders.map((o) => ({ ...common(o), orderId: String(o.orderID), triggerRate: o.rate, created: utc(o.openDateTime), ...(o.leverage ? { leverage: o.leverage } : {}) })),
      positions: positions.map((x) => ({ ...common(x), positionId: String(x.positionID), ...(x.orderID ? { orderId: String(x.orderID) } : {}), ...(x.openPositionActionType === 11 ? { staking: true } : {}), openRate: x.openRate, units: x.units, opened: utc(x.openDateTime),
        name: this.byId.get(x.instrumentID)?.name, leverage: x.leverage, conversion: x.unrealizedPnL?.closeConversionRate ?? x.openConversionRate ?? 1,
        profit: x.unrealizedPnL?.pnL,
        // Adding margin raises the amount above what it was opened with
        ...(typeof x.initialAmountInDollars === 'number' && x.amount - x.initialAmountInDollars > 0.005 ? { addedMargin: Math.round((x.amount - x.initialAmountInDollars) * 100) / 100 } : {}),
        fees: (x.totalFees ?? 0) + (x.totalExternalFees ?? 0) + (x.totalExternalTaxes ?? 0),
        closing: closing.has(x.positionID) })),
    };
  }

  async history(from?: string): Promise<ClosedPosition[]> {
    const get = (since: string, page: number) => this.request('GET', `${this.paths().history}?minDate=${since}&page=${page}&pageSize=${HISTORY_PAGE}`);
    // The documentation allows less than a year, but eToro answers for all years (tried in December 2026)
    let since = from ?? '2007-01-01';
    const first = await get(since, 1).catch((e) => {
      if (from || !(e instanceof BrokerError) || ![400, 404].includes(e.status)) throw e;
      since = new Date(Date.now() - 364 * 86_400_000).toISOString().slice(0, 10);
      return get(since, 1);
    });
    if (!Array.isArray(first)) throw new BrokerError('eToro sent the history in an unexpected format.');
    // eToro pages the history, and a page has a few less than asked for, so ask until a page brings nothing new
    const all: any[] = [...first];
    const seen = new Set(first.map((x) => `${x.positionId}|${x.closeTimestamp}`));
    for (let page = 2; first.length && page <= MAX_PAGES; page++) {
      const more = await get(since, page);
      const fresh = Array.isArray(more) ? more.filter((x) => !seen.has(`${x.positionId}|${x.closeTimestamp}`)) : [];
      if (!fresh.length) break;
      fresh.forEach((x) => seen.add(`${x.positionId}|${x.closeTimestamp}`));
      all.push(...fresh);
    }
    const missing = [...new Set(all.map((x) => x.instrumentId))].filter((id) => !this.byId.has(id));
    if (missing.length) await this.describe(missing);
    return all.map((x): ClosedPosition => ({
      positionId: String(x.positionId), symbol: this.byId.get(x.instrumentId)?.symbol ?? `#${x.instrumentId}`, name: this.byId.get(x.instrumentId)?.name,
      side: x.isBuy ? 'buy' : 'sellShort', leverage: x.leverage ?? 1, units: x.units, amount: x.investment, openRate: x.openRate, closeRate: x.closeRate,
      opened: utc(x.openTimestamp)!, closed: utc(x.closeTimestamp)!, profit: x.netProfit, orderId: String(x.orderId),
      // eToro sends 0 here also for positions that did cost something (seen in December 2026)
      fees: x.fees > 0 ? x.fees : null,
      ...level('stopLoss', x.stopLossRate, x.openRate), ...level('takeProfit', x.takeProfitRate, x.openRate),
      ...(x.instrumentId >= 100_000 && (x.leverage ?? 1) === 1 && x.initialInvestment < 10 ? { staking: true } : {}),
    })).sort((a, b) => Date.parse(b.closed) - Date.parse(a.closed));
  }

  async openingFee(orderId: string, positionId: string) {
    let d: any;
    try {
      d = await this.request('GET', `${this.paths().lookup}?orderId=${encodeURIComponent(orderId)}`);
    } catch (e) {
      if (e instanceof BrokerError && [400, 404].includes(e.status)) return null;
      throw e;
    }
    const opening = d.positionExecutions?.find((p: any) => String(p.positionId) === positionId)?.openingData;
    return opening?.units > 0 && typeof opening.fees === 'number' ? { fee: opening.fees + (opening.taxes ?? 0), units: Number(opening.units) } : null;
  }

  /** Only a question, although it is a POST */
  async leverages(instrument: Instrument): Promise<Record<Side, Leverages['options']>> {
    const data = await this.request('POST', this.paths().eligibility, { body: { instrumentIds: [instrument.id] } });
    const configs: any[] = (data.eligibilities ?? []).find((e: any) => e.instrumentId === undefined || e.instrumentId === instrument.id)?.leverageConfigs ?? [];
    const options = (direction: string): Leverages['options'] => configs.filter((c) => String(c.direction).toLowerCase() === direction)
      .flatMap((c) => (c.leverageValues ?? []).map((n: unknown) => ({ leverage: Number(n), minAmount: Number(c.minPositionAmount ?? 0), maxLoss: c.maxStopLossPercentage > 0 ? Number(c.maxStopLossPercentage) / 100 : 0.5 })))
      .filter((o) => o.leverage >= 1).sort((a, b) => a.leverage - b.leverage);
    return { buy: options('long'), sellShort: options('short') };
  }

  async placeOrder(o: OrderRequest, instrument: Instrument) {
    const data = await this.request('POST', this.paths().orders, {
      requestId: o.requestId,
      body: {
        action: 'open', transaction: o.side, instrumentId: instrument.id,
        ...(o.market ? { orderType: 'mkt' } : { orderType: 'mit', triggerRate: o.triggerRate }),
        leverage: o.leverage ?? 1, amount: o.amount, orderCurrency: 'usd',
        ...(o.stopLoss !== undefined ? { stopLossRate: o.stopLoss, stopLossType: 'fixed' } : {}),
        ...(o.takeProfit !== undefined ? { takeProfitRate: o.takeProfit } : {}),
      },
    });
    if (data.orderId === undefined) throw new BrokerError('eToro did not return an order number.', 502, true);
    return { orderId: String(data.orderId) };
  }

  async cancelOrder(orderId: string) {
    await this.request('DELETE', `${this.paths().orders}/${encodeURIComponent(orderId)}`);
  }

  async editPosition(positionId: string, levels: Levels, current: Levels) {
    await this.request('PATCH', `${this.paths().positions}/${encodeURIComponent(positionId)}`, {
      body: {
        ...(levels.stopLoss === current.stopLoss ? {} : levels.stopLoss === undefined ? { clearStopLoss: true } : { stopLossRate: levels.stopLoss, stopLossType: 'fixed' }),
        ...(levels.takeProfit === current.takeProfit ? {} : levels.takeProfit === undefined ? { clearTakeProfit: true } : { takeProfitRate: levels.takeProfit }),
      },
    });
  }

  async closePosition(positionId: string): Promise<CloseResult> {
    const p = (await this.portfolio()).positions?.find((x: any) => String(x.positionID) === positionId);
    if (!p) throw new BrokerError('That position is no longer open on eToro.', 409);
    if (!this.byId.has(p.instrumentID)) await this.instruments(`instrumentsIds=${p.instrumentID}`).catch(() => []);
    const symbol = this.byId.get(p.instrumentID)?.symbol ?? `#${p.instrumentID}`;

    // UnitsToDeduct null = the whole position
    const data = await this.request('POST', `${this.paths().close}/${encodeURIComponent(positionId)}`, {
      body: { InstrumentID: p.instrumentID, UnitsToDeduct: null },
    });
    const id = data.orderForClose?.orderID;
    if (id === undefined) throw new BrokerError('eToro did not return a number for the close request.', 502, true);
    const closeOrderId = String(id);

    // The answer only means "received", so wait a few seconds for the result
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, this.pollMs));
      const s = await this.closeStatus(closeOrderId).catch((): CloseStatus => ({ state: 'pending' }));
      if (s.state === 'failed') throw new BrokerError(`eToro did not close the ${symbol} position: ${s.message}`, 400);
      if (s.state === 'closed' && s.rate !== undefined) {
        const profit = (s.rate - p.openRate) * (p.isBuy ? 1 : -1) * p.units * (s.conversionRate ?? 1);
        return { state: 'closed', symbol, closeRate: s.rate, profit, estimate: true };
      }
    }
    return { state: 'pending', symbol, closeOrderId };
  }

  async closeStatus(closeOrderId: string): Promise<CloseStatus> {
    let d: any;
    try {
      d = await this.request('GET', `${this.paths().closeOrders}/${encodeURIComponent(closeOrderId)}`);
    } catch (e) {
      // Not listed yet
      if (e instanceof BrokerError && e.status === 404) return { state: 'pending' };
      throw e;
    }
    if (d.statusID === 3) {
      const done = d.positions?.find((x: any) => typeof x.rate === 'number');
      return { state: 'closed', rate: done?.rate, conversionRate: done?.conversionRate ?? undefined };
    }
    if (d.statusID === 9 || d.statusID === 10) return { state: 'failed', message: 'only part of it was closed.' };
    if ([4, 7, 8].includes(d.statusID)) return { state: 'failed', message: d.errorMessage || 'the request was rejected, cancelled or expired.' };
    return { state: 'pending' };
  }

  /**
   * eToro's lookup by referenceId doesn't find "market if touched" orders, and repeating a request id creates a second
   * order (both tried on the demo account). So a lost order is recognised by its contents among the waiting orders.
   */
  async findOrder(order: OrderRequest, sentAt: number, isKnown: (orderId: string) => boolean): Promise<string | null> {
    const instrument = [...this.byId.values()].find((i) => i.symbol === order.symbol) ?? (await this.findInstrument(order.symbol));
    const { orders = [], ordersForOpen = [], positions = [] } = await this.portfolio();
    if (order.market) {
      // Waiting to be carried out, or a position already, whose amount can differ a little ($49.97 for $50)
      const sent = [...ordersForOpen, ...positions].find((o: any) => o.instrumentID === instrument?.id && o.isBuy === (order.side === 'buy')
        && Math.abs((o.initialAmountInDollars ?? o.amount) - order.amount) <= order.amount * 0.01 && Date.parse(utc(o.openDateTime) ?? '') >= sentAt - 10_000 && o.orderID && !isKnown(String(o.orderID)));
      return sent ? String(sent.orderID) : null;
    }
    const match = orders.find((o: any) => o.instrumentID === instrument?.id && o.isBuy === (order.side === 'buy')
      && Math.abs(o.rate - order.triggerRate) < 1e-6 && Math.abs(o.amount - order.amount) < 0.01
      && Date.parse(utc(o.openDateTime) ?? '') >= sentAt - 10_000 && !isKnown(String(o.orderID)));
    return match ? String(match.orderID) : null;
  }

  /**
   * Once the price touches the line, eToro opens the position under a new order number, and the lookup of the original
   * number keeps saying "PendingTriggeredRate" for good. Whether it still waits shows only in the portfolio's list.
   */
  async orderStatus(orderId: string): Promise<OrderStatus | null> {
    try {
      const d = await this.request('GET', `${this.paths().lookup}?orderId=${encodeURIComponent(orderId)}`);
      return {
        orderId, state: FINAL_STATES[d.status?.id] ?? 'pending', message: d.status?.errorMessage || undefined,
        waitsForTrigger: d.status?.id === 12,
      };
    } catch (e) {
      if (e instanceof BrokerError && e.status === 404) return null;
      throw e;
    }
  }
}
