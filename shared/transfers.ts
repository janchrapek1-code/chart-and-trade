/**
 * Deposits into the trading account and withdrawals from it. eToro's API lists only those through eToro Money, so the
 * others are entered by hand in the Transfers tab (kept in the account's own database).
 */
export type TransferKind = 'deposit' | 'withdrawal';

/** Sent on window with the new TransfersView when transfers were imported elsewhere in the page */
export const TRANSFERS_EVENT = 'etoro-trading-transfers';

export interface Transfer {
  id: string;
  /** The day, YYYY-MM-DD, or eToro Money's time (ISO) */
  time: string;
  kind: TransferKind;
  /** In `currency`, always positive */
  amount: number;
  /** Three capitals, USD for dollars */
  currency: string;
  /** Dollars per unit as entered by hand; without it eToro's close of the currency on that day is taken */
  rate?: number | null;
  note?: string;
  /** Entered in the app, or read from eToro Money (which can't be changed here) */
  source: 'manual' | 'etoro-money';
}

/** A transfer as the tab shows it: with the rate used and the amount in dollars, null where no rate is known */
export interface ShownTransfer extends Transfer { usd: number | null; usedRate: number | null }

export interface TransfersView {
  list: ShownTransfer[];
  /** Why eToro Money's transfers couldn't be read */
  problem?: string;
}

/** Newest first; on the same day eToro Money's before those entered, then by id so the order stays */
export const byTime = (a: Transfer, b: Transfer) => b.time.slice(0, 10).localeCompare(a.time.slice(0, 10)) || b.time.localeCompare(a.time) || a.id.localeCompare(b.id);

/** The day of a transfer, YYYY-MM-DD (UTC for eToro Money's times) */
export const dayOf = (t: Pick<Transfer, 'time'>) => t.time.slice(0, 10);

export function inUsd(t: Transfer, rate: number | null): ShownTransfer {
  const used = t.currency === 'USD' ? 1 : t.rate ?? rate;
  return { ...t, usedRate: used ?? null, usd: used ? Math.round(t.amount * used * 100) / 100 : null };
}

/** Sums in dollars; `unknown` counts the transfers without a rate, which are left out */
export function transferTotals(list: ShownTransfer[]) {
  let [deposited, withdrawn, unknown] = [0, 0, 0];
  for (const t of list) {
    if (t.usd === null) unknown++;
    else if (t.kind === 'deposit') deposited += t.usd;
    else withdrawn += t.usd;
  }
  return { deposited, withdrawn, net: deposited - withdrawn, unknown };
}
