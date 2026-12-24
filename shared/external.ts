import { parseFormula } from './formula';
import { bold } from './hints';
import type { Instrument, ListItem, MarketQuote } from './types';

/** Tickers that eToro has no prices for, with prices from elsewhere: Warsaw (XTB.WA), US funds (EPOL.YF) and indices (VIX.YF) from Yahoo Finance, US yields (US10Y.CNBC) from CNBC, coins (LUNA.GATE) from Gate.io. They can't be traded here. */
export const EXTERNAL_ID = -1;
// eToro lists some Warsaw shares too, but their prices stopped in July 2023
const WARSAW = /^[A-Z0-9][A-Z0-9-]*\.WA$/i;
const YAHOO = /^[A-Z0-9][A-Z0-9-]*\.YF$/i;
const COIN = /^[A-Z0-9]+\.GATE$/i;

/** Index Coop's leverage tokens (server/indexcoop.ts) */
const TOKEN = /^(BTC|ETH)[23]X$/i;

/**
 * US yields by their symbol here without .CNBC; the same at TradingView with TVC:, or tv. yahoo = the same yield there, 15 minutes late,
 * only for hours older than CNBC's three months. Yahoo has no others: ^IRX is the discount
 * rate of 3-month bills, about 0.1 points below their yield, and 2YY=F a future on the 2-year yield that is hardly traded.
 */
const YIELDS: Record<string, { cnbc: string; name: string; yahoo?: string; tv?: string }> = {
  US01MY: { cnbc: 'US1M', name: 'US 1-month Treasury yield' }, US03MY: { cnbc: 'US3M', name: 'US 3-month Treasury yield' },
  US01Y: { cnbc: 'US1Y', name: 'US 1-year Treasury yield' }, US02Y: { cnbc: 'US2Y', name: 'US 2-year Treasury yield' },
  US03Y: { cnbc: 'US3Y', name: 'US 3-year Treasury yield' }, US05Y: { cnbc: 'US5Y', name: 'US 5-year Treasury yield', yahoo: '^FVX', tv: 'TVC:FVX' },
  US10Y: { cnbc: 'US10Y', name: 'US 10-year Treasury yield', yahoo: '^TNX', tv: 'TVC:TNX' }, US30Y: { cnbc: 'US30Y', name: 'US 30-year Treasury yield', yahoo: '^TYX', tv: 'TVC:TYX' },
};
const yieldOf = (symbol: string) => { const [, name] = /^(.+)\.CNBC$/.exec(symbol.toUpperCase()) ?? []; return name && Object.hasOwn(YIELDS, name) ? YIELDS[name] : undefined; };
/** What CNBC calls it */
export const cnbcSymbol = (symbol: string) => yieldOf(symbol)?.cnbc;
export const yieldSymbol = (tv: string) => { const found = Object.entries(YIELDS).find(([name, y]) => tv === `TVC:${name}` || tv === y.tv); return found ? `${found[0]}.CNBC` : null; };
export const olderAtYahoo = (symbol: string) => yieldOf(symbol)?.yahoo !== undefined;

/** The effective federal funds rate of each working day. FRED's FEDFUNDS is its average per month. */
export const FED_FUNDS = 'FEDFUNDS.FED';
export const FED_FUNDS_TV = new Set(['FRED:FEDFUNDS', 'FRED:DFF', 'FRED:EFFR']);

/** The market caps that can be found by name in the search. Unlike TradingView's, none counts stablecoins, except their own share (USDT.D): the user wants it so. */
export const CAPS: Record<string, string> = {
  TOTAL: 'Crypto market cap without stablecoins', TOTAL2: 'Crypto market cap without BTC and stablecoins', TOTAL3: 'Crypto market cap without BTC, ETH and stablecoins', TOTALES: 'Crypto market cap without stablecoins',
  TOTAL3ES: 'Crypto market cap without BTC, ETH and stablecoins', OTHERS: 'Crypto market cap without the 10 largest and stablecoins', 'BTC.D': 'Bitcoin dominance (market cap, % of crypto without stablecoins)', 'ETH.D': 'Ethereum dominance (market cap, % of crypto without stablecoins)', 'USDT.D': 'Tether dominance (market cap, % of all crypto)',
};

/** Economic data (server/fred.ts) */
const FRED = /^[A-Z0-9]+\.FRED$/i;
/** Market values of coins, like TradingView's CRYPTOCAP but without stablecoins: TOTAL.CAP, BTC.D.CAP (server/marketcap.ts) */
const CAP = /^[A-Z0-9]+(\.D)?\.CAP$/i;

/** The nearest VIX future and the one after it (server/vixfutures.ts), like TradingView's CBOE:VX1! and VX2! */
export const VIX_FUTURES: Record<string, string> = { 'VX1.CBOE': 'VIX future, nearest month', 'VX2.CBOE': 'VIX future, second month' };
const vixFuture = (symbol: string) => (Object.hasOwn(VIX_FUTURES, symbol.toUpperCase()) ? VIX_FUTURES[symbol.toUpperCase()] : undefined);

/** Calculated from what central banks and the OECD publish (server/world.ts), in billions of dollars */
export const WORLD: Record<string, string> = {
  'NETLIQ.WORLD': 'Global net liquidity: central banks of the US (less TGA and reverse repo), euro area, China and Japan (billions of USD)',
  'M2.WORLD': 'Global money supply: US and China M2, euro area, Japan and UK M3 (billions of USD)',
  'M2DXY.WORLD': 'Global money supply times the dollar index (M2.WORLD * DXY)',
};
const isWorld = (symbol: string) => Object.hasOwn(WORLD, symbol.toUpperCase());

export type Source = 'Central banks and OECD' | 'eToro and Cboe' | 'Yahoo Finance' | 'Gate.io' | 'Index Coop' | 'CNBC' | 'New York Fed' | 'FRED' | 'CoinMarketCap';
/** What the tooltip says about it */
const DETAILS: Partial<Record<Source, string>> = { 'Index Coop': ' (calculated from what the token holds, at Gate.io prices)', 'New York Fed': ' (daily rate, published on the next working day)', FRED: ' (economic data)', 'Central banks and OECD': ' (the newest published amounts, one to three months old, at the ECB\'s exchange rates of the day)' };
/** Their time is the day or period that the figure is for */
const DATED = new Set<Source | null>(['New York Fed', 'FRED', 'Central banks and OECD']);
const detail = (symbol: string) => (isBreadth(symbol) ? ' (calculated from the prices of all shares in the index)' : isEstimate(symbol) ? ' (estimated from the New York, Philadelphia and Texas Fed surveys)' : DETAILS[sourceOf(symbol)!] ?? '');
export const sourceOf = (symbol: string): Source | null => (TOKEN.test(symbol) ? 'Index Coop' : isWorld(symbol) ? 'Central banks and OECD' : vixFuture(symbol) ? 'eToro and Cboe' : symbol.toUpperCase() === FED_FUNDS ? 'New York Fed' : FRED.test(symbol) ? 'FRED' : CAP.test(symbol) ? 'CoinMarketCap' : yieldOf(symbol) ? 'CNBC' : WARSAW.test(symbol) || YAHOO.test(symbol) ? 'Yahoo Finance' : COIN.test(symbol) ? 'Gate.io' : null);

/**
 * Indices by their symbol here without .YF, each checked against TradingView's price (December 2026). tv = TradingView's names,
 * late = minutes, where measured. name = where Yahoo's is wrong or unclear. Not here because it differs: ^DVOL (bonds, not crypto).
 */
export const INDICES: Record<string, { yahoo: string; tv: string[]; late?: number; name?: string }> = {
  VIX: { yahoo: '^VIX', tv: ['TVC:VIX', 'CBOE:VIX'], late: 15 }, VIX9D: { yahoo: '^VIX9D', tv: ['CBOE:VIX9D'] }, VIX6M: { yahoo: '^VIX6M', tv: ['CBOE:VIX6M'] }, VIX1Y: { yahoo: '^VIX1Y', tv: ['CBOE:VIX1Y'] },
  VVIX: { yahoo: '^VVIX', tv: ['CBOE:VVIX'] }, SKEW: { yahoo: '^SKEW', tv: ['CBOE:SKEW'] }, GVZ: { yahoo: '^GVZ', tv: ['CBOE:GVZ'] }, COR1M: { yahoo: '^COR1M', tv: ['CBOE:COR1M'] },
  SIXRE: { yahoo: '^SIXRE', tv: ['CBOE:SIXRE'] }, VOLI: { yahoo: '^VOLI', tv: ['NASDAQ:VOLI'] }, MOVE: { yahoo: '^MOVE', tv: ['TVC:MOVE'], late: 15, name: 'ICE BofA MOVE Index (bond volatility)' },
  KOSPI: { yahoo: '^KS11', tv: ['KRX:KOSPI'] }, NYFANG: { yahoo: '^NYFANG', tv: ['ICEUS:NYFANG'] }, NYA: { yahoo: '^NYA', tv: ['TVC:NYA'] }, VALUG: { yahoo: '^VALUG', tv: ['NYSE:VALUG'] },
  DJT: { yahoo: '^DJT', tv: ['DJCFD:DJT'] }, BKX: { yahoo: '^BKX', tv: ['NASDAQ:BKX'] }, HGX: { yahoo: '^HGX', tv: ['NASDAQ:HGX'] }, NDXX: { yahoo: '^NDXX', tv: ['NASDAQ:NDXX'] }, SOX: { yahoo: '^SOX', tv: ['NASDAQ:SOX'] },
  // Beside eToro's NATGAS and OIL, which follow later futures. Without tv, so that imported lists still get those.
  NATGAS: { yahoo: 'NG=F', tv: [], late: 10, name: 'Natural gas spot (calculated from futures)' }, USOIL: { yahoo: 'CL=F', tv: [], late: 10, name: 'US crude oil WTI (front future)' },
  // The future of the current month (server/fedfunds.ts). TradingView's ZQ1! changes to the next one about the middle of the month.
  ZQ1: { yahoo: 'ZQ=F', tv: ['CBOT:ZQ1!'], late: 10, name: 'Fed funds future of this month (100 less the rate)' },
  // A fund, in francs
  HODLV: { yahoo: 'HODLV.SW', tv: ['SIX:HODLV'], name: '21Shares Crypto Basket Equal Weight' },
  // The cash indices, beside eToro's SPX, NDQ, DJI and RUT (the user's wish, 2026-12-19). Without tv, so that imported lists keep eToro's.
  SPX: { yahoo: '^GSPC', tv: [], name: 'S&P 500 (cash index)' }, NDX: { yahoo: '^NDX', tv: [], name: 'Nasdaq 100 (cash index)' },
  DJI: { yahoo: '^DJI', tv: [], name: 'Dow Jones Industrial Average (cash index)' }, RUT: { yahoo: '^RUT', tv: [], name: 'Russell 2000 (cash index)' },
  SPGSCI: { yahoo: '^SPGSCI', tv: ['SP:SPGSCI'] }, SPXTR: { yahoo: '^SP500TR', tv: ['SP:SPXTR'] }, EXY: { yahoo: '^XDE', tv: ['TVC:EXY'] },
};
/** Calculated from all shares of the index (server/breadth.ts), like TradingView's INDEX:S5TH */
export const BREADTH: Record<string, string> = {
  ...Object.fromEntries([['S5TH', 200], ['S5OH', 100], ['S5FI', 50], ['S5TW', 20]].map(([s, n]) => [`${s}.YF`, `S&P 500 stocks above their ${n}-day average (%)`])),
  'SPXUP.YF': 'S&P 500 stocks rising, of those rising or falling (0 to 1)',
};
export const isBreadth = (symbol: string) => Object.hasOwn(BREADTH, symbol.toUpperCase());
/** ISM's PMI can't be had: its terms forbid collecting the figures. The Fed's surveys ask factories the same questions (server/fred.ts). */
export const ESTIMATES: Record<string, string> = {
  'PMIEST.FRED': 'US manufacturing PMI, estimated from Fed surveys (not ISM)', 'NEWORDEST.FRED': 'US manufacturing new orders, estimated from Fed surveys (not ISM)',
};
/** Changes from month to month (server/fred.ts) */
export const CHANGES: Record<string, string> = { 'NFPCHG.FRED': 'US nonfarm payrolls, change from the month before (thousands)', 'DGXTCHG.FRED': 'US durable goods orders without transportation, change from the month before (%)' };
/** What stands here for a TradingView ticker without being quite the same: the watchlist has a link to the original */
export const ORIGINALS: Record<string, string> = {
  'PMIEST.FRED': 'ECONOMICS:USBCOI', 'NEWORDEST.FRED': 'ECONOMICS:USMNO',
  // The University of Michigan's survey instead of the Conference Board's; only the last year; monthly averages instead of days
  'UMCSENT.FRED': 'ECONOMICS:USCCI', 'EXHOSLUSM495S.FRED': 'ECONOMICS:USEHS', 'IRLTLT01PLM156N.FRED': 'TVC:PL10Y', '0-IRLTLT01PLM156N.FRED': '0-TVC:PL10Y',
  // Stocks of the S&P 500 counted instead of the volume of all on the NYSE
  'SPXUP.YF': 'USI:UVOL/(USI:DVOL+USI:UVOL)',
};
export const isEstimate = (symbol: string) => Object.hasOwn(ESTIMATES, symbol.toUpperCase());
/** Calculated (server/spotgas.ts) */
export const GAS = 'NATGAS.YF';
export const FUNDS_FUTURE = 'ZQ1.YF';
export const isCommodity = (symbol: string) => symbol.toUpperCase() === GAS || symbol.toUpperCase() === FUNDS_FUTURE || symbol.toUpperCase() === 'USOIL.YF';
const base = (symbol: string) => symbol.toUpperCase().replace(/\.YF$/, '');
const indexOf = (symbol: string) => (YAHOO.test(symbol) && Object.hasOwn(INDICES, base(symbol)) ? INDICES[base(symbol)] : undefined);
export const indexName = (symbol: string) => (symbol.toUpperCase() === FED_FUNDS ? 'US effective federal funds rate' : vixFuture(symbol) ?? WORLD[symbol.toUpperCase()] ?? BREADTH[symbol.toUpperCase()] ?? ESTIMATES[symbol.toUpperCase()] ?? CHANGES[symbol.toUpperCase()] ?? indexOf(symbol)?.name ?? yieldOf(symbol)?.name);
export const isIndex = (symbol: string) => symbol.toUpperCase() === FED_FUNDS || FRED.test(symbol) || CAP.test(symbol) || isBreadth(symbol) || isWorld(symbol) || (vixFuture(symbol) ?? indexOf(symbol) ?? yieldOf(symbol)) !== undefined;
/** What Yahoo calls it */
export const yahooSymbol = (symbol: string) => (WARSAW.test(symbol) ? symbol.toUpperCase() : indexOf(symbol)?.yahoo ?? yieldOf(symbol)?.yahoo ?? base(symbol));
/** Minutes that its prices are usually late; 0 = live or not known */
export const minutesLate = (symbol: string) => (WARSAW.test(symbol) ? 15 : indexOf(symbol)?.late ?? 0);

/** Those with a fixed name, for the search */
export const namedSymbols = (): string[] => [...Object.keys(INDICES).map((s) => `${s}.YF`), ...Object.keys(YIELDS).map((s) => `${s}.CNBC`), FED_FUNDS, ...Object.keys(BREADTH), ...Object.keys(ESTIMATES), ...Object.keys(CHANGES), ...Object.keys(WORLD), ...Object.keys(VIX_FUTURES), ...Object.keys(CAPS).map((s) => `${s}.CAP`)];

const allParts = (symbol: string, test: (source: Source | null, part: string) => boolean) => {
  const parts = sourceOf(symbol) ? [symbol] : parseFormula(symbol)?.symbols ?? [];
  return parts.length > 0 && parts.every((s) => test(sourceOf(s), s));
};
/** Economic data including US yields, also calculated with each other */
export const isEconomic = (symbol: string) => allParts(symbol, (s) => DATED.has(s) || s === 'CNBC');
/** On the chart a line with only the moving averages, on a linear scale at first: economic data and the breadth of the S&P 500 */
export const isLine = (symbol: string) => allParts(symbol, (s, part) => DATED.has(s) || s === 'CNBC' || isBreadth(part));
/** Only figures that are published from time to time: the line has a point for each of them. Yields have prices all day. */
export const isPublished = (symbol: string) => allParts(symbol, (s) => DATED.has(s));

const clock = (time: string) => {
  const t = new Date(time);
  return Number.isNaN(t.getTime()) ? '' : t.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};

/** Longer than any holiday of an exchange */
const STOPPED = 14 * 86_400_000;
/** eToro still lists what it no longer has prices for */
export const hasStopped = (time: string | undefined, now = Date.now()) => !!time && now - Date.parse(time) > STOPPED;

/** Why a watchlist entry isn't available on eToro, or null if it is. Sections, labels and empty rows have no ticker. */
export function notOnEtoro(item: ListItem, instrument: Instrument | undefined, quote: MarketQuote | undefined, now = Date.now()): string | null {
  if (!item.symbol) return item.tv?.includes(':') ? 'Not available on eToro' : null;
  const parts = instrument?.id === 0 ? parseFormula(item.symbol)?.symbols ?? [] : [item.symbol];
  // The VIX futures are eToro's own contracts
  const outside = parts.filter((s) => sourceOf(s) && !vixFuture(s));
  if (outside.length) {
    const sources = [...new Set(outside.map((s) => `${sourceOf(s)}${detail(s)}`))].join(' and ');
    const late = Math.max(...outside.map(minutesLate));
    const dated = quote && outside.some((s) => DATED.has(sourceOf(s))) && !Number.isNaN(Date.parse(quote.time));
    const when = `${late ? `, about ${bold(`${late} minutes`)} late` : ''}${dated ? `. Newest figure: ${bold(new Date(quote.time).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }))}` : quote && clock(quote.time) ? `. Last price: ${bold(clock(quote.time)!)}` : ''}`;
    return `${instrument?.id === 0 ? `${outside.join(', ')}: not available on eToro, price from` : 'Not available on eToro. Price from'} ${sources}${when}`;
  }
  const time = quote ? Date.parse(quote.time) : NaN;
  return now - time > STOPPED ? `No longer available on eToro: its last price is from ${bold(quote!.time.slice(0, 10))}` : null;
}
