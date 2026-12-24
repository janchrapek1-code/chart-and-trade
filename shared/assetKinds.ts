import { sourceOf } from './external';

/** The lower panel's filters, as eToro's */
export const ASSET_KINDS = ['Stocks', 'ETFs', 'Crypto', 'Currencies', 'Commodities', 'Indices'] as const;
export type AssetKind = (typeof ASSET_KINDS)[number];

const PATTERNS: [RegExp, AssetKind][] = [[/stock/i, 'Stocks'], [/etf/i, 'ETFs'], [/crypto/i, 'Crypto'], [/forex|currenc/i, 'Currencies'], [/commodit/i, 'Commodities'], [/indic|index/i, 'Indices']];

/** type = what eToro calls it. Of tickers from elsewhere only coins and Warsaw shares are told apart; null = only under All. */
export function assetKind(symbol: string, type?: string): AssetKind | null {
  const source = sourceOf(symbol);
  if (source === 'Gate.io' || source === 'Index Coop') return 'Crypto';
  if (source) return /\.WA$/i.test(symbol) ? 'Stocks' : null;
  return PATTERNS.find(([pattern]) => type && pattern.test(type))?.[1] ?? null;
}
