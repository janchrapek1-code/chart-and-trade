import { assetOf } from './assets';
import { sourceOf } from './external';
import { parseFormula } from './formula';
import type { Instrument } from './types';

// How many decimals the chart, the watchlist and the tables show. What is sent or edited keeps all that the price has (decimalsOf in geometry.ts).

const PAIR = /^([A-Z]{3})([A-Z]{3})(\.[A-Z]{3}\d\d)?$/;
const CURRENCIES = new Set('USD EUR GBP JPY CHF AUD NZD CAD PLN SEK NOK DKK CZK HUF RON TRY MXN BRL CLP COP PEN ZAR SGD HKD CNH CNY KRW INR THB IDR MYR PHP TWD ILS AED SAR'.split(' '));
/** eToro numbers its coins from 100000. Its futures begin at 200000. */
const isCoinId = (id: number) => id >= 100_000 && id < 200_000;
/** A coin or a pair of coins, at eToro or Gate.io: those that get their volume from an exchange */
export const isCoin = (symbol: string, known?: Instrument): boolean => {
  const source = sourceOf(symbol);
  return source ? source === 'Gate.io' : !!known && isCoinId(known.id);
};

/** A pair of currencies such as EURUSD or USDPLN */
export const isCurrencyPair = (symbol: string): boolean => {
  const pair = PAIR.exec(symbol.toUpperCase());
  return !!pair && CURRENCIES.has(pair[1]) && CURRENCIES.has(pair[2]);
};

/** null = not known */
function isCryptoOrForex(symbol: string, known?: Instrument): boolean | null {
  const source = sourceOf(symbol);
  // Market caps and dominance (CoinMarketCap) aren't prices of coins: the user wants them by the rules of the others
  if (source) return source === 'Gate.io' || source === 'Index Coop';
  if (known?.market === 'us' || known?.market === 'stock') return false;
  if (known && isCoinId(known.id)) return true;
  if (isCurrencyPair(symbol)) return true;
  return known ? false : null;
}

/** The most from 10 up: 2, or 4 for forex and crypto and formulas of only these. Below 10 all may have 4 (shownDecimals). */
export function maxDecimals(symbol: string, instruments: Instrument[]): 2 | 4 {
  // Asked for in every row of the tables, and the history has thousands
  let cache = found.get(instruments);
  if (!cache) found.set(instruments, (cache = new Map()));
  if (!cache.has(symbol)) cache.set(symbol, findMax(symbol, instruments));
  return cache.get(symbol)!;
}
const found = new WeakMap<Instrument[], Map<string, 2 | 4>>();

function findMax(ticker: string, instruments: Instrument[]): 2 | 4 {
  const symbol = assetOf(ticker);
  // Formulas are in capitals, some of eToro's tickers aren't
  const find = (s: string) => instruments.find((i) => i.symbol === s) ?? instruments.find((i) => i.symbol.toUpperCase() === s.toUpperCase());
  const formula = sourceOf(symbol) ? null : parseFormula(symbol);
  const parts = (formula?.symbols ?? [symbol]).map((s) => isCryptoOrForex(s, find(s)));
  return parts.includes(true) && !parts.includes(false) ? 4 : 2;
}

/**
 * exact = what the prices have, max = from maxDecimals(), values = recent ones, the newest last, or just one. Below 10 the limit
 * is 4. If all of them are so small that this would leave less than two digits (0.0000 for a coin), they get three digits instead.
 */
export function shownDecimals(exact: number, max: number, values: number[]): number {
  const size = values.reduce((n, v) => Math.max(n, Math.abs(v)), 0);
  const limit = Math.abs(values.at(-1) ?? 0) < 10 ? 4 : max;
  const enough = size > 0 && size < 10 ** (1 - limit) ? 2 - Math.floor(Math.log10(size)) : limit;
  return Math.min(exact, enough);
}

/** A price written out: below 0.001 only the digits after the zeros, …234 for 0.0000000000234 (the user's wishes, 2026-12-21). Only for what is shown, never for a field's value. */
export const tiny = (text: string) => text.replace(/^([−+-]?)0\.000+(?=[1-9])/, '$1…');

/** The same for a number that goes into a text: below 0.001 rounded to three digits, anything else as it is */
export function priceText(n: number): string {
  if (n === 0 || !(Math.abs(n) < 0.001)) return String(n);
  return tiny(n.toFixed(2 - Math.floor(Math.log10(Math.abs(n)))).replace(/0+$/, ''));
}
