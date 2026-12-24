import { stopForMargin } from './positions';
import type { OrderRequest, Side } from './types';

/** Checks a new stop loss and take profit for an open position against the current price. */
export function checkLevels(side: Side, price: number, stopLoss?: number, takeProfit?: number): string | null {
  const problem = checkOrder({ side, triggerRate: price, amount: 1, stopLoss, takeProfit }, Infinity);
  return problem && problem.replace('trigger price', 'current price').replace('short orders', 'short positions');
}

/**
 * eToro's default take profit: a profit of 10 times the amount, so the price moves 10/leverage of the trigger price. Seen on the real
 * account (SPXS ×5 opened at 30.11: take profit 90.31). A short can't make that much below ×10; then the lowest price, as eToro
 * does (0.0001 on such shorts).
 */
export function defaultTakeProfit(side: 'buy' | 'sellShort', triggerRate: number, leverage: number, decimals: number): number | undefined {
  if (!(triggerRate > 0) || !(leverage >= 1)) return undefined;
  const f = 10 ** decimals;
  const move = (triggerRate * 10) / leverage;
  return side === 'buy' ? Math.round((triggerRate + move) * f) / f : Math.max(1 / f, Math.round((triggerRate - move) * f) / f);
}

/** eToro only opens these with a stop loss */
export const needsStop = (side: Side, leverage: number) => side === 'sellShort' || leverage > 1;

/** The farthest stop loss for which eToro takes no money besides the amount. maxLoss = the share of the amount it may lose. */
export function defaultStopLoss(side: Side, triggerRate: number, leverage: number, decimals: number, maxLoss = 0.5): number | undefined {
  if (!(triggerRate > 0) || !(leverage >= 1) || !needsStop(side, leverage)) return undefined;
  // For an amount of $1 the margin makes up for another share than the usual half
  const stop = stopForMargin({ side, leverage, openRate: triggerRate, units: leverage / triggerRate, amount: 1 }, maxLoss - 0.5, decimals);
  return stop > 0 ? stop : undefined;
}

/** Orders above this amount get a warning */
export const LARGE_ORDER = 200;

/** Returns a message describing the first problem, or null when the order is acceptable. */
export function checkOrder(o: Omit<OrderRequest, 'requestId' | 'symbol'>, maxOrderUsd: number): string | null {
  const positive = (n: number) => Number.isFinite(n) && n > 0;
  if (!positive(o.triggerRate)) return 'The trigger price must be above zero.';
  if (!positive(o.amount)) return 'The amount must be above zero.';
  if (o.amount > maxOrderUsd) return `The amount is above your limit of $${maxOrderUsd} per order.`;
  if (o.leverage !== undefined && !(Number.isInteger(o.leverage) && o.leverage >= 1 && o.leverage <= 100)) return 'The leverage must be a whole number from 1 to 100.';
  if (o.stopLoss !== undefined && !positive(o.stopLoss)) return 'The stop loss must be above zero.';
  if (o.takeProfit !== undefined && !positive(o.takeProfit)) return 'The take profit must be above zero.';
  if (o.alarm !== undefined && !positive(o.alarm)) return 'The alarm must be above zero.';
  if (o.side === 'buy') {
    if (o.stopLoss === undefined && (o.leverage ?? 1) > 1) return 'eToro requires a stop loss with leverage.';
    if (o.stopLoss !== undefined && o.stopLoss >= o.triggerRate) return 'For a buy, the stop loss must be below the trigger price.';
    if (o.takeProfit !== undefined && o.takeProfit <= o.triggerRate) return 'For a buy, the take profit must be above the trigger price.';
  } else {
    if (o.stopLoss === undefined) return 'eToro requires a stop loss on short orders.';
    if (o.stopLoss <= o.triggerRate) return 'For a short, the stop loss must be above the trigger price.';
    if (o.takeProfit !== undefined && o.takeProfit >= o.triggerRate) return 'For a short, the take profit must be below the trigger price.';
  }
  return null;
}
