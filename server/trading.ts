import { randomUUID } from 'node:crypto';
import { checkLevels, checkOrder } from '../shared/order';
import type { Account, AccountView, Position, CloseResult, Instrument, OrderRequest, PendingOrder, WaitingOrder } from '../shared/types';
import { watchFrom } from './alarms';
import { BrokerError, type Broker, type Levels } from './broker';
import type { Store } from './store';
import { priceText } from '../shared/decimals';

const LOOKUP_EVERY_MS = 10_000;
/** A new order needs a few seconds to appear in eToro's portfolio list */
const LISTED_AFTER_MS = 20_000;
/** How long to wait for the position after a triggered order left the list */
const FILL_MS = 10_000;
/** How long a cancelled order may stay in the broker's list before cancelling is offered again */
const CANCEL_MS = 30_000;
/** How long a changed stop loss or take profit may take to show in the broker's list */
const CHANGE_MS = 30_000;
const GIVE_UP_AFTER_MS = 5 * 60_000;
const CLOSE_CHECK_EVERY_MS = 10_000;
const CLOSE_UNKNOWN_MS = 60_000;
/** A position opened longer ago than this, found when the app starts, is not told as a filled order */
const FILL_NEWS_MS = 24 * 3600_000;
const LIMIT_IDS = 'limit-order-ids';
const KEPT_LIMIT_IDS = 500;
const HELD_FUTURES = 'held-futures';
const GONE_FUTURES = 'gone-futures';
const DAY_MS = 24 * 3600_000;
/** Daily fees are the average over this time, once the app has watched a position that long */
const FEE_WINDOW_MS = 7 * DAY_MS;

/** orderId null = still being sent, or no answer arrived */
interface Closing { symbol: string; orderId: string | null; at: number; sending: boolean }

/** The only route to the broker for orders. Manual clicks use it today; an automated strategy must use it too. */
export class Trading {
  private checked = new Map<string, number>();
  /** Orders the broker has listed as waiting, with the time they left the list (0 = still there) */
  private confirmed = new Map<string, number>();
  private cancelling = new Map<string, number>();
  private changing = new Map<string, Levels & { at: number; symbol: string }>();
  private closing = new Map<string, Closing>();
  /** The broker's list can still show a position for some seconds after it was closed */
  private closed = new Set<string>();
  /** Whether the account was read before, so positions that appear later are new */
  private seenAccount = false;
  private prunedFees = 0;

  constructor(private broker: Broker, private store: Store, private maxOrderUsd: number, private waitMs = 2000,
    /** Alarms and messages are the same for both accounts, so they are in the main database. label = in front of messages. */
    private shared: Store = store, private label = '') {}

  /** Which account this is, for messages that belong to one: the real one's have a label */
  get key(): 'main' | 'real' { return this.label ? 'real' : 'main'; }

  /** Ids of limit orders seen waiting or filled through the app, so that the positions they open count as their fills */
  private limitIds(): Set<string> { return new Set(JSON.parse(this.store.setting(LIMIT_IDS) ?? '[]')); }
  private noteLimits(ids: string[]) {
    const known = this.limitIds();
    if (ids.every((id) => known.has(id))) return;
    this.store.saveSetting(LIMIT_IDS, JSON.stringify([...new Set([...ids, ...known])].slice(0, KEPT_LIMIT_IDS)));
  }

  /**
   * Positions in expiring futures that were there at the last look and are gone now, for the expiry notifications: whether one
   * expired is only known from the history (closeCause()). time = when it was found gone (milliseconds).
   */
  goneFutures(): { positionId: string; symbol: string; time: number }[] { return JSON.parse(this.store.setting(GONE_FUTURES) ?? '[]'); }
  settleFutures(done: string[], now = Date.now()) {
    const left = this.goneFutures().filter((g) => !done.includes(g.positionId) && now - g.time < 3 * 24 * 3600_000);
    this.store.saveSetting(GONE_FUTURES, JSON.stringify(left));
  }
  private noteFutures(positions: Position[], now = Date.now()) {
    const held: { positionId: string; symbol: string }[] = JSON.parse(this.store.setting(HELD_FUTURES) ?? '[]');
    const futures = positions.filter((p) => /\.FUT$/i.test(p.symbol) || /expiring future/i.test(p.name ?? '')).map((p) => ({ positionId: p.positionId, symbol: p.symbol }));
    const ids = new Set(positions.map((p) => p.positionId));
    const gone = held.filter((h) => !ids.has(h.positionId));
    if (gone.length) this.store.saveSetting(GONE_FUTURES, JSON.stringify([...this.goneFutures(), ...gone.map((g) => ({ ...g, time: now }))]));
    if (JSON.stringify(futures) !== JSON.stringify(held)) this.store.saveSetting(HELD_FUTURES, JSON.stringify(futures));
  }

  private find(request: OrderRequest, sentAt: number) {
    return this.broker.findOrder(request, sentAt, (id) => this.store.hasOrderId(id));
  }

  async place(order: OrderRequest, instrument: Instrument): Promise<{ orderId: string }> {
    const problem = checkOrder(order, this.maxOrderUsd);
    if (problem) throw new BrokerError(problem, 400);

    const previous = this.store.findOrder(order.requestId);
    if (previous?.orderId) return { orderId: previous.orderId };
    if (previous) throw new BrokerError('This order was already sent. Check your orders before trying again.', 409);

    const sentAt = Date.now();
    this.store.logOrder(order);
    try {
      const { orderId } = await this.broker.placeOrder(order, instrument);
      this.store.updateOrder(order.requestId, 'pending', orderId);
      return { orderId };
    } catch (e) {
      if (e instanceof BrokerError && !e.outcomeUnknown) {
        this.store.updateOrder(order.requestId, 'rejected', null, e.message);
        throw e;
      }
      // Never resend: ask the broker whether the order arrived.
      this.store.updateOrder(order.requestId, 'unknown', null, String(e));
      for (let i = 0; i < 3; i++) {
        await new Promise((r) => setTimeout(r, this.waitMs));
        const orderId = await this.find(order, sentAt).catch(() => null);
        if (!orderId) continue;
        this.store.updateOrder(order.requestId, 'pending', orderId);
        return { orderId };
      }
      throw new BrokerError('No confirmation arrived, so the order may or may not exist. Check eToro before placing it again.', 502, true);
    }
  }

  private isCancelling(orderId: string) { return Date.now() - (this.cancelling.get(orderId) ?? 0) < CANCEL_MS; }

  async cancel(orderId: string) {
    if (this.isCancelling(orderId)) throw new BrokerError('A request to cancel this order was already sent.', 409);
    this.cancelling.set(orderId, Date.now());
    try {
      // The broker answers "not found" for an order it hasn't finished registering
      const listed = (await this.broker.account()).orders.some((o) => o.orderId === orderId);
      const logged = this.store.openOrders().find((o) => o.orderId === orderId);
      if (!listed && !(logged && Date.now() - Date.parse(logged.created) > LISTED_AFTER_MS)) {
        throw new BrokerError('This order is not confirmed yet, or no longer waiting. Check the list again in a few seconds.', 409);
      }
      await this.broker.cancelOrder(orderId);
    } catch (e) {
      if (!(e instanceof BrokerError && e.outcomeUnknown)) this.cancelling.delete(orderId);
      throw e;
    }
    // Look the order up again straight away instead of waiting for the next scheduled check
    for (const o of this.store.openOrders()) if (o.orderId === orderId) this.checked.delete(o.request.requestId);
  }

  /** Cancels an order and waits until the broker confirms it. Throws if it was filled instead, or no confirmation comes. */
  private async cancelAndWait(orderId: string) {
    await this.cancel(orderId);
    for (let i = 0; i < 15; i++) {
      const status = await this.broker.orderStatus(orderId).catch(() => null);
      if (status?.state === 'cancelled') return;
      if (status?.state === 'filled' || status?.state === 'rejected') break;
      await new Promise((r) => setTimeout(r, this.waitMs));
    }
    throw new BrokerError('The cancellation was not confirmed, so nothing else was done. The order may have been filled. Check your orders and positions.', 409);
  }

  /**
   * The broker can't change an order, so it is cancelled and placed anew. In between it is kept in the waiting list:
   * if the new order is refused, nothing is lost.
   */
  async modify(orderId: string, order: OrderRequest, instrument: Instrument): Promise<{ orderId?: string; problem?: string }> {
    const problem = checkOrder(order, this.maxOrderUsd);
    if (problem) throw new BrokerError(problem, 400);
    if (this.store.findOrder(order.requestId)) throw new BrokerError('This change was already sent. Check your orders before trying again.', 409);
    await this.cancelAndWait(orderId);
    const { requestId: id, ...details } = order;
    this.store.saveWaiting({ id, ...details });
    try {
      return await this.placeWaiting(id, instrument);
    } catch (e) {
      if (!(e instanceof BrokerError) || e.outcomeUnknown) {
        return { problem: 'The old order was cancelled and the changed one was sent, but no confirmation arrived. Check eToro before doing anything else with it.' };
      }
      return { problem: `The old order was cancelled, but the changed one was not accepted: ${(e as Error).message} It is in your waiting list.` };
    }
  }

  /** The broker doesn't know the alarm, so it is only changed in the order log */
  setAlarm(orderId: string, alarm?: number) {
    const found = this.store.openOrders().find((o) => o.orderId === orderId);
    if (!found) throw new BrokerError('Only orders placed in this app that still wait can have an alarm. You can move it to the waiting list and place it again.', 409);
    this.store.updateRequest({ ...found.request, alarm });
  }

  /** Once only, also if two requests see it at the same time */
  private filled(request: OrderRequest, opened?: number) {
    if (!request.alarm || this.store.findOrder(request.requestId)?.state === 'filled') return;
    const now = Date.now();
    const alarm = { id: randomUUID(), symbol: request.symbol, price: request.alarm, above: request.alarm > request.triggerRate, created: now };
    this.shared.saveAlarm(alarm);
    watchFrom(this.shared, alarm, opened && opened < now ? opened : now);
  }

  async cash() { return (await this.broker.account()).cash; }

  /** Whether something happens by itself that the app must look at even if its page is closed */
  needsWatching() { return this.store.openOrders().some((o) => o.request.alarm || o.request.market); }

  addWaiting(order: OrderRequest & { auto?: boolean }) {
    const problem = checkOrder(order, this.maxOrderUsd);
    if (problem) throw new BrokerError(problem, 400);
    if (this.store.findOrder(order.requestId)) throw new BrokerError('This order was already sent. Check your orders.', 409);
    const { requestId: id, ...details } = order;
    this.store.saveWaiting({ id, ...details });
  }

  private waitingOrder(id: string): WaitingOrder {
    const found = this.waiting().find((w) => w.id === id);
    if (!found) throw new BrokerError('That order is no longer in the waiting list.', 404);
    if (found.sent) throw new BrokerError('This order was already sent and is not confirmed yet. Check eToro first.', 409);
    return found;
  }
  editWaiting(id: string, order: OrderRequest & { auto?: boolean }) {
    const problem = checkOrder(order, this.maxOrderUsd);
    if (problem) throw new BrokerError(problem, 400);
    this.waitingOrder(id);
    const { requestId: _, ...details } = order;
    this.store.saveWaiting({ id, ...details });
  }
  deleteWaiting(id: string) {
    this.waitingOrder(id);
    this.store.deleteWaiting(id);
  }

  /** Moves an order from the broker to the waiting list */
  async park(orderId: string) {
    const order = (await this.broker.account()).orders.find((o) => o.orderId === orderId);
    if (!order) throw new BrokerError('This order is not confirmed yet, or no longer waiting. Check the list again in a few seconds.', 409);
    const alarm = this.store.openOrders().find((o) => o.orderId === orderId)?.request.alarm;
    await this.cancelAndWait(orderId);
    const { symbol, side, triggerRate, amount, leverage, stopLoss, takeProfit } = order;
    this.store.saveWaiting({ id: randomUUID(), symbol, side, triggerRate, amount, leverage, stopLoss, takeProfit, alarm });
  }

  /** The waiting order's id is its request id, so the order log shows what became of it and it can't be sent twice. market = at once, at the current price. */
  async placeWaiting(id: string, instrument: Instrument, market = false): Promise<{ orderId: string }> {
    const { sent: _, created: __, auto: ___, id: requestId, ...details } = this.waitingOrder(id);
    try {
      const result = await this.place({ requestId, ...details, ...(market ? { market } : {}) }, instrument);
      this.store.deleteWaiting(id);
      return result;
    } catch (e) {
      // Refused for certain: it stays in the list and may be sent again as a new order
      if (e instanceof BrokerError && !e.outcomeUnknown) this.store.renewWaiting(id, randomUUID());
      throw e;
    }
  }

  waiting(): WaitingOrder[] {
    const out: WaitingOrder[] = [];
    for (const w of this.store.waiting()) {
      const state = this.store.findOrder(w.id)?.state;
      if (!state) out.push(w);
      else if (state === 'sending' || state === 'unknown') out.push({ ...w, sent: true });
      else if (state === 'rejected') {
        const id = randomUUID();
        this.store.renewWaiting(w.id, id);
        // What was refused once must not be sent by itself again and again
        if (w.auto) this.store.saveWaiting({ ...w, id, auto: undefined });
        out.push({ ...w, id, auto: undefined });
      } else this.store.deleteWaiting(w.id);
    }
    return out;
  }

  async editPosition(positionId: string, levels: Levels) {
    const position = (await this.broker.account()).positions.find((p) => p.positionId === positionId);
    if (!position || this.closed.has(positionId)) throw new BrokerError('That position is no longer open.', 409);
    if (position.closing || this.closing.has(positionId)) throw new BrokerError('That position is being closed.', 409);
    if (levels.stopLoss === position.stopLoss && levels.takeProfit === position.takeProfit) throw new BrokerError('Nothing was changed.', 400);
    const instrument = await this.broker.findInstrument(position.symbol);
    const quote = instrument && (await this.broker.quotes([instrument]))[0];
    if (!quote) throw new BrokerError('No current price is available, so the new levels could not be checked.', 502);
    const problem = checkLevels(position.side, position.side === 'buy' ? quote.bid : quote.ask, levels.stopLoss, levels.takeProfit);
    if (problem) throw new BrokerError(problem, 400);
    await this.broker.editPosition(positionId, levels, position);
    this.changing.set(positionId, { ...levels, at: Date.now(), symbol: position.symbol });
  }

  /** The broker only says "received", so compare its list with what was asked for */
  private followChanges(account: Account, notices: string[]) {
    // The broker may round a price
    const same = (a?: number, b?: number) => a === b || (a !== undefined && b !== undefined && Math.abs(a - b) <= a * 1e-4);
    return account.positions.map((p) => {
      const c = this.changing.get(p.positionId);
      if (!c) return p;
      const done = same(c.stopLoss, p.stopLoss) && same(c.takeProfit, p.takeProfit);
      if (!done && Date.now() - c.at < CHANGE_MS) return { ...p, changing: true };
      this.changing.delete(p.positionId);
      if (!done) notices.push(`The change to your ${c.symbol} position does not show on eToro. Its stop loss and take profit are as listed.`);
      return p;
    });
  }

  async close(positionId: string): Promise<CloseResult> {
    if (this.closed.has(positionId)) throw new BrokerError('That position is already closed.', 409);
    if (this.closing.has(positionId)) throw new BrokerError('A request to close this position was already sent.', 409);
    const entry: Closing = { symbol: '', orderId: null, at: Date.now(), sending: true };
    this.closing.set(positionId, entry);
    try {
      const result = await this.broker.closePosition(positionId);
      if (result.state === 'closed') {
        this.closed.add(positionId);
        this.closing.delete(positionId);
      } else {
        Object.assign(entry, { symbol: result.symbol, orderId: result.closeOrderId, at: Date.now() });
      }
      return result;
    } catch (e) {
      if (e instanceof BrokerError && e.outcomeUnknown) {
        entry.at = Date.now();
        throw new BrokerError('No confirmation arrived, so the position may or may not be closed. Check eToro before trying again.', 502, true);
      }
      this.closing.delete(positionId);
      throw e;
    } finally {
      entry.sending = false;
    }
  }

  /** Follow up closes that were still pending, and mark or leave out their positions. */
  private async followCloses(account: Account, notices: string[]) {
    for (const [positionId, c] of this.closing) {
      if (c.sending) continue;
      if (!account.positions.some((p) => p.positionId === positionId)) { this.closing.delete(positionId); continue; }
      if (c.orderId === null) {
        // No answer arrived and the position is still there a minute later: let the user try again
        if (Date.now() - c.at > CLOSE_UNKNOWN_MS) this.closing.delete(positionId);
      } else if (Date.now() - c.at >= CLOSE_CHECK_EVERY_MS) {
        c.at = Date.now();
        const s = await this.broker.closeStatus(c.orderId).catch(() => null);
        if (s?.state === 'closed') this.closed.add(positionId);
        if (s?.state === 'failed') notices.push(`eToro did not close the ${c.symbol} position: ${s.message}`);
        if (s && s.state !== 'pending') this.closing.delete(positionId);
      }
    }
    return this.followChanges(account, notices).filter((p) => !this.closed.has(p.positionId))
      .map((p) => (this.closing.has(p.positionId) ? { ...p, closing: true } : p));
  }

  /** The broker's account, plus orders placed here that its portfolio doesn't list, plus problems worth telling. */
  async account(): Promise<AccountView> {
    const account = await this.broker.account();
    const alarms = new Map(this.store.openOrders().map((o) => [o.orderId, o.request.alarm]));
    const orders: PendingOrder[] = account.orders.map((o) => ({ ...o, ...(alarms.get(o.orderId) ? { alarm: alarms.get(o.orderId) } : {}), ...(this.isCancelling(o.orderId) ? { busy: 'cancelling' as const } : {}) }));
    const listed = new Set(orders.map((o) => o.orderId));
    for (const id of listed) this.confirmed.set(id, 0);
    this.noteLimits([...listed]);
    const notices: string[] = [];
    const positions = await this.followCloses(account, notices);
    for (const { request, created, ...logged } of this.store.openOrders()) {
      let { state, orderId } = logged;
      if (orderId && listed.has(orderId)) continue;
      const age = Date.now() - Date.parse(created);
      const wasListed = orderId !== null && this.confirmed.has(orderId);
      if (wasListed && !this.confirmed.get(orderId!)) this.confirmed.set(orderId!, Date.now());
      // An order can be filled so fast that it was never listed as waiting
      const own = positions.filter((p) => p.symbol === request.symbol && p.side === request.side
        && (!p.opened || Date.parse(p.opened) >= Date.parse(created) - 5000));
      const opened = own.length > 0;
      // The app may have been off then. Of several the newest, as the alarm can't be older.
      const openedAt = own.reduce((t, p) => Math.max(t, Date.parse(p.opened ?? '') || 0), 0);
      const triggered = wasListed || age > LISTED_AFTER_MS || (opened && orderId !== null);
      // An order that isn't in the list can only be cancelled if the lookup says it waits for something else
      let busy: PendingOrder['busy'] = wasListed ? 'filling' : 'confirming';
      if ((orderId && triggered) || Date.now() - (this.checked.get(request.requestId) ?? 0) >= LOOKUP_EVERY_MS) {
        this.checked.set(request.requestId, Date.now());
        if (!orderId) {
          const found = await this.find(request, Date.parse(created)).catch(() => undefined);
          if (found) {
            [state, orderId] = ['pending', found];
            this.store.updateOrder(request.requestId, state, orderId);
          } else if (found === null && age > GIVE_UP_AFTER_MS) {
            state = 'rejected';
            this.store.updateOrder(request.requestId, state, null, 'Not found at the broker');
            notices.push(`The unconfirmed ${request.symbol} order is not among your waiting orders. Check on eToro whether it was filled.`);
          }
        } else {
          const status = await this.broker.orderStatus(orderId).catch(() => null);
          if (status?.state === 'pending' && status.waitsForTrigger && triggered) {
            // No longer in the list of waiting orders, and not cancelled or rejected: the price touched the line
            if (!opened && wasListed && Date.now() - this.confirmed.get(orderId)! < FILL_MS) {
              // The position should appear in a moment
            } else {
              state = 'filled';
              this.filled(request, openedAt);
              this.store.updateOrder(request.requestId, state, orderId, 'Triggered');
            }
            if (!opened && state === 'filled') {
              notices.push(`Your ${request.symbol} order at ${priceText(request.triggerRate)} was triggered, but no position from it is open now. It may have closed already, or eToro may have refused it. Check the history on eToro.`);
            }
          } else if (status) {
            state = status.state;
            if (state === 'filled') this.filled(request, openedAt);
            if (state === 'filled' && !request.market && orderId) this.noteLimits([orderId]);
            if (state === 'rejected' && request.market) this.refused(request, status.message);
            if (age > LISTED_AFTER_MS) busy = undefined;
            this.store.updateOrder(request.requestId, state, orderId, status.message ?? null);
            if (state === 'rejected') notices.push(`${request.symbol} order was rejected${status.message ? `: ${status.message}` : '.'}`);
          }
        }
      }
      if (state === 'pending' && orderId && !listed.has(orderId)) {
        const { requestId: _, market: __, ...details } = request;
        if (this.isCancelling(orderId)) busy = 'cancelling';
        orders.push({ ...details, orderId, created, ...(busy ? { busy } : {}) });
      }
      if (state === 'unknown') notices.push(`A ${request.symbol} order for $${request.amount} is unconfirmed. Check it on eToro.`);
    }
    this.noteFills(positions);
    this.noteFutures(positions);
    return { ...account, orders, positions: this.withDailyFees(positions), waiting: this.waiting(), notices };
  }

  /** An automatic order that the broker accepted first: back into the waiting list, once only */
  private refused(request: OrderRequest, message?: string) {
    if (this.store.findOrder(request.requestId)?.state === 'rejected') return;
    const { requestId: _, market: __, ...details } = request;
    this.store.saveWaiting({ id: randomUUID(), ...details });
    this.shared.addCorporateEvent({
      id: `waiting:${request.requestId}`, symbol: request.symbol, kind: 'waiting', time: Date.now(), account: this.key,
      text: `${this.label}${request.symbol}: the automatic order at ${priceText(request.triggerRate)} was refused${message ? `: ${message}` : '.'} It is in your waiting list again, but no longer automatic.`,
    });
  }

  /** A position that wasn't there before means an order was filled, wherever it was placed */
  private noteFills(positions: Position[]) {
    const now = Date.now();
    const limits = this.limitIds();
    for (const p of positions) {
      if (this.store.hasFill(p.positionId)) continue;
      const opened = Date.parse(p.opened ?? '');
      if (opened ? now - opened > FILL_NEWS_MS : !this.seenAccount) continue;
      // Market orders are no news (the user's wish, 2026-12-19): only a position opened by a limit order that was seen waiting
      this.store.addFill({ positionId: p.positionId, symbol: p.symbol, side: p.side, amount: p.amount, rate: p.openRate, time: opened || now, limit: !!p.orderId && limits.has(p.orderId) });
    }
    this.seenAccount = true;
  }

  fills() { return this.store.fills(); }

  /**
   * eToro only says what a position has cost so far, so the app notes that once a day. The fee per day is the change over
   * the last 7 days; until it has watched a position for a day, the average since the position was opened.
   */
  private withDailyFees(positions: Position[], now = Date.now()): Position[] {
    if (now - this.prunedFees > DAY_MS) {
      this.store.deleteFeeSnapshots(now - 5 * FEE_WINDOW_MS);
      this.prunedFees = now;
    }
    const day = new Date(now).toISOString().slice(0, 10);
    return positions.map((p) => {
      if (p.fees === undefined) return p;
      this.store.saveFeeSnapshot(p.positionId, day, p.fees, now);
      const old = this.store.feeSnapshot(p.positionId, now - FEE_WINDOW_MS);
      const opened = Date.parse(p.opened ?? '');
      if (old && now - old.at >= DAY_MS) return { ...p, dailyFee: ((p.fees - old.fees) / (now - old.at)) * DAY_MS, dailyFeeFrom: 'week' as const };
      if (opened && now - opened >= DAY_MS) return { ...p, dailyFee: (p.fees / (now - opened)) * DAY_MS, dailyFeeFrom: 'opened' as const };
      return p;
    });
  }
}
