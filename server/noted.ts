import { guessTvSymbol, sameTicker } from '../shared/tradingview';
import { flagKey } from '../shared/tvWatchlist';
import type { ListItem, Note } from '../shared/types';

/** The same for all that sameTicker() could call one ticker: a long list times thousands of notes is too much to compare each */
function rough(tv: string) {
  const text = tv.trim().toUpperCase();
  const tokens = /[+*/()]/.test(text) ? text.match(/[-+*/()]|[^-+*/()\s]+/g) ?? [] : [text];
  return tokens.map((t) => t.split(':').at(-1)!.replace(/USD[TC]$/, 'USD')).join('');
}

/** The entries of a list that have notes, by flagKey, found as GET /api/notes finds them */
export function notedEntries(items: ListItem[], notes: Note[], tvSymbols: Record<string, string>, aliases: Map<string, string>): string[] {
  const own = new Set<string>();
  const imported = new Map<string, Set<string>>();
  for (const n of notes) {
    if (!n.text.trim() && !n.title.trim()) continue;
    if (n.symbol) { own.add(n.symbol); continue; }
    if (!n.tvSymbol) continue;
    const alias = aliases.get(n.tvSymbol.toUpperCase());
    if (alias) own.add(alias);
    const key = rough(n.tvSymbol);
    if (!imported.has(key)) imported.set(key, new Set());
    imported.get(key)!.add(n.tvSymbol);
  }
  const keys = new Set<string>();
  for (const item of items) {
    if (item.section !== undefined || (!item.symbol && !item.tv?.includes(':'))) continue;
    const tv = item.symbol ? tvSymbols[item.symbol] ?? guessTvSymbol(item.symbol) : item.tv!;
    if ((item.symbol && own.has(item.symbol)) || [...(imported.get(rough(tv)) ?? [])].some((n) => sameTicker(tv, n))) keys.add(flagKey(item));
  }
  return [...keys];
}
