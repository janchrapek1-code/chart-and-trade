import type { Account, BaseInterval, Candle, ClosedPosition, CloseResult, Instrument, Leverages, MarketKind, OrderRequest, PendingOrder, Position, Quote, SearchResult, Side } from '../shared/types';
import { INTERVALS, MAX_HISTORY } from '../shared/types';
import { marginForStop } from '../shared/positions';
import { BrokerError, type Broker, type Closing, type CloseStatus, type Levels, type OrderStatus } from './broker';

// The position in this list is the instrument's id, so only add at the end
const MARKET: [symbol: string, name: string, base: number, decimals: number, type: string][] = [
  ['AAPL', 'Apple', 230, 2, 'Stocks'], ['MSFT', 'Microsoft', 450, 2, 'Stocks'], ['NVDA', 'NVIDIA', 180, 2, 'Stocks'], ['TSLA', 'Tesla', 320, 2, 'Stocks'],
  ['BTC', 'Bitcoin', 95000, 2, 'Crypto'], ['ETH', 'Ethereum', 3400, 2, 'Crypto'], ['EURUSD', 'EUR/USD', 1.12, 5, 'Forex'], ['GOLD', 'Gold', 3300, 2, 'Commodity'],
  ['AMZN', 'Amazon', 220, 2, 'Stocks'], ['GOOGL', 'Alphabet (Google)', 200, 2, 'Stocks'], ['META', 'Meta Platforms', 650, 2, 'Stocks'],
  ['JPM', 'JPMorgan Chase', 290, 2, 'Stocks'], ['KO', 'Coca-Cola', 70, 2, 'Stocks'], ['DIS', 'Walt Disney', 115, 2, 'Stocks'],
  ['SPY', 'SPDR S&P 500', 620, 2, 'ETF'], ['QQQ', 'Invesco QQQ', 550, 2, 'ETF'],
  ['SOL', 'Solana', 170, 2, 'Crypto'], ['GBPUSD', 'GBP/USD', 1.33, 5, 'Forex'], ['USDJPY', 'USD/JPY', 148, 3, 'Forex'], ['SILVER', 'Silver', 38, 3, 'Commodity'],
];
const DAY = 86400;
// [period in seconds, relative size]: from slow trends down to one-minute wiggles
const WAVES = [
  [200 * DAY, 0.15], [37 * DAY, 0.06], [6.3 * DAY, 0.025], [0.9 * DAY, 0.01],
  [9100, 0.004], [1700, 0.002], [310, 0.0008], [47, 0.0003],
];

/** Invented but repeatable prices: the same symbol and moment always give the same price. */
export function simPrice(id: number, t: number): number {
  const [, , base, decimals] = MARKET[id - 1];
  const x = WAVES.reduce((sum, [period, size], i) => sum + size * Math.sin((2 * Math.PI * t) / period + id * 1.7 + i * i * id), 0);
  return Number((base * Math.exp(x)).toFixed(decimals));
}

/** Invented volume with a daily rhythm. As on eToro, currencies and crypto have none. */
function simVolume(id: number, t: number, step: number) {
  if (MARKET[id - 1][4] === 'Forex' || MARKET[id - 1][4] === 'Crypto') return undefined;
  return Math.round(step * 20 * (1.5 + Math.sin((2 * Math.PI * t) / DAY + id) + 0.4 * Math.sin(t / 777 + id)));
}

const askPrice = (id: number, bid: number) => Number((bid * 1.0002).toFixed(MARKET[id - 1][3]));

const marketOf = (type: string): MarketKind => (type === 'Stocks' || type === 'ETF' ? 'us' : 'always');

interface SimOrder { order: PendingOrder; instrumentId: number; fromAbove: boolean }
interface SimPosition { position: Position; instrumentId: number }
/** Everything the simulated account needs to continue after a restart */
export interface SimState {
  cash: number; nextId: number;
  /** Missing in accounts from before there was a history */
  closed?: ClosedPosition[];
  orders: [string, SimOrder][]; positions: [string, SimPosition][]; done: [string, OrderStatus][]; byRequest: [string, string][];
}

export class SimBroker implements Broker {
  private cash = 100_000;
  private nextId = 1;
  private orders = new Map<string, SimOrder>();
  private positions = new Map<string, SimPosition>();
  /** The newest first */
  private closed: ClosedPosition[] = [];
  private done = new Map<string, OrderStatus>();
  private byRequest = new Map<string, string>();

  constructor(private now = () => Date.now() / 1000, saved?: SimState | null, private save: (s: SimState) => void = () => {}) {
    if (!saved) return;
    this.cash = saved.cash;
    this.nextId = saved.nextId;
    this.orders = new Map(saved.orders);
    this.positions = new Map(saved.positions);
    this.closed = saved.closed ?? [];
    this.done = new Map(saved.done);
    this.byRequest = new Map(saved.byRequest);
  }

  private changed() {
    this.save({
      cash: this.cash, nextId: this.nextId, closed: this.closed,
      orders: [...this.orders], positions: [...this.positions], done: [...this.done], byRequest: [...this.byRequest],
    });
  }

  async findInstrument(symbol: string): Promise<Instrument | null> {
    const i = MARKET.findIndex(([s]) => s === symbol.toUpperCase());
    return i < 0 ? null : { id: i + 1, symbol: MARKET[i][0], name: MARKET[i][1], market: marketOf(MARKET[i][4]) };
  }
  async findMany(symbols: string[]): Promise<SearchResult[]> {
    return MARKET.flatMap(([symbol, name, , , type], i) => (symbols.some((s) => s.toUpperCase() === symbol) ? [{ id: i + 1, symbol, name, type, market: marketOf(type) }] : []));
  }
  async describe(ids: number[]): Promise<Instrument[]> {
    return ids.flatMap((id) => (MARKET[id - 1] ? [{ id, symbol: MARKET[id - 1][0], name: MARKET[id - 1][1], market: marketOf(MARKET[id - 1][4]) }] : []));
  }
  /** US shares close on weekdays at 21:00 UTC (16:00 in New York in winter), the others at midnight */
  async closings(): Promise<Closing[]> {
    return MARKET.map(([, , , , type], i) => {
      const us = marketOf(type) === 'us';
      let at = Math.floor((this.now() - (us ? 21 * 3600 : 0)) / DAY) * DAY + (us ? 21 * 3600 : 0);
      while (us && new Date(at * 1000).getUTCDay() % 6 === 0) at -= DAY;
      const price = simPrice(i + 1, at);
      return { id: i + 1, official: price, price, date: new Date((at - 1) * 1000).toISOString().slice(0, 10) };
    });
  }

  async search(text: string): Promise<SearchResult[]> {
    const wanted = text.toLowerCase();
    const all = MARKET.map(([symbol, name, , , type], i) => ({ id: i + 1, symbol, name, type }));
    const starts = (r: SearchResult) => r.symbol.toLowerCase().startsWith(wanted);
    return all.filter((r) => r.symbol.toLowerCase().includes(wanted) || r.name.toLowerCase().includes(wanted))
      .sort((a, b) => Number(starts(b)) - Number(starts(a)));
  }

  async candles({ id }: Instrument, interval: BaseInterval, count: number): Promise<Candle[]> {
    const step = INTERVALS[interval].seconds;
    const now = this.now();
    const current = Math.floor(now / step) * step;
    return Array.from({ length: count }, (_, i) => {
      const time = current - (count - 1 - i) * step;
      const prices = Array.from({ length: 13 }, (_, k) => simPrice(id, Math.min(time + (k * step) / 12, now)));
      return { time, open: prices[0], high: Math.max(...prices), low: Math.min(...prices), close: prices[12], volume: simVolume(id, time, step) };
    });
  }

  async quotes(instruments: Instrument[]): Promise<Quote[]> {
    const t = this.now();
    return instruments.map(({ id, symbol }) => {
      const bid = simPrice(id, t);
      return { symbol, bid, ask: askPrice(id, bid), time: new Date(t * 1000).toISOString(), delayed: false };
    });
  }

  /** Fill touched orders, and close positions that reached their stop loss or take profit. */
  tick() {
    const t = this.now();
    let changed = false;
    for (const [orderId, { order, instrumentId, fromAbove }] of [...this.orders]) {
      const price = simPrice(instrumentId, t);
      if (fromAbove ? price > order.triggerRate : price < order.triggerRate) continue;
      changed = true;
      this.open(orderId, price);
    }
    for (const [key, { position: p, instrumentId }] of this.positions) {
      const price = simPrice(instrumentId, t);
      const dir = p.side === 'buy' ? 1 : -1;
      const stopped = p.stopLoss !== undefined && (price - p.stopLoss) * dir <= 0;
      const profited = p.takeProfit !== undefined && (price - p.takeProfit) * dir >= 0;
      if (!stopped && !profited) continue;
      changed = true;
      this.settle(key, price);
    }
    if (changed) this.changed();
  }

  private open(orderId: string, price: number) {
    const { order: { symbol, side, amount, stopLoss, takeProfit, leverage = 1 }, instrumentId } = this.orders.get(orderId)!;
    this.orders.delete(orderId);
    this.done.set(orderId, { orderId, state: 'filled' });
    this.positions.set(orderId, {
      instrumentId,
      position: { positionId: orderId, symbol, side, openRate: price, amount, units: (amount * leverage) / price, leverage, stopLoss, takeProfit, opened: new Date(this.now() * 1000).toISOString() },
    });
  }

  /** Closes a position at this price, and returns the profit */
  private settle(key: string, closeRate: number) {
    const { position: p, instrumentId } = this.positions.get(key)!;
    const profit = (closeRate - p.openRate) * (p.side === 'buy' ? 1 : -1) * p.units;
    this.positions.delete(key);
    this.cash += p.amount + profit;
    const closed = new Date(this.now() * 1000).toISOString();
    this.closed = [{
      positionId: p.positionId, symbol: p.symbol, name: MARKET[instrumentId - 1][1], side: p.side, leverage: p.leverage ?? 1, units: p.units, amount: p.amount,
      openRate: p.openRate, closeRate, opened: p.opened ?? closed, closed, profit, fees: 0,
    }, ...this.closed].slice(0, MAX_HISTORY);
    return profit;
  }

  async history(since?: string): Promise<ClosedPosition[]> {
    this.tick();
    return since ? this.closed.filter((c) => c.closed.slice(0, 10) >= since) : this.closed;
  }

  async account(): Promise<Account> {
    this.tick();
    return {
      cash: this.cash, copyProfit: 0,
      invested: [...this.orders.values()].reduce((n, o) => n + o.order.amount, 0) + [...this.positions.values()].reduce((n, p) => n + p.position.amount, 0),
      orders: [...this.orders.values()].map((o) => o.order),
      positions: [...this.positions.values()].map((p) => ({ ...p.position, name: MARKET[p.instrumentId - 1][1], leverage: p.position.leverage ?? 1, fees: 0, conversion: 1 })),
    };
  }

  async leverages(): Promise<Record<Side, Leverages['options']>> {
    const all = (one: number) => [1, 2, 5, 10, 20].map((leverage) => ({ leverage, minAmount: 10, maxLoss: leverage === 1 ? one : 0.5 }));
    return { buy: all(1), sellShort: all(0.5) };
  }

  async placeOrder(request: OrderRequest, instrument: Instrument) {
    const existing = this.byRequest.get(request.requestId);
    if (existing) return { orderId: existing };
    if (request.amount > this.cash) throw new BrokerError('Not enough simulated cash for this order.', 400);
    const { requestId, alarm: _, market, ...details } = request;
    const orderId = `sim-${this.nextId++}`;
    this.cash -= request.amount;
    this.byRequest.set(requestId, orderId);
    this.orders.set(orderId, {
      order: { ...details, orderId, created: new Date(this.now() * 1000).toISOString() },
      instrumentId: instrument.id,
      fromAbove: simPrice(instrument.id, this.now()) > request.triggerRate,
    });
    if (market) this.open(orderId, simPrice(instrument.id, this.now()));
    this.changed();
    return { orderId };
  }

  async cancelOrder(orderId: string) {
    const found = this.orders.get(orderId);
    if (!found) throw new BrokerError('That order is no longer pending.', 409);
    this.orders.delete(orderId);
    this.cash += found.order.amount;
    this.done.set(orderId, { orderId, state: 'cancelled' });
    this.changed();
  }

  async editPosition(positionId: string, { stopLoss, takeProfit }: Levels) {
    const found = this.positions.get(positionId);
    if (!found) throw new BrokerError('That position is already closed.', 409);
    // Like eToro, a stop loss past the limit moves money from the cash into the position; the simulator also gives it back
    const p = found.position;
    const margin = stopLoss === undefined ? 0 : Math.round(marginForStop(p, stopLoss) * 100) / 100;
    const more = margin - (p.addedMargin ?? 0);
    if (more > this.cash) throw new BrokerError(`That stop loss needs $${more.toFixed(2)} more margin, which is more than the simulated cash.`, 400);
    this.cash -= more;
    found.position = { ...found.position, stopLoss, takeProfit, amount: found.position.amount + more, addedMargin: margin || undefined };
    this.changed();
  }

  async closePosition(positionId: string): Promise<CloseResult> {
    const found = this.positions.get(positionId);
    if (!found) throw new BrokerError('That position is already closed.', 409);
    const { position: p, instrumentId } = found;
    // A buy is sold at the bid, a short is bought back at the ask: the same prices as the profit shown on the page
    const bid = simPrice(instrumentId, this.now());
    const closeRate = p.side === 'buy' ? bid : askPrice(instrumentId, bid);
    const profit = this.settle(positionId, closeRate);
    this.changed();
    return { state: 'closed', symbol: p.symbol, closeRate, profit, estimate: false };
  }

  /** Never needed: the simulator closes at once */
  async closeStatus(): Promise<CloseStatus> { return { state: 'closed' }; }

  async findOrder(order: OrderRequest): Promise<string | null> { return this.byRequest.get(order.requestId) ?? null; }

  async orderStatus(orderId: string): Promise<OrderStatus | null> {
    return this.orders.has(orderId) ? { orderId, state: 'pending' } : (this.done.get(orderId) ?? null);
  }
}
