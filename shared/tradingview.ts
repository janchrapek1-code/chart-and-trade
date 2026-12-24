import { parseFormula, replaceTickers } from './formula';

const MONEY = 'FRED:WM2NS+ECONOMICS:CNM2/FX:USDCNH+ECONOMICS:JPM3/FX:USDJPY+ECONOMICS:EUM3*FX:EURUSD+ECONOMICS:GBM3*FX:GBPUSD';
/** TradingView's calculations that are a single ticker here */
export const CALCULATIONS: Record<string, string> = {
  'NETLIQ.WORLD': 'ECONOMICS:USCBBS-FRED:WDTGAL-FRED:RRPONTSYD+ECONOMICS:EUCBBS*FX_IDC:EURUSD+ECONOMICS:CNCBBS/FX_IDC:USDCNY+FRED:JPNASSETS/FX_IDC:USDJPY',
  'SPXUP.YF': 'USI:UVOL/(USI:DVOL+USI:UVOL)',
  'M2.WORLD': MONEY, 'M2DXY.WORLD': `TVC:DXY*(${MONEY})`,
};

const KNOWN: Record<string, string> = {
  AAPL: 'NASDAQ:AAPL', MSFT: 'NASDAQ:MSFT', NVDA: 'NASDAQ:NVDA', TSLA: 'NASDAQ:TSLA', AMZN: 'NASDAQ:AMZN', GOOGL: 'NASDAQ:GOOGL', META: 'NASDAQ:META',
  JPM: 'NYSE:JPM', KO: 'NYSE:KO', DIS: 'NYSE:DIS', SPY: 'AMEX:SPY', QQQ: 'NASDAQ:QQQ',
  BTC: 'BITSTAMP:BTCUSD', ETH: 'BITSTAMP:ETHUSD', SOL: 'COINBASE:SOLUSD',
  EURUSD: 'FX:EURUSD', GBPUSD: 'FX:GBPUSD', USDJPY: 'FX:USDJPY',
  BTC3X: 'GATE:BTCUSDT.3L', ETH3X: 'GATE:ETHUSDT.3L',
  'FEDFUNDS.FED': 'FRED:FEDFUNDS', 'NATGAS.YF': 'PEPPERSTONE:NATGAS', 'USOIL.YF': 'TVC:USOIL', 'VX1.CBOE': 'CBOE:VX1!', 'VX2.CBOE': 'CBOE:VX2!',
  'S5TH.YF': 'INDEX:S5TH', 'S5OH.YF': 'INDEX:S5OH', 'S5FI.YF': 'INDEX:S5FI', 'S5TW.YF': 'INDEX:S5TW', 'PMIEST.FRED': 'ECONOMICS:USBCOI', 'NEWORDEST.FRED': 'ECONOMICS:USMNO', 'NFPCHG.FRED': 'ECONOMICS:USNFP', 'DGXTCHG.FRED': 'ECONOMICS:USDGOET', 'ZQ1.YF': 'CBOT:ZQ1!',
  GOLD: 'TVC:GOLD', SILVER: 'TVC:SILVER',
};
const SUFFIXES: Record<string, string> = { L: 'LSE', DE: 'XETR', PA: 'EURONEXT', AS: 'EURONEXT', MI: 'MIL', MC: 'BME', WA: 'GPW', NV: 'EURONEXT', CO: 'OMXCOP', ST: 'OMXSTO', HE: 'OMXHEX', SW: 'SIX', HK: 'HKEX', T: 'TSE', ASX: 'ASX' };

/** Whether the TradingView symbol is certain, so that nothing else may be put in its place when lists are imported */
export const hasTvSymbol = (symbol: string) => Object.hasOwn(KNOWN, symbol) || Object.hasOwn(CALCULATIONS, symbol) || /^[A-Z0-9]+\.FRED$/.test(symbol);

/** Best guess for the TradingView symbol. Without an exchange, TradingView picks one itself, so the user can override this. */
export function guessTvSymbol(symbol: string): string {
  if (Object.hasOwn(CALCULATIONS, symbol)) return CALCULATIONS[symbol];
  if (Object.hasOwn(KNOWN, symbol)) return KNOWN[symbol];
  if (/^[A-Z0-9]+\.GATE$/.test(symbol)) return `GATE:${symbol.slice(0, -5)}USDT`;
  if (/^[A-Z0-9]+(\.D)?\.CAP$/.test(symbol)) return `CRYPTOCAP:${symbol.slice(0, -4)}`;
  if (/^[A-Z0-9]+\.FRED$/.test(symbol)) return `FRED:${symbol.slice(0, -5)}`;
  if (/^[A-Z0-9]+\.CNBC$/.test(symbol)) return `TVC:${symbol.slice(0, -5)}`;
  if (/^[A-Z0-9-]+\.YF$/.test(symbol)) return symbol.slice(0, -3).replace('-', '.');
  const formula = /[+*/()]/.test(symbol) && parseFormula(symbol);
  if (formula) return replaceTickers(formula, (s) => (Object.hasOwn(CALCULATIONS, s) ? `(${CALCULATIONS[s]})` : guessTvSymbol(s)));
  const [, base, suffix] = /^(.+)\.([A-Z]+)$/.exec(symbol) ?? [];
  return suffix && Object.hasOwn(SUFFIXES, suffix) ? `${SUFFIXES[suffix]}:${base}` : symbol;
}

export const US = new Set(['NASDAQ', 'NYSE', 'AMEX', 'BATS', 'CBOE', 'ARCA', 'NYSEARCA', 'OTC']);
export const CURRENCIES = new Set([
  'BINANCE', 'GATE', 'BITSTAMP', 'COINBASE', 'KRAKEN', 'CRYPTO', 'BYBIT', 'BITFINEX', 'FX', 'FX_IDC', 'OANDA', 'FOREXCOM', 'PEPPERSTONE', 'CAPITALCOM', 'TVC',
]);

/** Whether a TradingView symbol means the same instrument, such as NASDAQ:AAPL and BATS:AAPL, or BITSTAMP:BTCUSD and BINANCE:BTCUSDT. */
export function sameTicker(own: string, other: string): boolean {
  // Formulas: the same calculation with the same tickers
  const formulas = [own, other].map((s) => (/[+*/()]/.test(s) ? s.toUpperCase().match(/[-+*/()]|[^-+*/()\s]+/g) ?? [] : null));
  if (formulas[0] || formulas[1]) {
    const [a, b] = formulas;
    return !!a && !!b && a.length === b.length && a.every((t, i) => t === b[i] || (!/[-+*/()]/.test(t + b[i]) && sameTicker(t, b[i])));
  }
  const split = (s: string): [string | null, string] => {
    const [, exchange, ticker] = /^(?:([^:]+):)?([^:]+)$/.exec(s.trim().toUpperCase()) ?? [null, null, ''];
    return [exchange ?? null, ticker];
  };
  const [[a, x], [b, y]] = [split(own), split(other)];
  if (!x || !y) return false;
  if (x === y && a === b) return true;
  if (a && b && CURRENCIES.has(a) && CURRENCIES.has(b)) return x.replace(/USD[TC]$/, 'USD') === y.replace(/USD[TC]$/, 'USD');
  if (x !== y) return false;
  // Without an exchange, this app's symbol is a US share, a currency pair or a coin
  if (!a || !b) return US.has(a ?? b!) || CURRENCIES.has(a ?? b!);
  return US.has(a) && US.has(b);
}

/** Without the exchanges: NASDAQ:AAPL/AMEX:SPY becomes AAPL/SPY */
export const withoutExchange = (tvSymbol: string) => tvSymbol.replace(/[^-+*/():\s]+:/g, '');

export const tvUrl = (tvSymbol: string) =>
  `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(tvSymbol).replaceAll('%3A', ':')}`;
