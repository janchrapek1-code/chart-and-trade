import { CURRENCIES, US } from './tradingview';

const PAIR = /^(USD|EUR|GBP|JPY|CHF|AUD|CAD|NZD|PLN|SEK|NOK){2}$/;

/** eToro's page about an instrument, which has the same symbol there */
export const etoroUrl = (symbol: string) => `https://www.etoro.com/markets/${encodeURIComponent(symbol)}`;

/** Pages about a US share or fund on other websites. Empty for anything else, as far as the symbols tell. */
export function researchLinks(symbol: string, tvSymbol: string): { name: string; url: string }[] {
  const exchange = tvSymbol.includes(':') ? tvSymbol.split(':')[0] : null;
  if (exchange ? CURRENCIES.has(exchange) || !US.has(exchange) : PAIR.test(symbol) || !/^[A-Z]+(\.[A-Z])?$/.test(symbol)) return [];
  const s = encodeURIComponent(symbol);
  return [
    { name: 'Estimize', url: `https://www.estimize.com/${s.toLowerCase()}?metric_name=revenue&chart=historical` },
    { name: 'Zacks', url: `https://www.zacks.com/stock/quote/${s}?q=${s}&icid=quote-stock_overview-search_popular-zcom-main_menu_wrapper-${s}` },
  ];
}
