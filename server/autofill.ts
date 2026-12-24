import { randomUUID } from 'node:crypto';
import { checkLevels } from '../shared/order';
import { INTERVALS, type BaseInterval, type Candle, type Instrument, type Quote, type WaitingOrder } from '../shared/types';
import { BrokerError } from './broker';
import type { Store } from './store';
import type { Trading } from './trading';
import { priceText } from '../shared/decimals';

const KEY = 'auto-fill';
/** Longer without a look at the price: what happened in between is read from the candles */
const AWAY_MS = 2 * 60_000;
/** An older price means that the market is closed */
const FRESH_MS = 10 * 60_000;
/** How much worse than the line the price may be when money became available only later */
const WORSE = 0.005;

/** above = the price was above the line; at = last look; reached = there was no money for it */
interface Mark { rate: number; above: boolean; at: number; reached?: boolean }

/** Places the automatic orders of the waiting list at the market price, once the line is touched and there is enough money. One for each account. */
export class AutoFill {
  private running = false;

  constructor(
    private trading: Trading, private store: Store,
    private market: { find: (symbol: string) => Promise<Instrument>; quotes: (list: Instrument[]) => Promise<Quote[]>; candles: (i: Instrument, interval: BaseInterval, count: number) => Promise<Candle[]> },
    private now = () => Date.now(),
    /** For the real account: where messages go, what they begin with, and whether the key may trade with it */
    private account: { messages: Store; label: string; allowed: () => Promise<boolean> } = { messages: store, label: '', allowed: async () => true },
  ) {}

  private say(w: WaitingOrder, text: string) {
    this.account.messages.addCorporateEvent({ id: `waiting:${randomUUID()}`, symbol: w.symbol, kind: 'waiting', text: this.account.label + text, time: this.now(), account: this.account.label ? 'real' : 'main' });
  }

  private describe = (w: WaitingOrder) => `${w.symbol}: the price reached ${priceText(w.triggerRate)}, where ${w.side === 'buy' ? 'a buy' : 'a short'} of $${w.amount} is in your waiting list`;

  async check() {
    const orders = this.trading.waiting().filter((w) => w.auto && !w.sent);
    if (!orders.length || this.running) return;
    this.running = true;
    try {
      if (!await this.account.allowed()) return;
      const marks: Record<string, Mark> = JSON.parse(this.store.setting(KEY) ?? '{}');
      for (const id of Object.keys(marks)) if (!orders.some((w) => w.id === id)) delete marks[id];
      const instruments = new Map<string, Instrument>();
      for (const s of new Set(orders.map((w) => w.symbol))) {
        const found = await this.market.find(s).catch(() => null);
        if (found) instruments.set(s, found);
      }
      const quotes = new Map((await this.market.quotes([...instruments.values()])).map((q) => [q.symbol, q]));
      let cash: number | null = null;
      for (const w of orders) {
        const q = quotes.get(w.symbol);
        if (!q || !(q.bid > 0) || !(q.ask > 0) || this.now() - Date.parse(q.time) > FRESH_MS) continue;
        // A buy pays the ask, a short gets the bid
        const price = w.side === 'buy' ? q.ask : q.bid;
        let mark = marks[w.id];
        if (!mark || mark.rate !== w.triggerRate) mark = { rate: w.triggerRate, above: price > w.triggerRate, at: this.now() };
        else if (this.now() - mark.at > AWAY_MS && !mark.reached) {
          const bars = await this.since(instruments.get(w.symbol)!, mark.at).catch(() => null);
          // Looked at again the next time
          if (!bars) continue;
          const touched = bars.some((c) => (mark.above ? c.low <= w.triggerRate : c.high >= w.triggerRate));
          if (touched) this.say(w, `${this.describe(w)}, while the app was off. It was not filled. The price is ${priceText(price)} now; the order is filled if the price comes back to its line.`);
          mark = touched ? { rate: w.triggerRate, above: price > w.triggerRate, at: this.now() } : { ...mark, at: this.now() };
          marks[w.id] = mark;
          if (touched) continue;
        }
        marks[w.id] = { ...mark, at: this.now() };
        const good = w.side === 'buy' ? price <= w.triggerRate * (1 + WORSE) : price >= w.triggerRate * (1 - WORSE);
        if (mark.reached ? !good : mark.above ? price > w.triggerRate : price < w.triggerRate) continue;
        cash ??= await this.trading.cash();
        if (cash < w.amount) {
          if (!mark.reached) this.say(w, `${this.describe(w)}, but only $${Math.max(0, Math.floor(cash * 100) / 100)} is available. It is filled once there is enough money, if the price is at most ${WORSE * 100}% worse than the line then.`);
          marks[w.id] = { ...marks[w.id], reached: true };
          continue;
        }
        // It may have been changed, deleted or placed in the meantime
        const current = this.trading.waiting().find((x) => x.id === w.id);
        if (!current?.auto || current.sent || current.triggerRate !== w.triggerRate || current.amount !== w.amount || current.side !== w.side) continue;
        // Saved first: whatever happens now, a restart must not read this as a price that was reached while the app was off
        this.store.saveSetting(KEY, JSON.stringify(marks));
        await this.fill(current, instruments.get(w.symbol)!, price);
        cash -= w.amount;
      }
      this.store.saveSetting(KEY, JSON.stringify(marks));
    } catch { /* no connection: the next check comes soon */ } finally { this.running = false; }
  }

  private async fill(w: WaitingOrder, instrument: Instrument, price: number) {
    const off = (id: string, problem: string) => {
      const left = this.trading.waiting().find((x) => x.id === id);
      if (left && !left.sent) this.store.saveWaiting({ ...left, auto: undefined });
      this.say(w, `${this.describe(w)}. It was not filled: ${problem} It stays in the list, but is no longer automatic.`);
    };
    const problem = checkLevels(w.side, price, w.stopLoss, w.takeProfit);
    if (problem) return off(w.id, problem);
    try {
      await this.trading.placeWaiting(w.id, instrument, true);
      this.say(w, `${this.describe(w)}, so the app placed it at the market price (about ${priceText(price)}).`);
    } catch (e) {
      if (e instanceof BrokerError && !e.outcomeUnknown) {
        // Refused: it has another id now
        const same = this.trading.waiting().find((x) => x.auto && x.created === w.created && x.symbol === w.symbol && x.triggerRate === w.triggerRate);
        off(same?.id ?? w.id, e.message);
      } else this.say(w, `${this.describe(w)}. The app sent the order, but no confirmation arrived. Check eToro.`);
    }
  }

  /** What was traded since then, as exactly as the broker's 1000 bars allow */
  private async since(instrument: Instrument, from: number): Promise<Candle[]> {
    const seconds = (this.now() - from) / 1000;
    const interval = (['OneMinute', 'FiveMinutes', 'FifteenMinutes', 'OneHour', 'OneDay'] as const).find((i) => INTERVALS[i].seconds * 900 > seconds) ?? 'OneDay';
    const length = INTERVALS[interval].seconds;
    const bars = await this.market.candles(instrument, interval, Math.min(1000, Math.ceil(seconds / length) + 2));
    // Of the bar in which the app stopped, only the end is certainly from after that
    return bars.filter((c) => (c.time + length) * 1000 > from).map((c) => (c.time * 1000 >= from ? c : { ...c, high: c.close, low: c.close }));
  }
}
