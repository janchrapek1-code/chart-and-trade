import { describe, expect, it } from 'vitest';
import { spxAligned, spxDivergences } from '../shared/spxDivergence';

const day = 86_400;
const bars = (closes: number[]) => closes.map((close, i) => ({ time: i * day, close }));
// Two swing highs (bars 6 and 14) and two swing lows (bars 10 and 18) after rising first bars
const ticker = [10, 11, 12, 13, 14, 15, 20, 15, 14, 13, 8, 13, 14, 15, 18, 15, 14, 13, 9, 13, 14, 15, 16];

describe('divergences from SPX', () => {
  it('finds a lower high against SPX\'s higher high, and a higher low against its lower low', () => {
    const spx = [10, 11, 12, 13, 14, 15, 20, 15, 14, 13, 8, 13, 14, 15, 21, 15, 14, 13, 7, 13, 14, 15, 16];
    const found = spxDivergences(bars(ticker), spx);
    expect(found.map((d) => [d.kind, d.from, d.to])).toEqual([['bearish', 6, 14], ['bullish', 10, 18]]);
    expect(found[0].spx).toEqual([20, 21]);
  });

  it('finds none where SPX goes the same way', () => {
    expect(spxDivergences(bars(ticker), [...ticker])).toEqual([]);
  });

  it('takes SPX\'s highest close near the swing, not only on its bar', () => {
    const spx = [10, 11, 12, 13, 14, 15, 20, 15, 14, 13, 12, 13, 14, 15, 18, 19.5, 21, 13, 12, 13, 14, 15, 16];
    expect(spxDivergences(bars(ticker), spx).map((d) => d.kind)).toEqual(['bearish']);
  });

  it('gives each bar the SPX bar that began before it ended, also over weekends', () => {
    const spx = [{ time: 0, close: 1 }, { time: day, close: 2 }, { time: 4 * day, close: 5 }];
    expect(spxAligned(bars([0, 0, 0, 0, 0]).map((b) => ({ time: b.time - day / 2 })), spx, day)).toEqual([1, 2, 2, 2, 5]);
  });
});
