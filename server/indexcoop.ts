import { INTERVALS, type BaseInterval, type Candle } from '../shared/types';
import { BrokerError } from './broker';
import { join, weekOf } from './candles';

const RPC = 'https://arb1.arbitrum.io/rpc';
/** Before the first of these tokens existed (April 2024) */
const FIRST_BLOCK = 200_000_000;
/** The node refuses more at once */
const MAX_BLOCKS = 9_999_000;
const ANCHOR = 1_000_000;
const [HOUR, DAY] = [3600, 86400];

const COLLATERAL_SET = '0x8133e2bf34edab764b55c59d1d41f9df637e7c22828bb6b0a9d55b429d008a97';
const DEBT_SET = '0x81a422e27f503e1b92cdb616a6e653aac10a8e0c3fa6832a58dc616c080fd7bd';
const USDC = '0xaf88d065e77c8cc2239327c5edb3a432268e5831';
const [BTC, ETH] = [
  { coin: 'BTC', collateral: '0x078f358208685046a11c85e8ad32895ded33a249', decimals: 8 },
  { coin: 'ETH', collateral: '0xe50fa9b3c56ffb159cb0fca61f5c9d750e8128c8', decimals: 18 },
];
/** Index Coop's leverage tokens on Arbitrum */
const TOKENS: Record<string, { address: string; name: string; coin: string; collateral: string; decimals: number }> = {
  BTC3X: { address: '0x3bdd0d5c0c795b2bf076f5c8f177c58e42bec0e6', name: 'Index Coop Bitcoin 3x', ...BTC },
  BTC2X: { address: '0xeb5be62e6770137beaa0cc712741165c594f59d7', name: 'Index Coop Bitcoin 2x', ...BTC },
  ETH3X: { address: '0xa0a17b2a015c14be846c5d309d076379ccdfa543', name: 'Index Coop Ethereum 3x', ...ETH },
  ETH2X: { address: '0x26d7d3728c6bb762a5043a1d0cef660988bca43c', name: 'Index Coop Ethereum 2x', ...ETH },
};

/** What one token holds (coins) and owes (dollars) from this time on, in UTC seconds */
export interface Holding { time: number; coins: number; debt: number }
export interface HoldingStore {
  holdings(symbol: string): Holding[];
  /** block = up to which everything is known */
  saveHoldings(symbol: string, list: Holding[], block: number): void;
  holdingsBlock(symbol: string): number | null;
}
type GateBars = (coin: string, interval: BaseInterval, count: number, before?: number) => Promise<Candle[]>;

const signed = (hex: string) => BigInt.asIntN(256, BigInt(`0x${hex.slice(-64)}`));
const round = (n: number) => Number(n.toPrecision(7));
const value = (h: Holding, price: number) => h.coins * price - h.debt;

/** The holding at a time: the last one that began by then */
function at(list: Holding[], time: number): Holding | null {
  let [low, high] = [0, list.length];
  while (low < high) { const mid = (low + high) >> 1; if (list[mid].time <= time) low = mid + 1; else high = mid; }
  return list[low - 1] ?? null;
}

/**
 * The token's bars from the coin's. A rebalance changes the leverage but not the value, so each end of a bar counts with what was held
 * then. In between, the milder of both is taken for high and low.
 */
export function tokenBars(bars: Candle[], list: Holding[], seconds: number): Candle[] {
  return bars.flatMap((b) => {
    const [from, to] = [at(list, b.time), at(list, b.time + seconds - 1)];
    if (!from || !to) return [];
    const [open, close] = [value(from, b.open), value(to, b.close)];
    const high = Math.max(open, close, Math.min(value(from, b.high), value(to, b.high)));
    const low = Math.min(open, close, Math.max(value(from, b.low), value(to, b.low)));
    return low > 0 ? [{ time: b.time, open: round(open), high: round(high), low: round(low), close: round(close) }] : [];
  });
}

/**
 * These tokens are hardly traded, but can be bought and redeemed for what they hold: coins on Aave minus a debt in USDC. Every change of
 * either is an event on the blockchain, so their value is known at any time. Index Coop rebalances when the leverage leaves a range,
 * at any hour (seen in 2026: about 2.6 to 3.6 for 3x), so there is no daily close of their own; days end at midnight UTC.
 */
export class IndexCoop {
  private updating = new Map<string, Promise<void>>();
  private updated = new Map<string, number>();
  private anchors = new Map<number, number>();
  private hours = new Map<string, Candle[]>();

  constructor(private fetcher: typeof fetch, private now: () => number, private store: HoldingStore, private gate: GateBars) {}

  name(symbol: string) { return TOKENS[symbol]?.name ?? null; }

  private async rpc(method: string, params: unknown[]): Promise<any> {
    try {
      const res = await this.fetcher(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(20_000) });
      const data: any = await res.json();
      if (data?.result == null) throw new Error();
      return data.result;
    } catch { throw new BrokerError('The Arbitrum blockchain could not be read.', 502); }
  }

  private async blockTime(block: number): Promise<number> {
    const known = this.anchors.get(block);
    if (known) return known;
    const time = Number((await this.rpc('eth_getBlockByNumber', [`0x${block.toString(16)}`, false])).timestamp);
    this.anchors.set(block, time);
    return time;
  }

  /** Reads what happened since the last time: all of it at first (a minute or so), then only what is new */
  update(symbol: string): Promise<void> {
    if (this.now() - (this.updated.get(symbol) ?? -Infinity) < 60_000) return Promise.resolve();
    let running = this.updating.get(symbol);
    if (!running) {
      running = this.read(symbol).then(() => { this.updated.set(symbol, this.now()); }).finally(() => this.updating.delete(symbol));
      this.updating.set(symbol, running);
    }
    return running;
  }

  private async read(symbol: string) {
    const token = TOKENS[symbol];
    const latest = Number(await this.rpc('eth_blockNumber', []));
    let last = this.store.holdings(symbol).at(-1);
    let coins = last?.coins ?? null;
    let debt = last?.debt ?? null;
    for (let from = (this.store.holdingsBlock(symbol) ?? FIRST_BLOCK) + 1; from <= latest;) {
      const to = Math.min(latest, from + MAX_BLOCKS);
      // One kind at a time: the node allows this many blocks only for a single value
      const logs: any[] = [];
      for (const kind of [COLLATERAL_SET, DEBT_SET]) logs.push(...await this.rpc('eth_getLogs', [{ address: token.address, topics: [kind], fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}` }]));
      const byBlock = new Map<number, any[]>();
      for (const l of logs) byBlock.set(Number(l.blockNumber), [...(byBlock.get(Number(l.blockNumber)) ?? []), l]);
      const found: Holding[] = [];
      for (const [block, all] of [...byBlock].sort((a, b) => a[0] - b[0])) {
        for (const l of all) {
          const what = `0x${String(l.topics[1]).slice(-40)}`.toLowerCase();
          if (l.topics[0] === COLLATERAL_SET && what === token.collateral) coins = Number(signed(l.data)) / 10 ** token.decimals;
          if (l.topics[0] === DEBT_SET && what === USDC) debt = -Number(signed(l.data)) / 1e6;
        }
        // Blocks come about evenly, so times in between needn't be asked for
        const before = Math.floor(block / ANCHOR) * ANCHOR;
        const after = Math.min(before + ANCHOR, latest);
        const [a, b] = [await this.blockTime(before), await this.blockTime(after)];
        if (coins && debt !== null) found.push({ time: Math.round(a + ((b - a) * (block - before)) / Math.max(1, after - before)), coins, debt });
      }
      this.store.saveHoldings(symbol, found, to);
      from = to + 1;
    }
  }

  /** null = not read yet */
  async quote(symbol: string): Promise<{ price: number; previous: number | null } | null> {
    const list = this.store.holdings(symbol);
    const days = await this.gate(TOKENS[symbol].coin, 'OneDay', 2);
    const [held, day] = [list.at(-1), days.at(-1)];
    if (!held || !day || !this.updated.has(symbol)) return null;
    const start = at(list, day.time);
    const price = value(held, day.close);
    return price > 0 ? { price: round(price), previous: start && days.length > 1 ? value(start, days[0].close) : null } : null;
  }

  /** Hours of the last year or so; afterwards only the newest are asked for */
  private async coinHours(coin: string): Promise<Candle[]> {
    let known = this.hours.get(coin) ?? [];
    if (known.length) {
      const fresh = await this.gate(coin, 'OneHour', Math.min(1000, Math.ceil((this.now() / 1000 - known.at(-1)!.time) / HOUR) + 2));
      known = [...known.filter((h) => h.time < (fresh[0]?.time ?? Infinity)), ...fresh];
    } else {
      // Gate.io has no more than 10,000
      for (let i = 0; i < 9; i++) {
        const part = await this.gate(coin, 'OneHour', 1000, known[0]?.time);
        known = [...part.filter((h) => h.time < (known[0]?.time ?? Infinity)), ...known];
        if (part.length < 900) break;
      }
    }
    this.hours.set(coin, known);
    return known;
  }

  async bars(symbol: string, interval: BaseInterval): Promise<Candle[]> {
    await this.update(symbol);
    const { coin } = TOKENS[symbol];
    const list = this.store.holdings(symbol);
    if (interval === 'OneWeek') return join(await this.bars(symbol, 'OneDay'), (c) => weekOf(c.time), (_, week) => (week * 7 + 4) * DAY);
    const { seconds } = INTERVALS[interval];
    if (seconds < HOUR) return tokenBars(await this.gate(coin, interval, 1000), list, seconds);
    // Within a longer bar the leverage can change several times, so those are made of hours as far back as there are
    const hours = tokenBars(await this.coinHours(coin), list, HOUR);
    const grouped = join(hours, (c) => Math.floor(c.time / seconds), (_, k) => k * seconds);
    if (interval !== 'OneDay') return grouped;
    const whole = grouped.slice(hours[0] && hours[0].time % DAY ? 1 : 0);
    const older = tokenBars(await this.gate(coin, 'OneDay', 1000), list, DAY).filter((d) => d.time < (whole[0]?.time ?? Infinity));
    return [...older, ...whole];
  }
}
