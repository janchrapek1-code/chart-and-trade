/**
 * eToro's dated futures, such as NatGas.JAN27, have an expiry date in its list; its "expiring futures" (….FUT) have none.
 * Their names begin differently from the ticker that they are of.
 */
const ROOTS: Record<string, string[]> = {
  NATGAS: ['NatGas'], 'NATGAS.YF': ['NatGas'], OIL: ['OIL.WTI'], 'USOIL.YF': ['OIL.WTI'],
  GOLD: ['GOLD', '1OZ.GOLD'], SILVER: ['SILVER', '100.OZ.Silver'], COPPER: ['COPPER'],
  SPX500: ['SP500', 'Nano.SPX500'], 'SPX.YF': ['SP500', 'Nano.SPX500'], NSDQ100: ['NASDAQ', 'Nano.NASDAQ'], 'NDX.YF': ['NASDAQ', 'Nano.NASDAQ'],
  DJ30: ['DOW30'], 'DJI.YF': ['DOW30'], RTY: ['RUSSELL'], 'RUT.YF': ['RUSSELL'],
  BTC: ['BTC'], ETH: ['ETH'], EURUSD: ['EURUSD'], GBPUSD: ['GBPUSD'], AUDUSD: ['AUDUSD'], VIX: ['VIX'],
};
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DATED = new RegExp(`\\.(${MONTHS.join('|')})\\d\\d$`, 'i');
/** How many months ahead are asked about: the nearest contract is never further than a quarter */
const AHEAD = 6;

/** The dated futures that there may be of a ticker, from this month on. A dated future is its own. */
export function futuresOf(symbol: string, now: number): string[] {
  if (DATED.test(symbol)) return [symbol];
  const roots = ROOTS[symbol] ?? [];
  const at = new Date(now);
  return roots.flatMap((root) => Array.from({ length: AHEAD }, (_, i) => {
    const month = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + i, 1));
    return `${root}.${MONTHS[month.getUTCMonth()]}${String(month.getUTCFullYear()).slice(2)}`;
  }));
}

export interface Expiry { symbol: string; expires: string }
/** The one that ends first, of those that haven't ended */
export const nearestExpiry = (list: Expiry[], now: number): Expiry | null =>
  list.filter((x) => Date.parse(x.expires) > now).sort((a, b) => Date.parse(a.expires) - Date.parse(b.expires))[0] ?? null;
