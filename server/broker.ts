import type { Expiry } from '../shared/futures';
import type { Account, BaseInterval, Candle, ClosedPosition, CloseResult, EtoroAlert, EtoroNotification, Instrument, Leverages, OrderRequest, Quote, SearchResult, Side, About, EtoroList } from '../shared/types';

export type OrderState = 'pending' | 'filled' | 'rejected' | 'cancelled';
/** waitsForTrigger: according to the lookup, the price hasn't touched the line yet (see EtoroBroker.orderStatus) */
export interface OrderStatus { orderId: string; state: OrderState; message?: string; waitsForTrigger?: boolean }

export interface Levels { stopLoss?: number; takeProfit?: number }
export interface CloseStatus { state: 'pending' | 'closed' | 'failed'; message?: string; rate?: number; conversionRate?: number }

/** price = close of `date`, the last day that is over for the broker; official = the newest close, which can be a day later */
/** week, month = the last close of one, if the broker says it */
export interface Closing { id: number; official: number; price: number; date: string; week?: { price: number; date: string }; month?: { price: number; date: string } }

/** background = the colour that belongs behind a transparent picture */
export interface LogoSource { url: string; background?: string }

/** Money moved into or out of the trading account: amount (above zero) in currency, time in UTC. source = how it was moved. */
export interface CashTransfer { time: string; kind: 'deposit' | 'withdrawal'; amount: number; currency: string; source: string }

export interface Broker {
  findInstrument(symbol: string): Promise<Instrument | null>;
  /** The user's watchlists at eToro. Missing where there are none. */
  watchlists?(): Promise<EtoroList[]>;
  /** What eToro says about a company or coin; null = nothing */
  about?(symbol: string): Promise<About | null>;
  /** When those of the symbols that are dated futures expire. One request. */
  expiries?(symbols: string[]): Promise<Expiry[]>;
  /** Those of the symbols that exist and have a price, with their type */
  findMany(symbols: string[]): Promise<SearchResult[]>;
  /** Instruments by number, to complete what was saved by an older version */
  describe(ids: number[]): Promise<Instrument[]>;
  /** Those of the symbols that exist, also without a price. One request. Missing if it has no variants of assets. */
  listed?(symbols: string[]): Promise<SearchResult[]>;
  /** A page of all its instruments and the token of the next one (null = the last). One request. */
  listedPage?(token: string): Promise<{ items: SearchResult[]; next: string | null }>;
  /** Closes of all instruments */
  closings(): Promise<Closing[]>;
  /** How many requests are left in this minute, as far as known */
  spare?(): number;
  /** Instruments whose symbol or name matches. The simulator lists everything for an empty text. */
  search(text: string): Promise<SearchResult[]>;
  candles(instrument: Instrument, interval: BaseInterval, count: number): Promise<Candle[]>;
  /** Where the logos of these symbols are. Missing if the broker has none. */
  logos?(symbols: string[]): Promise<Map<string, LogoSource>>;
  /** As many half-hour bars as the broker has. Missing if its days begin with the session anyway. */
  halfHours?(instrument: Instrument): Promise<Candle[]>;
  quotes(instruments: Instrument[]): Promise<Quote[]>;
  account(): Promise<Account>;
  /** Closed positions, the newest first; with since (YYYY-MM-DD), only those closed since then */
  history(since?: string): Promise<ClosedPosition[]>;
  /** What opening a position cost, and for how many units. null = the broker no longer knows. Missing if history() has all fees. */
  openingFee?(orderId: string, positionId: string): Promise<{ fee: number; units: number } | null>;
  /** The deposits and withdrawals the broker reports, the oldest first. Not necessarily all of them. */
  cashTransfers?(): Promise<CashTransfer[]>;
  /** Which leverages it allows. Missing if it can't tell. */
  leverages?(instrument: Instrument): Promise<Record<Side, Leverages['options']>>;
  /** Whether the key may trade with this account. Missing if it always may. */
  canTrade?(): Promise<boolean>;
  placeOrder(order: OrderRequest, instrument: Instrument): Promise<{ orderId: string }>;
  cancelOrder(orderId: string): Promise<void>;
  /** Sets the stop loss and take profit of an open position; undefined removes one */
  editPosition(positionId: string, levels: Levels, current: Levels): Promise<void>;
  /** Closes the whole position at the market price */
  closePosition(positionId: string): Promise<CloseResult>;
  /** What became of a close that was still pending */
  closeStatus(closeOrderId: string): Promise<CloseStatus>;
  /** null = the broker doesn't know this order (yet) */
  orderStatus(orderId: string): Promise<OrderStatus | null>;
  /** Price alerts set at the broker that were reached lately. unread = not seen there yet. Missing if it has none. */
  reachedAlerts?(): Promise<(EtoroAlert & { unread: boolean })[]>;
  /** All in-app notifications of the broker, price alerts included. Missing if it has none. */
  notifications?(): Promise<EtoroNotification[]>;
  /** The number of an order whose confirmation never arrived, or null. isKnown = belongs to another order in the log. */
  findOrder(order: OrderRequest, sentAt: number, isKnown: (orderId: string) => boolean): Promise<string | null>;
}

export class BrokerError extends Error {
  constructor(
    message: string,
    public status = 502,
    /** true when the request may have been carried out even though no valid answer arrived */
    public outcomeUnknown = false,
  ) {
    super(message);
  }
}
