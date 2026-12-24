import { shownDecimals, tiny } from '../shared/decimals';

const formats = new Map<string, Intl.NumberFormat>();
/** The same as toLocaleString, which makes a formatter each time: that took a second for the table of History */
function english(n: number, min: number, max: number) {
  const key = `${min}|${max}`;
  let format = formats.get(key);
  if (!format) formats.set(key, (format = new Intl.NumberFormat('en-US', { minimumFractionDigits: min, maximumFractionDigits: max })));
  return format.format(n);
}

/** Decimals of an amount that isn't a price, as on the labels of closed positions' rays: none from 100, one from 10, else two */
export const places = (n: number) => { const a = Math.abs(n); return a >= 99.5 ? 0 : a >= 9.995 ? 1 : 2; };
/** Units (of a position, on a close marker). One so small that two decimals would show nothing gets two digits instead. */
export function quantity(n: number) {
  if (n !== 0 && Math.abs(n) < 0.005) return english(n, 0, 1 - Math.floor(Math.log10(Math.abs(n))));
  return english(n, places(n), places(n));
}
/** A long name cut to about 20 characters, for the tables: whole in the ticker's hint */
export const trimmed = (name: string | undefined, most = 20) => (name && name.length > most ? `${name.slice(0, most - 1).trimEnd()}…` : name ?? '');
/** For single prices, as in messages and dialogs: at least two decimals, more where the price has them */
export const formatPrice = (n: number) => tiny(english(n, 2, Math.abs(n) >= 1 ? 5 : n !== 0 && Math.abs(n) < 0.001 ? 2 - Math.floor(Math.log10(Math.abs(n))) : 6));

/** In the watchlist and tables, with the chart's decimals: max = maxDecimals() of the ticker. What is edited or sent isn't rounded by it. */
export const wholePrice = (n: number, max: number) => english(n, 2, shownDecimals(12, max, [n]));
export const tablePrice = (n: number, max: number) => tiny(wholePrice(n, max));
/** In the watchlist no decimals from 1000 up, and below 0.001 only the digits after the zeros: …284 for 0.00000284 (the user's wishes, 2026-12-18) */
export function watchPrice(n: number, max: number) {
  if (Math.abs(n) >= 1000) return english(n, 0, 0);
  return tablePrice(n, max);
}

export const dollars = (n: number) => `${n < 0 ? '−' : ''}$${english(Math.abs(n), places(n), places(n))}`;

/** With the sign in front: −1.25%, +0.30 or −$0.08. Without decimals given, as places() says (the user's wish, 2026-12-21). */
export function signed(n: number | null | undefined, unit: '%' | '$' | '' = '', given?: number) {
  if (n === null || n === undefined || !Number.isFinite(n)) return '–';
  const decimals = given ?? places(n);
  const text = english(Math.abs(n), decimals, decimals);
  const sign = Number(Math.abs(n).toFixed(decimals)) === 0 ? '' : n < 0 ? '−' : '+';
  return `${sign}${unit === '$' ? '$' : ''}${text}${unit === '%' ? '%' : ''}`;
}

export const tone = (n: number | null | undefined) => (!n || Math.abs(n) < 0.005 ? '' : n > 0 ? 'up' : 'down');
