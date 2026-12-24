import type { Account, ClosedPosition, MarketQuote, Position, Split } from './types';

export interface PositionFigures {
  /** What it can be closed at now */
  price: number | null;
  /** Of the instrument since the last daily close, in its own currency and in percent */
  change: number | null; changePercent: number | null;
  /** In dollars, without fees, as eToro shows it */
  profit: number | null; profitPercent: number | null;
  /** The amount put in, plus the profit */
  value: number | null;
  /** Since the last daily close, or since it was opened if that was later */
  daily: number | null;
}

export function figures(p: Position, q: MarketQuote | undefined): PositionFigures {
  if (!q) return { price: null, change: null, changePercent: null, profit: null, profitPercent: null, value: null, daily: null };
  const price = p.side === 'buy' ? q.bid : q.ask;
  const dollars = (from: number) => (price - from) * (p.side === 'buy' ? 1 : -1) * p.units * (p.conversion ?? 1);
  const profit = dollars(p.openRate);
  const start = q.dayStart;
  const openedLater = !!p.opened && !!start && p.opened.slice(0, 10) > start.date;
  return {
    price, profit, profitPercent: p.amount ? (profit / p.amount) * 100 : null, value: p.amount + profit,
    change: start ? price - start.price : null, changePercent: start ? (price / start.price - 1) * 100 : null,
    daily: start ? (openedLater ? profit : dollars(start.price)) : null,
  };
}

type MarginFields = Pick<Position, 'side' | 'leverage' | 'openRate' | 'units' | 'conversion' | 'amount' | 'addedMargin'>;

/** What the position was opened with, without margin added later */
export const openingAmount = (p: MarginFields) => p.amount - (p.addedMargin ?? 0);

/**
 * The share of the opening amount a stop loss may lose before eToro moves money from the cash into the position: all of it for a buy
 * without leverage, half otherwise. Seen in the real account (December 2026): every position's loss at its stop loss is at most this
 * share, and with added margin it is this share plus the margin.
 */
export const freeLossShare = (p: Pick<Position, 'side' | 'leverage'>) => (p.side === 'buy' && (p.leverage ?? 1) === 1 ? 1 : 0.5);

/** Dollars lost if the price reaches `at`, without fees */
export const lossAt = (p: MarginFields, at: number) => (p.side === 'buy' ? p.openRate - at : at - p.openRate) * p.units * (p.conversion ?? 1);

/** The added margin eToro would hold with this stop loss */
export const marginForStop = (p: MarginFields, at: number) => Math.max(0, lossAt(p, at) - openingAmount(p) * freeLossShare(p));

/** The stop loss that goes with `margin` dollars of added margin, rounded towards the open price so no more is taken than asked for */
export function stopForMargin(p: MarginFields, margin: number, decimals: number) {
  const per = (openingAmount(p) * freeLossShare(p) + margin) / (p.units * (p.conversion ?? 1));
  const f = 10 ** decimals;
  return p.side === 'buy' ? Math.ceil((p.openRate - per) * f - 1e-6) / f : Math.floor((p.openRate + per) * f + 1e-6) / f;
}

/** What eToro shows as available cash + invested + profit/loss = total value */
export function summary(a: Account, quotes: Record<string, MarketQuote>) {
  const profit = a.positions.reduce((n, p) => n + (figures(p, quotes[p.symbol]).profit ?? p.profit ?? 0), a.copyProfit);
  return { cash: a.cash, invested: a.invested, profit, total: a.cash + a.invested + profit };
}

/** Why a position closed, as far as can be told: eToro's history doesn't say */
export type CloseCause = 'stopLoss' | 'takeProfit' | 'expiry' | 'other';
/** A close price this close to a stop loss or take profit counts as reaching it: eToro closes at the bid or ask, sometimes a little off */
const LEVEL_TOLERANCE = 0.005;
/** Minutes of the day (UTC) in which eToro closed expiring futures at their expiry in the real account's history (2023–2026) */
const EXPIRY_TIMES = [[600, 615], [900, 915]];

/**
 * At its stop loss or take profit if the close price reached it. A position in an expiring future that closed otherwise, at one of
 * the times eToro closes expiring contracts, probably closed at expiry. Everything else: closed by hand (or eToro, for another reason).
 */
export function closeCause(p: ClosedPosition): CloseCause {
  const long = p.side === 'buy';
  const { stopLoss: sl, takeProfit: tp, closeRate: rate } = p;
  if (sl && (long ? rate <= sl * (1 + LEVEL_TOLERANCE) : rate >= sl * (1 - LEVEL_TOLERANCE))) return 'stopLoss';
  if (tp && (long ? rate >= tp * (1 - LEVEL_TOLERANCE) : rate <= tp * (1 + LEVEL_TOLERANCE))) return 'takeProfit';
  if (/expiring future/i.test(p.name ?? '') || /\.FUT$/i.test(p.symbol)) {
    const d = new Date(p.closed);
    const minute = d.getUTCHours() * 60 + d.getUTCMinutes();
    if (EXPIRY_TIMES.some(([from, to]) => minute >= from && minute < to)) return 'expiry';
  }
  return 'other';
}

/** How many of today's shares one from before these splits has become: older prices are divided by it. A day's split counts from before New York opens. */
export const splitsSince = (splits: Split[], time: number) => splits.reduce((n, s) => (s.adjusted && time < s.time - 6 * 3600 ? n * s.ratio : n), 1);

/** Realized P/L of a closed position: what eToro states, less the fees as far as they are known */
export const netProfit = (p: ClosedPosition) => p.profit - (p.fees ?? 0);

/** Closed positions together. profit = before fees, as eToro states it; net = after fees. unknown = how many have no known fees; those are not in `fees`. */
export function closedSummary(list: ClosedPosition[]) {
  const sum = (value: (p: ClosedPosition) => number) => list.reduce((n, p) => n + value(p), 0);
  const [invested, profit, net] = [sum((p) => p.amount), sum((p) => p.profit), sum(netProfit)];
  return {
    invested, profit, net, percent: invested ? (net / invested) * 100 : null, end: invested + net,
    fees: sum((p) => p.fees ?? 0), estimated: list.some((p) => p.feesEstimated), unknown: list.filter((p) => p.fees === null).length,
  };
}

const DAY = 86_400;

/** A sloped line on the chart: the price at `start` (UTC seconds), changing by `perDay`. rough = the slope may be too steep (see Position.dailyFeeFrom). */
export interface BepLine { start: number; price: number; perDay: number; rough: boolean }

/**
 * Breakeven prices of one asset: where closing all its open positions would bring back their fees (open), and also what
 * its closed positions made or lost (all). Overnight fees keep coming, so both move by the estimated fees per day. They
 * start when the open positions were last changed: before that, other positions counted. null = no open positions, or
 * long and short ones that almost cancel each other, which leaves no meaningful price.
 */
export function breakeven(open: Position[], closed: ClosedPosition[], now = Date.now()): { open: BepLine | null; all: BepLine | null } {
  // Dollars per unit of price, for each position and together
  const weight = (p: Position) => (p.side === 'buy' ? 1 : -1) * p.units * (p.conversion ?? 1);
  const net = open.reduce((n, p) => n + weight(p), 0);
  const gross = open.reduce((n, p) => n + Math.abs(weight(p)), 0);
  if (!open.length || Math.abs(net) < 0.05 * gross) return { open: null, all: null };
  const cost = open.reduce((n, p) => n + weight(p) * p.openRate + (p.fees ?? 0), 0);
  const perDay = open.reduce((n, p) => n + (p.dailyFee ?? 0), 0) / net;
  const rough = open.some((p) => p.dailyFeeFrom === 'opened' && p.dailyFee);
  const realized = closed.reduce((n, p) => n + netProfit(p), 0);
  const seconds = now / 1000;
  const latest = (times: (string | undefined)[]) => Math.max(0, ...times.map((t) => Date.parse(t ?? '') / 1000 || 0));
  const opened = latest(open.map((p) => p.opened)) || seconds;
  const line = (atNow: number, start: number): BepLine => ({ start, price: atNow - (perDay * (seconds - start)) / DAY, perDay, rough });
  return {
    open: line(cost / net, opened),
    all: line((cost - realized) / net, Math.max(opened, latest(closed.map((p) => p.closed)))),
  };
}

/** Periods over which realized P/L can be counted, by when positions were closed */
export const PERIODS = {
  all: 'All time', '7d': '7D', '30d': '30D', '3m': '3M', '6m': '6M', '1y': '1Y', '2y': '2Y', '3y': '3Y', '4y': '4Y', '5y': '5Y',
  week: 'This week', month: 'This month', year: 'This year',
} as const;
/** from: = since a day the user chose (yyyy-mm-dd) */
export type Period = keyof typeof PERIODS | `from:${string}`;
const DATE = /^from:(\d{4})-(\d{2})-(\d{2})$/;
export const isPeriod = (value: unknown): value is Period => typeof value === 'string' && (Object.hasOwn(PERIODS, value) || value.startsWith('from:'));
export function periodName(period: Period): string {
  if (!period.startsWith('from:')) return PERIODS[period as keyof typeof PERIODS];
  const start = periodStart(period);
  return start === null ? PERIODS.all : `Since ${new Date(start).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

/** When the period begins, in milliseconds, in the local time zone; null = no limit. Weeks begin on Monday. */
export function periodStart(period: Period, now = Date.now()): number | null {
  const d = new Date(now);
  const midnight = (year: number, month: number, day: number) => new Date(year, month, day).getTime();
  const [y, m, day] = [d.getFullYear(), d.getMonth(), d.getDate()];
  if (period.startsWith('from:')) {
    // A date that isn't finished being typed sets no limit
    const found = DATE.exec(period);
    return found && Number(found[1]) >= 1900 ? midnight(Number(found[1]), Number(found[2]) - 1, Number(found[3])) : null;
  }
  const years = /^(\d)y$/.exec(period);
  if (years) return new Date(y - Number(years[1]), m, day, d.getHours(), d.getMinutes()).getTime();
  switch (period as Exclude<keyof typeof PERIODS, `${number}y`>) {
    case 'all': return null;
    case '7d': return now - 7 * 86_400_000;
    case '30d': return now - 30 * 86_400_000;
    case '3m': return new Date(y, m - 3, day, d.getHours(), d.getMinutes()).getTime();
    case '6m': return new Date(y, m - 6, day, d.getHours(), d.getMinutes()).getTime();
    case 'week': return midnight(y, m, day - ((d.getDay() + 6) % 7));
    case 'month': return midnight(y, m, 1);
    case 'year': return midnight(y, 0, 1);
  }
}

/** Closed positions within the period */
export function closedIn(list: ClosedPosition[], period: Period, now = Date.now()) {
  const start = periodStart(period, now);
  return start === null ? list : list.filter((p) => Date.parse(p.closed) >= start);
}

/** Closed positions that were opened within the period */
export function openedIn(list: ClosedPosition[], period: Period, now = Date.now()) {
  const start = periodStart(period, now);
  return start === null ? list : list.filter((p) => Date.parse(p.opened) >= start);
}
