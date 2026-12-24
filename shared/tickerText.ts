import type { SearchResult } from './types';

/** The ticker at the cursor, such as S in AAPL/S, and what is around it */
export interface Typed { before: string; word: string; after: string }

export function typedAt(text: string, cursor: number): Typed {
  const from = text.slice(0, cursor).search(/[^-+*/()]*$/);
  const rest = text.slice(from).search(/[-+*/()]/);
  const to = rest < 0 ? text.length : from + rest;
  const word = text.slice(from, to);
  const [lead, trail] = [word.length - word.trimStart().length, word.length - word.trimEnd().length];
  return word.trim() ? { before: text.slice(0, from + lead), word: word.trim(), after: text.slice(to - trail) } : { before: text.slice(0, from), word: '', after: text.slice(to) };
}

const plain = (s: string) => s.toUpperCase().replace(/\s+/g, '');
/** Found with the whole text instead of one ticker of it: EUR/USD or Coca-Cola is a name, not a calculation */
export const named = (results: SearchResult[], text: string) => results.filter((r) => [r.symbol, r.name].some((s) => plain(s).startsWith(plain(text))));
