import { describe, expect, it } from 'vitest';
import { fearGreed, fearGreedName, memberParts, overAverage, ranked, safeHaven, type Series } from '../shared/fearGreed';

const DAY = 86_400;
const days = (values: number[], from = 0): Series => values.map((v, i) => [(from + i) * DAY, v]);

describe('fear and greed', () => {
  it('names scores as CNN does', () => {
    expect(fearGreedName(10)).toBe('Extreme fear');
    expect(fearGreedName(30)).toBe('Fear');
    expect(fearGreedName(50)).toBe('Neutral');
    expect(fearGreedName(70)).toBe('Greed');
    expect(fearGreedName(90)).toBe('Extreme greed');
  });

  it('ranks each value among those before it', () => {
    const r = ranked(days([1, 2, 3, 4, 5]), 5);
    expect(r).toEqual([[4 * DAY, 100]]);
    expect(ranked(days([5, 4, 3, 2, 1]), 5)[0][1]).toBe(0);
    expect(ranked(days([1, 3, 3, 3, 2]), 5)[0][1]).toBe(25);
  });

  it('compares with the average and stocks with bonds', () => {
    expect(overAverage(days([1, 1, 4]), 3)).toEqual([[2 * DAY, 1]]);
    const s = safeHaven(days([100, 110, 121]), days([100, 100, 100]), 1);
    expect(s.map(([, v]) => +v.toFixed(3))).toEqual([0.1, 0.1]);
  });

  it('counts highs and lows and the breadth of the members', () => {
    const n = 300;
    const up = { days: Array.from({ length: n }, (_, i) => i * DAY), closes: Array.from({ length: n }, (_, i) => 10 + i), since: 0 };
    const down = { ...up, closes: up.closes.map((c) => 1000 - c) };
    const { strength, breadth } = memberParts([...Array(80).fill(up), ...Array(40).fill(down)]);
    expect(strength.length).toBe(n - 251);
    expect(strength[0][1]).toBeCloseTo(40 / 120);
    expect(breadth.length).toBe(n - 1);
    expect(breadth.at(-1)![1]).toBeCloseTo(0, 6); // the same each day: the averages agree
    expect(memberParts(Array(50).fill(up)).strength).toEqual([]); // too few members
  });

  it('scores the mean of the parts that are known', () => {
    const n = 600;
    const rising = days(Array.from({ length: n }, (_, i) => 100 + i + (i % 3)));
    const flat = days(Array.from({ length: n }, (_, i) => 20 + (i % 5)));
    const out = fearGreed({ spx: rising, vix: flat, stocks: rising, bonds: flat, junk: flat, strength: [], breadth: [] });
    expect(out.length).toBeGreaterThan(0);
    const last = out.at(-1)!;
    expect(Object.keys(last.parts).sort()).toEqual(['junk', 'momentum', 'safeHaven', 'volatility']);
    const parts = Object.values(last.parts);
    expect(last.score).toBeCloseTo(parts.reduce((a, b) => a + b, 0) / parts.length);
    // With only three parts there is no score
    expect(fearGreed({ spx: rising, vix: flat, stocks: rising, bonds: [], junk: flat, strength: [], breadth: [] })).toEqual([]);
  });
});
