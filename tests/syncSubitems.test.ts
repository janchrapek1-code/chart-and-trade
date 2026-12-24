import { describe, expect, it } from 'vitest';
import { syncSubitems, type Known } from '../shared/watchlist';
import type { ListItem } from '../shared/types';

const s = (...names: string[]): ListItem[] => names.map((n) => (n.startsWith('#') ? { section: n.slice(1) } : { symbol: n }));
const names = (items: ListItem[]) => items.map((i) => i.symbol ?? `#${i.section}`).join(' ');
const known: Known = { isFormula: (n) => /[/+*]/.test(n), tvSymbols: {} };
const sync = (before: ListItem[], after: ListItem[], others: Record<string, ListItem[]> = {}) => {
  const r = syncSubitems(before, after, () => new Map(Object.entries(others)), known);
  return { items: names(r.items), others: Object.fromEntries([...r.others].map(([k, v]) => [k, names(v)])) };
};

describe('subitems kept the same at every place of their ticker', () => {
  it('adds a new subitem under the ticker in the other sections and lists', () => {
    const before = s('#A', 'TSLA', 'NVDA', '#B', 'AMD', 'TSLA');
    const after = s('#A', 'TSLA', 'TSLA/SPY', 'NVDA', '#B', 'AMD', 'TSLA');
    expect(sync(before, after, { x: s('TSLA', 'TSLA/QQQ', 'AAPL'), y: s('AAPL') })).toEqual({
      items: '#A TSLA TSLA/SPY NVDA #B AMD TSLA TSLA/SPY',
      others: { x: 'TSLA TSLA/SPY AAPL' },
    });
  });
  it('removes and reorders them everywhere, keeping each place\'s folds', () => {
    const before = s('#A', 'TSLA', 'TSLA/SPY', 'TSLA/QQQ', '#B', 'TSLA', 'TSLA/SPY', 'TSLA/QQQ');
    before[6].folded = true; before[7].folded = true;
    const after = s('#A', 'TSLA', 'TSLA/QQQ', '#B', 'TSLA', 'TSLA/SPY', 'TSLA/QQQ');
    after[5].folded = true; after[6].folded = true;
    const r = syncSubitems(before, after, () => new Map(), known);
    expect(names(r.items)).toBe('#A TSLA TSLA/QQQ #B TSLA TSLA/QQQ');
    expect(r.items[5].folded).toBe(true);
  });
  it('gives a ticker newly put somewhere the subitems it has elsewhere', () => {
    expect(sync(s('#A', 'NVDA'), s('#A', 'NVDA', 'TSLA'), { x: s('TSLA', 'TSLA/SPY') })).toEqual({ items: '#A NVDA TSLA TSLA/SPY', others: {} });
  });
  it('changes nothing for moves, folds and other entries, and reads no other lists then', () => {
    const before = s('#A', 'TSLA', 'TSLA/SPY', '#B', 'NVDA');
    const after = s('#A', '#B', 'NVDA', 'TSLA', 'TSLA/SPY');
    let read = false;
    const r = syncSubitems(before, after, () => { read = true; return new Map(); }, known);
    expect(r.items).toBe(after);
    expect(read).toBe(false);
  });
  it('doesn\'t add a subitem that the section has elsewhere', () => {
    const before = s('#A', 'TSLA', '#B', 'TSLA/SPY', 'TSLA');
    const after = s('#A', 'TSLA', 'TSLA/SPY', '#B', 'TSLA/SPY', 'TSLA');
    expect(sync(before, after).items).toBe('#A TSLA TSLA/SPY #B TSLA/SPY TSLA');
  });
});
