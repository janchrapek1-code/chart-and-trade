import { FED_FUNDS, FED_FUNDS_TV, INDICES, ORIGINALS, yieldSymbol } from './external';
import { parseFormula } from './formula';
import { CALCULATIONS, CURRENCIES, US } from './tradingview';
import type { Flag, ListItem } from './types';

/** What "Copy watchlists" in public/tradingview-copy-drawings.user.js puts on the clipboard */
export const WATCHLISTS_FORMAT = 'etoro-trading-watchlists-1';
/** type = custom or colored; a coloured list has a colour instead of a name and holds the symbols with that flag */
export interface TvList { key: string; type: string; name?: string | null; color?: string | null; symbols: string[] }

/** kind = what the eToro instrument must be, because the same letters can be a share and a coin */
export interface Candidate { symbol: string; kind: 'share' | 'crypto' | 'other' }

/** eToro's endings for TradingView's exchanges, the likeliest first */
const ENDINGS: Record<string, string[]> = {
  LSE: ['L'], LSIN: ['L'], XETR: ['DE'], FWB: ['DE'], SWB: ['DE'], GETTEX: ['DE'], TRADEGATE: ['DE'], BER: ['DE'], DUS: ['DE'], HAM: ['DE'], HAN: ['DE'], MUN: ['DE'],
  GPW: ['WA'], NEWCONNECT: ['WA'], EURONEXT: ['PA', 'NV', 'BR', 'LS', 'IR', 'OL'], EURONEXTPAR: ['PA'], EURONEXTAMS: ['NV'], EURONEXTBRU: ['BR'], EURONEXTLIS: ['LS'],
  MIL: ['MI'], BME: ['MC'], HKEX: ['HK'], OMXCOP: ['CO'], OMXSTO: ['ST'], NGM: ['ST'], OMXHEX: ['HE'], OSL: ['OL'], SIX: ['SW', 'ZU'], VIE: ['VI'], BET: ['BU'],
  ASX: ['ASX', 'AX'], TSE: ['T'], KRX: ['KR'], TWSE: ['TW'], SGX: ['SI'], TADAWUL: ['SA'], DFM: ['AE', 'DU'], ADX: ['AD', 'DH'], SSE: ['SS'], SZSE: ['SZ'],
  OMXICE: ['IC'], OMXTSE: ['ET'], OMXRSE: ['LV'], OMXVSE: ['LT'],
};
/** Commodities and indices. eToro has no indices themselves, but contracts that follow them. */
const OTHER: Record<string, string> = {
  'TVC:GOLD': 'GOLD', 'OANDA:XAUUSD': 'GOLD', 'FX_IDC:XAUUSD': 'GOLD', 'FOREXCOM:XAUUSD': 'GOLD', 'PEPPERSTONE:XAUUSD': 'GOLD', 'FX:XAUUSD': 'GOLD',
  'TVC:SILVER': 'SILVER', 'OANDA:XAGUSD': 'SILVER', 'FX_IDC:XAGUSD': 'SILVER', 'FX:XAGUSD': 'SILVER', 'TVC:PLATINUM': 'PLATINUM', 'TVC:USOIL': 'OIL',
  'TVC:PALLADIUM': 'PALLADIUM.FUT', 'PEPPERSTONE:NATGAS': 'NATGAS', 'CAPITALCOM:NATURALGAS': 'NATGAS', 'PEPPERSTONE:COCOA': 'COCOA.FUT', 'PEPPERSTONE:SUGAR': 'SUGAR.FUT',
  'CAPITALCOM:COPPER': 'COPPER.FUT', 'PEPPERSTONE:COPPER': 'COPPER.FUT', 'FUSIONMARKETS:OJ': 'OJ.FUT',
  'TVC:DXY': 'USDOLLAR', 'CAPITALCOM:DXY': 'USDOLLAR', 'SP:SPX': 'SPX500', 'TVC:SPX': 'SPX500', 'SPCFD:SPX': 'SPX500', 'FOREXCOM:SPXUSD': 'SPX500', 'OANDA:SPX500USD': 'SPX500',
  'NASDAQ:NDX': 'NSDQ100', 'TVC:NDQ': 'NSDQ100', 'DJ:DJI': 'DJ30', 'TVC:DJI': 'DJ30', 'TVC:RUT': 'RTY', 'RUSSELL:RUT': 'RTY',
  'XETR:DAX': 'GER40', 'TVC:DEU40': 'GER40', 'TVC:UKX': 'UK100', 'TVC:CAC40': 'FRA40', 'TVC:NI225': 'JPN225', 'TVC:HSI': 'HKG50', 'HSI:HSI': 'HKG50', 'TVC:SX5E': 'EUSTX50', 'TVC:IBEX35': 'ESP35',
  'FOREXCOM:CHINA50': 'CHINA50', 'FX:CHN50': 'CHINA50', 'SPREADEX:FTSE': 'UK100',
  'EIGHTCAP:ASX200': 'AUS200', 'FOREXCOM:EU50': 'EUSTX50', 'TVC:AEX': 'NL25', 'TVC:UKOIL': 'EuroOIL',
  // Futures: the contract that follows the same index or commodity. GAB = German power, NBP = British gas, NCF = coal (Newcastle, eToro's is another kind), ECF = EU carbon.
  'CME_MINI:ES1!': 'SPX500', 'CME_MINI:NQ1!': 'NSDQ100', 'CME_MINI:RTY1!': 'RTY', 'CBOT_MINI:YM1!': 'DJ30', 'CME:NKD1!': 'JPN225', 'OSE:NK2251!': 'JPN225', 'HKEX:HSI1!': 'HKG50',
  'COMEX:GC1!': 'GOLD', 'COMEX:SI1!': 'SILVER', 'COMEX:HG1!': 'COPPER.FUT', 'NYMEX:PL1!': 'PLATINUM', 'NYMEX:PA1!': 'PALLADIUM.FUT', 'NYMEX:CL1!': 'OIL', 'NYMEX:RB1!': 'Gasoline.FUT',
  'NYMEX:NG1!': 'NATGAS', 'NYMEX:TTF1!': 'EuroNatGas.FUT', 'NYMEX:NBP1!': 'UKNatGas.FUT', 'ICEENDEX:GAB1!': 'POWER.FUT', 'ICEENDEX:GAB2!': 'POWER.FUT', 'ICEEUR:NCF1!': 'COAL.FUT',
  'ICEEUR:ECF1!': 'Carbon.FUT', 'FX:CARBONF': 'Carbon.FUT', 'ICEUS:CC1!': 'COCOA.FUT', 'ICEUS:OJ1!': 'OJ.FUT', 'CBOT:ZS1!': 'Soybeans.FUT', 'CME:BTC1!': 'BTC', 'BNC:BLX': 'BTC',
};
/** Companies whose ticker changed, or that eToro has on another exchange */
const SHARES: Record<string, string> = { 'NYSE:SQ': 'XYZ', 'NASDAQ:ZI': 'GTM', 'NYSE:ATGE': 'CVSA', 'TSX:CLS': 'CLS' };
/** Coins with another symbol on eToro; xM = the price of a million */
const COIN_NAMES: Record<string, string> = { EOS: 'A', PEPE: 'PEPExM', SHIB: 'SHIBxM' };
const COIN_EXCHANGES = new Set([
  'BINANCE', 'BITSTAMP', 'COINBASE', 'KRAKEN', 'CRYPTO', 'BYBIT', 'BITFINEX', 'KUCOIN', 'OKX', 'GATE', 'GATEIO', 'MEXC', 'HTX', 'HUOBI', 'GEMINI', 'BITGET', 'POLONIEX', 'KCEX', 'FTX',
]);
/** Currency pairs that eToro doesn't have, worked out from ones it has */
const CROSSES: Record<string, string> = {
  'OANDA:GBPPLN': 'FX:GBPUSD*FX:USDPLN', 'SIX:HODLV.USD': 'SIX:HODLV/FX:USDCHF', 'SAXO:MXNJPY': 'FX:USDJPY/FX:USDMXN', 'FX_IDC:CNYUSD': '1/FX:USDCNH', 'CME:PLN1!': '1/FX:USDPLN',
};

const split = (tv: string) => /^([^:]+):([A-Z0-9._&-]+)$/.exec(tv.trim().toUpperCase()) ?? [];

/** A calculation that gives the price of a pair: BINANCE:SOLETH is SOL in dollars / ETH in dollars */
export function crossOf(tv: string): string | null {
  const full = tv.trim().toUpperCase();
  if (Object.hasOwn(CROSSES, full)) return CROSSES[full];
  const [, exchange, ticker] = split(full);
  const [, coin, base] = (COIN_EXCHANGES.has(exchange) && /^([A-Z0-9]{2,10}?)(BTC|ETH|BNB)$/.exec(ticker)) || [];
  return coin ? `CRYPTO:${coin}USD/CRYPTO:${base}USD` : null;
}

/** The totals here have no stablecoins, so they must not be taken off again: TOTAL3-USDT is TOTAL3 */
export const withoutStable = (tv: string) => tv.replace(/(CRYPTOCAP:(?:TOTAL\w*|OTHERS)(?![\w.]))(?:\s*-\s*CRYPTOCAP:(?:USDT|USDC|DAI)(?![\w.]))+/gi, '$1').replace(/\((CRYPTOCAP:\w+)\)/gi, '$1');

/**
 * Indices without a source, by the US fund nearest to them. NCIQ tracks the same family of index. The others are only similar: BITW has Bitwise's
 * ten largest coins, IG's index BITA's; KRYP has CoinDesk's 20 coins (since February 2026), FXY is the yen against the dollar only.
 */
const FUNDS: Record<string, string> = { 'NASDAQ:NCID': 'NCIQ', 'IG:CRYPTOB10': 'BITW', 'PEPPERSTONE:CRYPTO20': 'KRYP', 'PEPPERSTONE:JPYX': 'FXY' };
const CALCULATED = new Map(Object.entries(CALCULATIONS).map(([symbol, tv]) => [tv, symbol]));
/** The single ticker that stands for a calculation */
export const calculationSymbol = (tv: string) => CALCULATED.get(tv.toUpperCase().replace(/\s+/g, ''));
const INDEX_NAMES = new Map(Object.entries(INDICES).flatMap(([symbol, i]) => i.tv.map((tv) => [tv, symbol] as const)));

/** The same figures at FRED, and some that are only similar (ORIGINALS in shared/external.ts) */
const AT_FRED: Record<string, string> = {
  'ECONOMICS:USCBBS': 'WALCL.FRED', 'ECONOMICS:USFTE': 'LNS12500000.FRED', 'ECONOMICS:USNFP': 'NFPCHG.FRED', 'ECONOMICS:USDGOET': 'DGXTCHG.FRED', 'ECONOMICS:USGSP': 'GCEC1.FRED',
  ...Object.fromEntries(Object.entries(ORIGINALS).filter(([, tv]) => !tv.startsWith('0-')).map(([symbol, tv]) => [tv, symbol])),
};

/** The symbol in this app of something with prices from outside eToro (shared/external.ts), if there can be one */
export function outsideSymbol(tv: string): string | null {
  const calculation = calculationSymbol(tv);
  if (calculation) return calculation;
  // KuCoin's tokens were about three times leveraged too
  const [, up] = /^KUCOIN:(BTC|ETH)UPUSDT$/.exec(tv.trim().toUpperCase()) ?? [];
  if (up) return `${up}3X`;
  const [, vix] = /^CBOE:(VX[12])!$/.exec(tv.trim().toUpperCase()) ?? [];
  if (vix) return `${vix}.CBOE`;
  if (Object.hasOwn(FUNDS, tv.trim().toUpperCase())) return `${FUNDS[tv.trim().toUpperCase()]}.YF`;
  const index = INDEX_NAMES.get(tv.trim().toUpperCase());
  if (index) return `${index}.YF`;
  const rate = yieldSymbol(tv.trim().toUpperCase());
  if (rate) return rate;
  if (FED_FUNDS_TV.has(tv.trim().toUpperCase())) return FED_FUNDS;
  const [, cap] = /^CRYPTOCAP:([A-Z0-9]+(?:\.D)?)$/.exec(tv.trim().toUpperCase()) ?? [];
  if (cap) return `${cap}.CAP`;
  const [, breadth] = /^INDEX:(S5(?:TH|OH|FI|TW))$/.exec(tv.trim().toUpperCase()) ?? [];
  if (breadth) return `${breadth}.YF`;
  if (Object.hasOwn(AT_FRED, tv.trim().toUpperCase())) return AT_FRED[tv.trim().toUpperCase()];
  const [, series] = /^FRED:([A-Z0-9]+)$/.exec(tv.trim().toUpperCase()) ?? [];
  if (series) return `${series}.FRED`;
  const [, exchange, ticker] = split(tv);
  // CCC is called Modivo now
  if (exchange === 'GPW' && ticker === 'CCC') return 'MDV.WA';
  if (exchange === 'GPW' || exchange === 'NEWCONNECT') return `${ticker.replaceAll('_', '-')}.WA`;
  // Yahoo writes share classes BRK-B
  if (US.has(exchange) && /^[A-Z.]+$/.test(ticker) && !Object.hasOwn(INDICES, ticker)) return `${ticker.replace('.', '-')}.YF`;
  // GATE:BTCUSDT.3L is the token BTC3L; .P = a perpetual future, which follows the coin
  const [, coin, kind = ''] = (COIN_EXCHANGES.has(exchange) && /^([A-Z0-9]+?)(?:USDT|USDC|USD)(?:\.(P|[2-5][LS]))?$/.exec(ticker)) || [];
  return coin ? `${coin}${kind === 'P' ? '' : kind}.GATE` : null;
}


const coinName = (coin: string) => (Object.hasOwn(COIN_NAMES, coin) ? COIN_NAMES[coin] : coin);

/** Possible eToro symbols for a single TradingView ticker, the likeliest first. None = eToro can't have it. */
export function candidates(tv: string): Candidate[] {
  const full = tv.trim().toUpperCase();
  if (Object.hasOwn(OTHER, full)) return [{ symbol: OTHER[full], kind: 'other' }];
  if (Object.hasOwn(SHARES, full)) return [{ symbol: SHARES[full], kind: 'share' }];
  const [, exchange, ticker] = split(full);
  if (!ticker) return [];
  // eToro adds .US when the plain letters are taken, for example by a coin
  if (US.has(exchange)) return [ticker, `${ticker}.US`].map((symbol) => ({ symbol, kind: 'share' }));
  if (Object.hasOwn(ENDINGS, exchange)) {
    if (exchange === 'HKEX') return [4, 5].map((n) => ({ symbol: `${ticker.padStart(n, '0')}.HK`, kind: 'share' }));
    const own = ticker.replaceAll('_', '-').replace(/\.$/, '');
    return ENDINGS[exchange].map((e) => ({ symbol: `${own}.${e}`, kind: 'share' }));
  }
  if (!CURRENCIES.has(exchange) && !COIN_EXCHANGES.has(exchange) && !/^(UNISWAP\w*|INDEX|SAXO|IDC)$/.test(exchange)) return [];
  if (/^[A-Z]{6}$/.test(ticker) && !ticker.endsWith('USDT')) {
    const coin = ticker.endsWith('USD') ? [{ symbol: coinName(ticker.slice(0, 3)), kind: 'crypto' as const }] : [];
    return [{ symbol: ticker, kind: 'other' }, ...coin];
  }
  const coin = /^([A-Z0-9]+?)(USDT|USDC|USD)(\.P)?$/.exec(ticker)?.[1];
  return coin ? [{ symbol: coinName(coin), kind: 'crypto' }] : [];
}

/** Whether an eToro type such as Stocks or Crypto is what was wanted */
export const isKind = (type: string, kind: Candidate['kind']) =>
  (kind === 'share' ? /stock|etf/i.test(type) : kind === 'crypto' ? /crypto/i.test(type) : !/stock|etf/i.test(type));

/** The tickers of a TradingView entry: one, or several for a calculation. Sections and labels have none. */
export function tickersOf(tv: string): string[] {
  if (tv.startsWith('###') || !tv.includes(':') || tv.startsWith('SIMULATED:')) return [];
  return parseFormula(tv)?.symbols ?? [tv];
}

/** Without characters that can't be seen. The one that joins emoji (200D) has to stay. */
export const visible = (s: string) => s.replace(/[\u200b\u200c\u200e\u200f\u2060-\u206f\ufeff]/g, '').trim();

const COLORS: Record<string, Flag> = { red: 'red', pink: 'pink', orange: 'orange', green: 'green', cyan: 'cyan', purple: 'purple', blue: 'blue' };
export const flagOf = (color: unknown): Flag | null => COLORS[String(color).toLowerCase()] ?? null;

/** Under which a flag is kept: the app's symbol, or the TradingView one if eToro doesn't have it */
export const flagKey = (item: { symbol?: string; tv?: string }) => item.symbol ?? `tv:${item.tv}`;

/** Each ticker once in a section, where it comes first there: several on TradingView can be the same one here */
export function merged(items: ListItem[]): ListItem[] {
  let seen = new Set<string>();
  return items.filter(({ section, symbol }) => {
    if (section !== undefined) seen = new Set();
    return symbol === undefined || (!seen.has(symbol) && seen.add(symbol));
  });
}

/** What can be only once in a section: a ticker, with a price or without, but no text */
export const entryKey = (i: ListItem) => i.symbol ?? (i.tv?.includes(':') ? `tv:${i.tv.toUpperCase()}` : null);

/** The entries of the section that the one at `at` is in, without its name: from start to before end */
export function areaOf(items: ListItem[], at: number): { start: number; end: number } {
  const start = items.slice(0, at + 1).findLastIndex((i) => i.section !== undefined) + 1;
  const end = items.findIndex((i, n) => n >= start && i.section !== undefined);
  return { start, end: end < 0 ? items.length : end };
}

/** Puts a ticker at `at`, unless the section there has it: a ticker can be in several sections, but once in each */
function putAt(items: ListItem[], symbol: string, at: number): ListItem[] {
  const { start, end } = areaOf(items, at - 1);
  if (items.slice(start, end).some((i) => i.symbol === symbol)) return items;
  return [...items.slice(0, at), { symbol }, ...items.slice(at)];
}

/** Puts a ticker behind the one that is open (row = which of them, if it is in several sections), or at the end */
export function withTicker(items: ListItem[], symbol: string, after: string | null, row?: ListItem | null): ListItem[] {
  const own = row && row.symbol === after ? items.indexOf(row) : -1;
  const at = own >= 0 ? own : after === null ? -1 : items.findIndex((i) => i.symbol === after);
  return putAt(items, symbol, at < 0 ? items.length : at + 1);
}

/**
 * Puts a ticker below the last of `rows` that is in the list: the row that was clicked and those added below it since,
 * so that several come in the order they were added. Below a folded section's name it unfolds it.
 */
export function withTickerBelow(items: ListItem[], symbol: string, rows: ListItem[]): ListItem[] {
  const at = items.findLastIndex((i) => rows.includes(i));
  if (at < 0) return putAt(items, symbol, items.length);
  const next = putAt(items, symbol, at + 1);
  if (next === items || items[at].section === undefined || !items[at].folded) return next;
  return next.map((i, n) => (n === at ? { ...i, folded: false } : i));
}

/** Moves an entry in front of the one at `to` (the length = to the end). A section takes its tickers along, a ticker its subitems (until `last`). */
export function moveItem(items: ListItem[], from: number, to: number, last = from + 1): ListItem[] {
  let end = last;
  if (items[from].section !== undefined) while (end < items.length && items[end].section === undefined) end++;
  if (to >= from && to <= end) return items;
  const part = items.slice(from, end);
  return to < from
    ? [...items.slice(0, to), ...part, ...items.slice(to, from), ...items.slice(end)]
    : [...items.slice(0, from), ...items.slice(end, to), ...part, ...items.slice(to)];
}

/** Moves several entries (their places, in order) in front of the one at `to` (items.length: to the end), keeping their order */
export function moveItems(items: ListItem[], picks: number[], to: number): ListItem[] {
  const picked = new Set(picks);
  const rest = items.filter((_, i) => !picked.has(i));
  const before = items.slice(0, to).reduce((n, _, i) => n + (picked.has(i) ? 0 : 1), 0);
  const next = [...rest.slice(0, before), ...picks.map((i) => items[i]), ...rest.slice(before)];
  return next.every((x, i) => x === items[i]) ? items : next;
}

const PICTURE = /^(?:\p{Regional_Indicator}{2}|\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})*)*)/u;
/** What stands on the button of a list: the emoji its name begins with, otherwise its first letters */
export function badge(name: string): string {
  const picture = PICTURE.exec(name)?.[0];
  // Some emoji are black and white signs unless the colour is asked for
  if (picture) return [...picture].length === 1 ? `${picture}\uFE0F` : picture;
  return [...name.trim()].slice(0, 2).join('');
}
