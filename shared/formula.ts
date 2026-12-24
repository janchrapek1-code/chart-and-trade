/** Room for the value of a whole DEGIRO risk category (2026-12-21) */
export const MAX_TICKERS = 60;
// The hyphen of TSLA.24-7 is part of the name
const TOKEN = /[A-Z0-9._:!&]*\.24-7(?![A-Z0-9._:!&])|[A-Z0-9._:!&]+|[-+*/()]/g;

export interface Formula {
  /** Capital letters, no spaces */
  text: string;
  /** Each ticker once */
  symbols: string[];
  /** The result for one value per ticker, in the same order */
  run: (values: number[]) => number;
}

/** Reads a calculation with tickers, such as AAPL/SPY or (AAPL+MSFT)/2. null = it isn't one; a single ticker isn't either. */
export function parseFormula(input: string): Formula | null {
  const text = input.toUpperCase().replace(/\s+/g, '');
  const tokens = text.match(TOKEN) ?? [];
  if (tokens.length < 3 || tokens.join('') !== text) return null;
  const symbols: string[] = [];
  let at = 0;
  type Run = Formula['run'];

  const factor = (): Run => {
    const t = tokens[at++];
    if (t === '-') { const a = factor(); return (v) => -a(v); }
    if (t === '(') {
      const inner = sum();
      if (tokens[at++] !== ')') throw new Error();
      return inner;
    }
    if (!t || '+*/)'.includes(t)) throw new Error();
    if (/^(\d+\.?\d*|\.\d+)$/.test(t)) { const n = Number(t); return () => n; }
    if (!symbols.includes(t)) symbols.push(t);
    const i = symbols.indexOf(t);
    return (v) => v[i];
  };
  const product = (): Run => {
    let left = factor();
    while (tokens[at] === '*' || tokens[at] === '/') {
      const [a, times] = [left, tokens[at++] === '*'];
      const b = factor();
      left = times ? (v) => a(v) * b(v) : (v) => a(v) / b(v);
    }
    return left;
  };
  const sum = (): Run => {
    let left = product();
    while (tokens[at] === '+' || tokens[at] === '-') {
      const [a, plus] = [left, tokens[at++] === '+'];
      const b = product();
      left = plus ? (v) => a(v) + b(v) : (v) => a(v) - b(v);
    }
    return left;
  };

  try {
    const run = sum();
    const operators = tokens.some((t) => '-+*/'.includes(t));
    return at === tokens.length && symbols.length && operators ? { text, symbols, run } : null;
  } catch { return null; }
}

/** Puts something else in place of each ticker */
export const replaceTickers = (formula: Formula, replace: (symbol: string) => string, gap = '') =>
  formula.text.replace(TOKEN, (t) => (formula.symbols.includes(t) ? replace(t) : /^[-+*/]$/.test(t) ? `${gap}${t}${gap}` : t));
