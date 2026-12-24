import { useState } from 'react';
import { sourceOf, type Source } from '@/shared/external';
import { parseFormula } from '@/shared/formula';
import { BASE } from './api';

/** Behind the letter, by where the prices are from. The user chose those of Yahoo, FRED, Cboe and crypto. Grey is only for tickers without any. */
const COLORS: Record<Source, string> = {
  'Yahoo Finance': '#7a3fc4', FRED: '#14602f', 'eToro and Cboe': '#1d3a94', CNBC: '#93302c', 'Central banks and OECD': '#a3305f', 'New York Fed': '#0d6c75',
  CoinMarketCap: '#8f6b00', 'Gate.io': '#8f6b00', 'Index Coop': '#8f6b00',
};
/** eToro's tickers without a logo */
const ETORO = '#2479b5';

interface Props {
  symbol: string;
  size?: number;
  /** Without prices, so there is only the letter, in grey */
  unknown?: boolean;
}

function One({ symbol, size = 16, unknown }: Props) {
  const [failed, setFailed] = useState(unknown || sourceOf(symbol) !== null || /[+*/()\s]/.test(symbol));
  // crossOrigin: the service only answers pages of this app, so it must see where the request comes from
  if (!failed) {
    return <img className="logo" crossOrigin="anonymous" src={`${BASE}/logo?symbol=${encodeURIComponent(symbol)}`} width={size} height={size} alt="" loading="lazy" draggable={false} onError={() => setFailed(true)} />;
  }
  const source = unknown ? null : sourceOf(symbol);
  // WIG-BANKI.WA is a single ticker, 0-VIX.YF is a formula
  const parts = unknown || (source && !/^[\d.]+-/.test(symbol)) ? [] : parseFormula(symbol)?.symbols ?? [];
  const [first, second] = parts.filter((p) => p !== symbol);
  if (first && !second) return <One symbol={first} size={size} />;
  // Two overlapping ones are as wide as a single one, so that the names stay in line
  if (first) return <span className="logo-pair" style={{ width: size, height: size }}>{[first, second].map((p) => <One key={p} symbol={p} size={Math.round(size * 0.68)} />)}</span>;
  return <span className="logo letter" aria-hidden="true" style={{ width: size, height: size, fontSize: size * 0.6, ...(unknown ? {} : { background: source ? COLORS[source] : ETORO, color: '#fff' }) }}>{symbol[0]?.toUpperCase()}</span>;
}

/** eToro's logo of a ticker, those of a formula's first two tickers, or the first letter */
export default function Logo(props: Props) {
  return <One key={props.symbol} {...props} />;
}
