// Volume of coins, which eToro lacks: from the biggest exchange that has the coin at eToro's price. The page asks by itself
// (public data, no key). Only the pair is sent, nothing of the user.
import { INTERVALS, type Candle, type Interval } from '../shared/types';

type Size = '1m' | '5m' | '15m' | '1h' | '4h' | '1d';
const SIZES: Partial<Record<Interval, Size>> = { OneMinute: '1m', FiveMinutes: '5m', FifteenMinutes: '15m', OneHour: '1h', FourHours: '4h' };
const SECONDS: Record<Size, number> = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };
/** time = when the exchange's bar began, in UTC seconds. dollars = for the pane (null = no rate for them), coins = what VWAP weights by. */
type Row = [time: number, dollars: number | null, coins: number];
/** As the exchange has it: coins = in the pair's first coin, money = the same trades in what they were paid in */
type Traded = [time: number, coins: number, money: number];
interface Exchange {
  name: string;
  /** Bars that one request gives at most */
  most: number;
  prices: (get: Get) => Promise<Map<string, number>>;
  /** Those that began up to `to` (seconds), in any order */
  rows: (get: Get, base: string, quote: string, size: Size, to?: number) => Promise<Traded[]>;
}
type Get = (url: string) => Promise<any>;

const getJson: Get = async (url) => {
  const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`${new URL(url).hostname} answered ${response.status}`);
  return response.json();
};
const list = (value: unknown): any[] => {
  if (!Array.isArray(value)) throw new Error('The exchange sent something else than expected');
  return value;
};

/** The biggest first, by spot volume (November 2026). Binance alone is about as big as the next few together. */
export const EXCHANGES: Exchange[] = [
  {
    name: 'Binance', most: 1000,
    prices: async (get) => new Map(list(await get('https://data-api.binance.vision/api/v3/ticker/price')).map((x) => [x.symbol, +x.price])),
    rows: async (get, base, quote, size, to) => list(await get(`https://data-api.binance.vision/api/v3/klines?symbol=${base}${quote}&interval=${size}&limit=1000${to === undefined ? '' : `&endTime=${to * 1000}`}`))
      .map((x) => [x[0] / 1000, +x[5], +x[7]]),
  },
  {
    name: 'OKX', most: 300,
    prices: async (get) => new Map(list((await get('https://www.okx.com/api/v5/market/tickers?instType=SPOT')).data).map((x) => [x.instId.replace('-', ''), +x.last])),
    rows: async (get, base, quote, size, to) => {
      const bar = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1H', '4h': '4H', '1d': '1Dutc' }[size];
      return list((await get(`https://www.okx.com/api/v5/market/history-candles?instId=${base}-${quote}&bar=${bar}&limit=300${to === undefined ? '' : `&after=${to * 1000 + 1}`}`)).data).map((x) => [x[0] / 1000, +x[5], +x[7]]);
    },
  },
  {
    name: 'Bybit', most: 1000,
    prices: async (get) => new Map(list((await get('https://api.bybit.com/v5/market/tickers?category=spot')).result?.list).map((x) => [x.symbol, +x.lastPrice])),
    rows: async (get, base, quote, size, to) => {
      const bar = { '1m': '1', '5m': '5', '15m': '15', '1h': '60', '4h': '240', '1d': 'D' }[size];
      return list((await get(`https://api.bybit.com/v5/market/kline?category=spot&symbol=${base}${quote}&interval=${bar}&limit=1000${to === undefined ? '' : `&end=${to * 1000}`}`)).result?.list).map((x) => [x[0] / 1000, +x[5], +x[6]]);
    },
  },
  {
    name: 'Gate', most: 1000,
    prices: async (get) => new Map(list(await get('https://api.gateio.ws/api/v4/spot/tickers')).map((x) => [x.currency_pair.replace('_', ''), +x.last])),
    rows: async (get, base, quote, size, to) => list(await get(`https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=${base}_${quote}&interval=${size}&limit=1000${to === undefined ? '' : `&to=${to}`}`))
      .map((x) => [+x[0], +x[6], +x[1]]),
  },
];

/** The pairs that could be this ticker. eToro has some coins by the million (SHIBxM). */
export function pairsOf(symbol: string): { base: string; quote: string; units: number }[] {
  const coin = symbol.replace(/\.GATE$/i, '');
  const million = /^[A-Z0-9]+xM$/.test(coin);
  const base = (million ? coin.slice(0, -2) : coin).toUpperCase();
  if (!/^[A-Z0-9]+$/.test(base)) return [];
  const units = million ? 1e6 : 1;
  const cross = /^([A-Z0-9]{2,})(BTC|ETH|EUR)$/.exec(base);
  return [{ base, quote: 'USDT', units }, ...(cross ? [{ base: cross[1], quote: cross[2], units }] : [])];
}

/** Coins with the same letters differ far more, the prices of one coin less than 1 % (50 checked on 2026-12-15) */
const NEAR = 0.05;
/** A page is 300 bars or more: enough for the 5000 bars of eToro's and older ones */
const MAX_PAGES = 40;
const PRICES_FOR = 10 * 60_000;

/** USDT counts as a dollar. What another coin paid for is at that coin's average price in the same bar (paidIn = its bars). */
function inDollars(got: Traded[], quote: string, paidIn: Traded[]): Row[] {
  if (quote === 'USDT') return got.map(([time, coins, money]) => [time, money, coins]);
  const rate = new Map(paidIn.flatMap(([time, coins, money]) => (coins > 0 ? [[time, money / coins] as const] : [])));
  return got.map(([time, coins, money]) => [time, rate.has(time) ? money * rate.get(time)! : null, coins]);
}

/** Where it is from, and what it has */
export interface CoinVolume {
  exchange: string; base: string; quote: string; size: Size;
  rows: Row[];
  /** Nothing older is to be had */
  first: boolean;
}

export class VolumeSource {
  private prices = new Map<string, { at: number; map: Promise<Map<string, number>> }>();

  constructor(private get: Get = getJson, private now = () => Date.now()) {}

  private pricesOf(exchange: Exchange) {
    let kept = this.prices.get(exchange.name);
    if (!kept || this.now() - kept.at > PRICES_FOR) {
      const map = exchange.prices(this.get);
      kept = { at: this.now(), map };
      this.prices.set(exchange.name, kept);
      map.catch(() => { if (this.prices.get(exchange.name)?.map === map) this.prices.delete(exchange.name); });
    }
    return kept.map;
  }

  /**
   * Volume since `from`, or null if no exchange has this coin at this price. before = what is here already: only what is
   * missing is asked for, at the exchange it is from. An error if none has it and one of them didn't answer.
   */
  async load(symbol: string, interval: Interval, price: number, from: number, before?: CoinVolume | null): Promise<CoinVolume | null> {
    const size = SIZES[interval] ?? '1d';
    if (before?.size === size) {
      const exchange = EXCHANGES.find((x) => x.name === before.exchange)!;
      return this.complete(exchange, before, from);
    }
    let failed: unknown = null;
    for (const exchange of EXCHANGES) {
      try {
        const prices = await this.pricesOf(exchange);
        for (const { base, quote, units } of pairsOf(symbol)) {
          const there = prices.get(base + quote);
          if (!there || Math.abs((there * units) / price - 1) > NEAR) continue;
          const found = await this.complete(exchange, { exchange: exchange.name, base, quote, size, rows: [], first: false }, from);
          // A pair that no longer trades keeps its last price in the list
          const newest = found.rows.at(-1)?.[0];
          if (newest === undefined || this.now() / 1000 - newest > 3 * Math.max(SECONDS[size], SECONDS['1d'])) continue;
          return found;
        }
      } catch (e) { failed = e; }
    }
    if (failed) throw failed;
    return null;
  }

  private async complete(exchange: Exchange, have: CoinVolume, from: number): Promise<CoinVolume> {
    const { base, quote, size } = have;
    const all = new Map(have.rows.map((row) => [row[0], row]));
    const newest = have.rows.at(-1)?.[0] ?? null;
    let first = have.first;
    let to: number | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      let got: Traded[];
      let paidIn: Traded[] = [];
      try {
        got = await exchange.rows(this.get, base, quote, size, to);
        if (quote !== 'USDT' && got.length) paidIn = await exchange.rows(this.get, quote, 'USDT', size, to);
      } catch (e) {
        // Gate answers 400 beyond its last 10,000 bars
        if (to !== undefined && exchange.name === 'Gate' && /answered 400/.test(String(e))) { first = true; break; }
        throw e;
      }
      for (const row of inDollars(got, quote, paidIn)) all.set(row[0], row);
      let oldest = got.reduce((t, [time]) => Math.min(t, time), Infinity);
      if (page === 0 && newest !== null) {
        // The newest are here. Older ones are asked for only if the chart has some.
        if (oldest <= newest + SECONDS[size]) oldest = Math.min(oldest, have.rows[0][0]);
        if (oldest <= from || (first && oldest <= have.rows[0][0])) break;
      } else {
        if (got.length < exchange.most) { first = true; break; }
        if (oldest <= from) break;
      }
      if (!Number.isFinite(oldest)) break;
      to = oldest - 1;
    }
    return { ...have, first, rows: [...all.values()].sort((a, b) => a[0] - b[0]) };
  }
}

/** The exchange's bars added up for each bar of the chart that their middle is in */
export function volumePerBar(bars: Candle[], interval: Interval, volume: CoinVolume, what: 'dollars' | 'coins' = 'dollars'): (number | null)[] {
  const half = SECONDS[volume.size] / 2;
  // Months differ in length
  const longest = INTERVALS[interval].seconds * 1.1;
  const sums: (number | null)[] = bars.map(() => null);
  let i = 0;
  for (const [time, dollars, coins] of volume.rows) {
    const amount = what === 'coins' ? coins : dollars;
    const middle = time + half;
    if (amount === null || !bars.length || middle < bars[0].time) continue;
    while (i + 1 < bars.length && bars[i + 1].time <= middle) i++;
    if (middle < bars[i].time + longest) sums[i] = (sums[i] ?? 0) + amount;
  }
  return sums;
}
