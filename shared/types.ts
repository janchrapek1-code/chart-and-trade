import type { AlarmLine } from './lineAlarms';

/** real = the real eToro account, only read until the key may trade with it */
export type Mode = 'sim' | 'demo' | 'real';

/** From the shortest to the longest. label = on its button; name and section = in the menu of intervals. */
export const INTERVALS = {
  OneMinute: { label: '1m', name: '1 minute', section: 'Minutes', seconds: 60 },
  FiveMinutes: { label: '5m', name: '5 minutes', section: 'Minutes', seconds: 300 },
  FifteenMinutes: { label: '15m', name: '15 minutes', section: 'Minutes', seconds: 900 },
  OneHour: { label: '1h', name: '1 hour', section: 'Hours', seconds: 3600 },
  FourHours: { label: '4h', name: '4 hours', section: 'Hours', seconds: 14400 },
  OneDay: { label: '1D', name: '1 day', section: 'Days', seconds: 86400 },
  TwoDays: { label: '2D', name: '2 days', section: 'Days', seconds: 172800 },
  OneWeek: { label: '1W', name: '1 week', section: 'Weeks', seconds: 604800 },
  TwoWeeks: { label: '2W', name: '2 weeks', section: 'Weeks', seconds: 1209600 },
  // Average months
  OneMonth: { label: '1M', name: '1 month', section: 'Months', seconds: 2629800 },
  ThreeMonths: { label: '3M', name: '3 months', section: 'Months', seconds: 7889400 },
  TwelveMonths: { label: '12M', name: '12 months', section: 'Months', seconds: 31557600 },
} as const;
export type Interval = keyof typeof INTERVALS;
/** A drawing without a limit shows up to this one */
export const LONGEST: Interval = 'TwelveMonths';
/** What the broker has. The others are put together from these (server/candles.ts). */
export type BaseInterval = Exclude<Interval, 'TwoDays' | 'TwoWeeks' | 'OneMonth' | 'ThreeMonths' | 'TwelveMonths'>;

/** id 0 = a formula such as AAPL/SPY, which is worked out by this app and can't be traded */
export interface Instrument { id: number; symbol: string; name: string; market?: MarketKind }
/** us = shares and funds with trading outside regular hours, stock = other shares and funds, always = currencies, crypto, commodities, indices */
export type MarketKind = 'us' | 'stock' | 'always';
/** type = what eToro calls it, such as Stocks or Crypto */
export interface SearchResult extends Instrument { type: string }
/** time = candle open, in UTC seconds. volume is missing where the broker has none (currencies, crypto) */
export interface Candle { time: number; open: number; high: number; low: number; close: number; volume?: number }
export interface Quote { symbol: string; bid: number; ask: number; time: string; delayed: boolean }
/** The day, week, month or year of the watchlist's change */
export type ChangePeriod = 'D' | 'W' | 'M' | 'Y';
/**
 * before = the close before the period that the change is from, open = its first price (missing until its bars are loaded, server/periods.ts).
 * barBefore = the close of the bar before, which the bar's colour is from: for a day it can differ from eToro's official close.
 */
export interface PeriodStart { before: number | null; open: number | null; barBefore?: number | null }
/** With what a watchlist shows (server/closings.ts). change (of the day) and ext in percent; dayStart = the close before the broker's current day */
export interface MarketQuote extends Quote {
  last: number; change: number | null; ext: number | null; dayStart: { price: number; date: string } | null;
  periods?: Partial<Record<ChangePeriod, PeriodStart>>;
}

export type Side = 'buy' | 'sellShort';

export interface OrderRequest {
  /** UUID created once per order ticket; makes a repeated submit harmless */
  requestId: string;
  symbol: string;
  side: Side;
  triggerRate: number;
  amount: number;
  /** Missing = 1, no leverage. The amount is the money put in; the position is worth amount × leverage. */
  leverage?: number;
  stopLoss?: number;
  takeProfit?: number;
  /** An alarm at this price, which is set once the order is filled. The broker doesn't know it. */
  alarm?: number;
  /** At the market price, not at the trigger price: an automatic order of the waiting list whose line was touched */
  market?: boolean;
}

export interface PendingOrder {
  orderId: string; symbol: string; side: Side; triggerRate: number; amount: number;
  stopLoss?: number; takeProfit?: number;
  leverage?: number;
  alarm?: number;
  /** When it was placed, if known */
  created?: string;
  /** Set while the order can't be changed: not confirmed by the broker yet, just triggered, or being cancelled */
  busy?: 'confirming' | 'filling' | 'cancelling';
}
export interface Position {
  positionId: string; symbol: string; side: Side; openRate: number; amount: number; units: number;
  name?: string;
  /** eToro's order that opened it: a limit order's own id */
  orderId?: string;
  /** A crypto staking reward (eToro's openPositionActionType 11): not drawn on the chart, but counted in breakeven */
  staking?: boolean;
  leverage?: number;
  /** Paid so far, in dollars; a negative number was received */
  fees?: number;
  /** Estimated fees per day from now on, in dollars: the average of the last 7 days, or since it was opened (server/trading.ts) */
  dailyFee?: number;
  /** week = from the app's own daily readings; opened = all fees since opening over its age, which can include a fee for opening it */
  dailyFeeFrom?: 'week' | 'opened';
  /** Dollars for one unit of the instrument's currency */
  conversion?: number;
  /** Dollars added to the position after opening it, which lets its stop loss go further; already in amount */
  addedMargin?: number;
  /** In dollars, when the broker was asked. The page works it out from newer prices if it has them. */
  profit?: number;
  stopLoss?: number; takeProfit?: number;
  /** When it was opened, if the broker says so */
  opened?: string;
  /** A new stop loss or take profit was sent and doesn't show at the broker yet */
  changing?: boolean;
  /** A request to close it has been sent and is not finished */
  closing?: boolean;
}
/** pending = the broker has the request but hasn't closed the position yet, for example because the market is closed */
export type CloseResult =
  | { state: 'closed'; symbol: string; closeRate: number; profit: number; estimate: boolean }
  | { state: 'pending'; symbol: string; closeOrderId: string };
/** An order kept only in this app. sent = it was sent to the broker, but no confirmation has arrived */
export interface WaitingOrder extends Omit<OrderRequest, 'requestId' | 'market'> {
  id: string; created?: string; sent?: boolean;
  /** The app buys or sells by itself once the price is reached and there is enough money */
  auto?: boolean;
}
/** What the broker allows for an instrument and side. Amounts in dollars; maxLoss = the share of the amount a stop loss may lose without added margin, with that leverage. */
export interface Leverages { options: { leverage: number; minAmount: number; maxLoss: number }[] }
/** cash = available; invested = in positions, waiting orders and copied traders; copyProfit = of copied traders, whose positions are not listed here */
export interface Account { cash: number; invested: number; copyProfit: number; orders: PendingOrder[]; positions: Position[] }

/** profit in dollars, without the fees, as the broker states it. fees: null = not known. feesEstimated = from the fee for opening it (server/history.ts) */
export interface ClosedPosition {
  positionId: string; symbol: string; name?: string; side: Side; leverage: number; units: number; amount: number;
  openRate: number; closeRate: number; opened: string; closed: string; profit: number; fees: number | null; feesEstimated?: boolean;
  /** The order that opened it */
  orderId?: string;
  /** The stop loss and take profit it had when it closed, if any */
  stopLoss?: number; takeProfit?: number;
  /** A crypto staking reward: no close marker, but counted in breakeven. The history doesn't say so: a coin without leverage opened with under $10, which eToro doesn't allow to buy. */
  staking?: boolean;
}
/** The longest history the simulator keeps */
export const MAX_HISTORY = 5000;

/** mode = whose account it is */
export interface AccountView extends Account {
  waiting: WaitingOrder[]; notices: string[]; mode?: Mode;
  /** By positionId, order:<orderId>, waiting:<id> and alarm:<id>: levels that are likely to be reached (server/near.ts) */
  near?: Record<string, NearLevels>;
  /** With the same keys: the chance of every level */
  chances?: Record<string, LevelChances>; /** Whether the key may trade with this account */ canTrade?: boolean; /** As in AppState, for a page that is open when one is found */ assets?: Record<string, string> }

/**
 * chance = from 0 to 1, that the price reaches it before the trading day ends. next = that of the next trading day: closed until then.
 * kept = framed earlier and still close, though hardly likely before this day (or week) ends: chance is then that within a whole one.
 * at = the price that it was calculated from.
 */
export interface NearLevel { price: number; chance: number; next?: number; kept?: boolean; at?: number; /** Of the day's: the chance of today alone */ ofToday?: number; /** Of the day's: likely enough today alone, for a thicker frame */ byToday?: boolean; /** Of the week's: the chance of this week alone */ ofThisWeek?: number; /** Of the week's: likely enough this week alone, for a thicker frame */ thisWeek?: boolean }
/** trigger = an order's or an alarm's price. The day's are for today and the next trading day, week's (W%, 1W) for this week and next; notifications are only about the day's */
export interface NearLevels { stopLoss?: NearLevel; takeProfit?: NearLevel; trigger?: NearLevel; week?: Omit<NearLevels, 'week'> }
/**
 * How likely a level is to be reached, whether it has a frame or not: today, day = before the next trading day ends, week = before
 * next week does. next = today is the next trading day, coming = this week is the coming one: closed until then.
 */
export interface LevelChance { price: number; today: number; day: number; week: number; next?: boolean; coming?: boolean }
export interface LevelChances { stopLoss?: LevelChance; takeProfit?: LevelChance; trigger?: LevelChance }

/** above = the price must rise to it, otherwise fall to it. Times in milliseconds. seen = the user was told that it was reached. missed = about when it was touched while the app wasn't watching, if so; triggered is then when the app found that out. */
/** line = on a trend line, ray or indicator line: price is then the line's value now, which the service keeps up to date */
export interface Alarm { id: string; symbol: string; price: number; above: boolean; created: number; triggered?: number; missed?: number; seen?: boolean; line?: AlarmLine }

/** A price alert set on eToro that was reached (milliseconds). price is missing if eToro's text couldn't be read. */
export interface EtoroAlert { id: string; symbol: string; price?: number; reached: number }
/** problem = why eToro's notifications can't be read at the moment */
export interface EtoroAlertsView { alerts: EtoroAlert[]; problem: string | null }
/**
 * One of eToro's in-app notifications. type = eToro's notificationType, such as PriceAlert. time in milliseconds.
 * unread = eToro calls it new (not even seen in the list there); read = opened on eToro.
 */
export interface EtoroNotification { id: string; type: string; text: string; time: number; unread: boolean; read: boolean; symbol?: string; link?: string }
/** A position that appeared in the account: an order was filled. time in milliseconds. */
/** limit = from a limit order (only those are notifications: the user's wish, 2026-12-19); undefined = noted before that was known */
export interface Fill { positionId: string; symbol: string; side: Side; amount: number; rate: number; time: number; limit?: boolean }
/** What the notifications menu lists. problem = why eToro's notifications can't be read */
export interface NotificationsView {
  etoro: EtoroNotification[]; fills: Fill[]; corporate: CorporateEvent[]; problem: string | null;
  /** Notifications marked as read in this app: etoro:<id>, fill:<positionId> or alarm:<id>:<time reached> */
  read: string[];
  /** Marked as unread in this app, even if they were read on eToro */
  unread: string[];
  /** Until when the shown account's notifications were seen (the menu opened), in milliseconds: the badge counts newer unread ones */
  seen: number;
}

/** 1 = Strong Buy to 5 = Strong Sell, null = Zacks doesn't rank it */
/** A change of a ticker's Zacks rank: from that day on (yyyy-mm-dd) it was this; null = none */
export interface ZacksChange { day: string; rank: number | null }
/** One of the user's watchlists at eToro. total can be more than the items eToro gives at once. */
export interface EtoroList { id: string; name: string; total: number; items: { symbol: string; name: string }[] }
/** What eToro says about a company or coin */
export interface About { text: string; website?: string; employees?: number; founded?: string; ceo?: string; industry?: string }
/** forwardPe: the price over Zacks' earnings estimate for the running fiscal year, null = it gives none */
export interface ZacksRank { rank: number | null; forwardPe?: number | null; history?: ZacksChange[] }

export interface Point { time: number; price: number }
export const DRAWING_TYPES = [
  'trend', 'ray', 'hline', 'hray', 'vline', 'channel', 'regression', 'path', 'curve', 'rect', 'triangle',
  'fib', 'priceRange', 'dateRange', 'bars', 'avwap', 'target',
] as const;
export type DrawingType = (typeof DRAWING_TYPES)[number];
export type LineStyle = 'solid' | 'dashed' | 'dotted';
/** A level of a Fib retracement. opacity 0 = no line and no label, but it still limits the fill, in its colour. */
export interface FibLevel { value: number; color: string; opacity: number; on: boolean }
export interface Style {
  /** "#rrggbb", or "auto": black in light mode, white in dark mode. Texts have the same colour. */
  color: string;
  /** Percent, 10 to 100 */
  opacity: number;
  width: number;
  line: LineStyle;
  fill: string;
  /** Percent, 0 = no fill */
  fillOpacity: number;
  textSize: number;
  textH: 'left' | 'center' | 'right';
  /** top = above the line or rectangle, middle = on the line or inside, bottom = below. On a vertical line: the end of it. */
  textV: 'top' | 'middle' | 'bottom';
  /** Fib retracement and regression trend */
  extendRight: boolean;
  /** Fib retracement: its levels also go to the left edge */
  extendLeft?: boolean;
  /** Fib retracement, as in TradingView's settings (the user's wish, 2026-12-19). Without it (drawings from before)
   * the levels come from levels, hiddenLevels and oneColor; with it those are kept in step for the scale and older code. */
  fibLevels?: FibLevel[];
  /** Fib retracement: 0 at the first point, 1 at the second */
  reverse?: boolean;
  /** Fib retracement: prices beside the levels (missing: as levelLabels) */
  prices?: boolean;
  /** Fib retracement: levels shown as percents (61.8%) rather than values (0.618) */
  percents?: boolean;
  /** Fib retracement: the line between the two points */
  trendColor?: string;
  trendStyle?: LineStyle;
  trendWidth?: number;
  /** In percent */
  trendOpacity?: number;
  /** Fib retracement */
  levels: number[];
  /** Levels without a line; they still limit the fill */
  hiddenLevels: number[];
  oneColor: boolean;
  /** Names and prices of the levels */
  levelLabels: boolean;
  /** Dashed line between the two points */
  trendLine: boolean;
  /** Regression trend: distance of the outer lines, in standard deviations */
  deviations: number;
  /** Bars pattern: reversed in time, upside down */
  mirror: boolean;
  flip: boolean;
}
export interface Shape {
  type: DrawingType;
  points: Point[];
  style: Style;
  text?: string;
  /** Bars pattern: open, high, low and close of each bar, relative to the first open */
  bars?: number[][];
  /** Bars pattern: what it was copied from. Missing in those from before this was saved, and imported ones. */
  source?: PatternSource;
}
/** from, to = the first and last bar, in UTC seconds */
export interface PatternSource { symbol: string; interval: Interval; from: number; to: number }
export interface Drawing extends Shape {
  id: string; symbol: string; groupId: string;
  /** Shown on this interval and shorter ones */
  upTo: Interval;
}
/** A saved style, and text if it had one, for one kind of shape */
export interface Template { id: string; name: string; type: DrawingType; style: Style; text?: string }
/** symbol = the ticker that the group is of (the user's wish, 2026-12-21); without one it is of all: the built-in groups and TradingView's */
export interface Group { id: string; name: string; visible: boolean; symbol?: string }

/** Built-in groups for lines that are not drawings */
export const ORDERS_GROUP = 'orders';
export const POSITIONS_GROUP = 'positions';
export const WAITING_GROUP = 'waiting';
export const ALARMS_GROUP = 'alarms';
/** Markers of closed positions */
export const CLOSED_GROUP = 'closed';
/** Support and resistance found among the bars */
export const LEVELS_GROUP = 'levels';
/** Stop losses and take profits of positions, orders and waiting orders (apart since 2026-12-19, the user's wish) */
export const STOPS_GROUP = 'stops';
export const PROFITS_GROUP = 'profits';
export const LINE_GROUPS = [ORDERS_GROUP, POSITIONS_GROUP, WAITING_GROUP, ALARMS_GROUP, CLOSED_GROUP, LEVELS_GROUP, STOPS_GROUP, PROFITS_GROUP];
export const DEFAULT_GROUP = 'general';
/** Drawings imported from TradingView: shared by the tickers, listed where it has some */
export const TRADINGVIEW_GROUP = 'tradingview';
/**
 * The groups' list from the top in the order they are drawn, the top one over the others (the user's wish, 2026-12-19): the
 * built-in line groups, then the drawings' groups in the user's order (General first until moved), Support and resistance at the bottom
 */
const DRAWN_ON_TOP = [CLOSED_GROUP, ALARMS_GROUP, ORDERS_GROUP, PROFITS_GROUP, STOPS_GROUP, POSITIONS_GROUP, WAITING_GROUP];
/** Drawing order, the top first, also the list's: the drawings' own groups on top (the user's wish, 2026-12-19), support and resistance last */
export const groupRank = (id: string) => (id === LEVELS_GROUP ? 1000 : DRAWN_ON_TOP.includes(id) ? DRAWN_ON_TOP.indexOf(id) : -1);

/** symbol = ticker in this app (notes written here), tvSymbol = ticker on TradingView (imported notes); times in milliseconds */
export interface Note { id: string; symbol?: string; tvSymbol?: string; title: string; text: string; created: number; modified: number; favorite?: boolean }
export interface ImportResult {
  kind: 'drawing' | 'note'; added: number; updated: number; unchanged: number;
  skipped: { name: string; reason: string }[]; remarks: string[];
}

export const FLAGS = ['red', 'pink', 'orange', 'yellow', 'light-green', 'green', 'cyan', 'purple', 'blue'] as const;
export type Flag = (typeof FLAGS)[number];
/** A section, an instrument of this app (symbol), or something from TradingView that eToro doesn't have (tv; a text without a colon is only a label) */
/** folded = of a section: its entries are hidden; of a ticker: it is hidden while it is a subitem */
export interface ListItem { section?: string; folded?: boolean; symbol?: string; tv?: string }
/** favorite = its place in the row of buttons, null = not there */
export interface Watchlist { id: string; name: string; favorite: number | null }
/** By the sections' names, in milliseconds. used = a ticker in it was opened, or it was unfolded. since = when the app began to note both. */
export interface SectionUses { since: number; sections: Record<string, { modified?: number; used?: number }> }
/** What an import would bring. missing = entries that eToro doesn't have; exists = imported before */
export interface WatchlistImport {
  lists: { key: string; name: string; items: number; sections: number; missing: number; exists: boolean }[];
  flags: number;
}

/** ratio = new shares for one old. adjusted = the prices from before it were changed to fit those after it. time in UTC seconds. */
export interface Split { time: number; ratio: number; adjusted: boolean }
/** What was moved to other prices, by id, so that it can be put back */
export interface Scaled { drawings: string[]; alarms: string[]; waiting: string[] }
/** Something a company did that matters to its shareholders. time in milliseconds. undo = what the app changed because of it. */
export interface CorporateEvent {
  id: string; symbol: string; kind: 'split' | 'renamed' | 'filing' | 'quiet' | 'waiting' | 'listing' | 'near' | 'expiry'; text: string; time: number; url?: string;
  /** Of one account only (shown only while it is): main = demo or the simulator; none = of both */
  account?: 'main' | 'real';
  /** The position or order it is about, and its kind */
  of?: { kind: 'position' | 'order' | 'waiting'; id: string };
  /** The levels that a near notification names, for "Hide frame" */
  levels?: { kind: 'stopLoss' | 'takeProfit' | 'trigger' | 'auto'; price: number }[];
  undo?: Scaled & { symbol: string; factor: number };
}

export const BACKUP_EVERY = ['off', 'daily', 'weekly'] as const;
export type BackupEvery = (typeof BACKUP_EVERY)[number];
/** last = when the newest regular backup was written (milliseconds); kept = how many stay */
export interface BackupView { every: BackupEvery; last: number | null; kept: number; folder: string }

export interface AppState {
  mode: Mode; maxOrderUsd: number;
  /** The real account can be shown: a key for it is set */
  realAvailable: boolean;
  /** Every instrument the app knows, in a watchlist or not */
  instruments: Instrument[];
  lists: Watchlist[];
  /** By symbol, or by flagKey for what eToro doesn't have */
  flags: Record<string, Flag>; flagDates: { since: number; at: Record<string, number> }; groups: Group[]; templates: Template[];
  /** Tickers with older prices from Yahoo */
  olderPrices: string[];
  /** TradingView symbols the user has set by hand, by eToro symbol */
  tvSymbols: Record<string, string>;
  /** TradingView tickers that have prices, within formulas that have none */
  availableParts: string[];
  /** Variants whose asset was found by the slow check (server/clashes.ts), beyond the lists in shared/assets.ts */
  assets: Record<string, string>;
  /** How swings of the closes are found (W column), set in its header */
  swingParams?: import('./columns').SwingParams;
}
