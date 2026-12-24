import { describe, expect, it } from 'vitest';
import { dailyAt, epsAt, onChain, priceEarnings, readBelow, seasonality, trailingEps, weekEnds, yearOverYear } from '../shared/belowCharts';
import type { Fact } from '../shared/columns';
import type { Candle } from '../shared/types';

const DAY = 86_400;
const at = (date: string) => Date.parse(`${date}T00:00:00Z`) / 1000;
const bar = (date: string, close: number): Candle => ({ time: at(date), open: close, high: close, low: close, close });
/** One bar a day from a date, closes from a function of the day's number */
const daily = (from: string, count: number, close: (i: number) => number) => Array.from({ length: count }, (_, i) => ({ ...bar(from, close(i)), time: at(from) + i * DAY }));

describe('charts below the prices', () => {
  it('year over year: against the close of the same day a year before, from the longer history', () => {
    const history = daily('2024-01-01', 800, (i) => 100 + i);
    const shown = [bar('2025-06-15', 300), bar('2025-06-16', 330)];
    const [a, b] = yearOverYear(shown, history);
    // 15 June 2024 is day 166 of the history: 266
    expect(a).toBeCloseTo((300 / 266 - 1) * 100, 6);
    expect(b).toBeCloseTo((330 / 267 - 1) * 100, 6);
    // Nothing a year before: none
    expect(yearOverYear([bar('2024-03-01', 5)], history)).toEqual([null]);
    // Monthly figures: the month a year before
    const months = Array.from({ length: 24 }, (_, i) => bar(`${2023 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-01`, 100 + i));
    expect(yearOverYear(months, [])[12]).toBeCloseTo(12, 6);
  });

  it('weeks count at their last day, so a week does not give a close from after the day asked', () => {
    expect(weekEnds([bar('2025-01-06', 1)])[0].time).toBe(at('2025-01-12'));
  });

  it('seasonality: each year from the last close of the year before, the average of the full years', () => {
    const days = daily('2023-12-25', 800, (i) => 100 + i);
    const { years, average } = seasonality(days, [], at('2025-06-01'));
    // Up to the year of now
    expect(years.map((y) => y.year)).toEqual([2024, 2025]);
    const y2024 = years[0];
    // 31 Dec 2023 is the 7th day: 106, 1 Jan 2024 107
    expect(y2024.points[0]).toEqual({ day: 0, value: (107 / 106 - 1) * 100 });
    // 1 March is day 60 in every year
    expect(years[1].points.find((p) => p.day === 60)).toBeTruthy();
    // Now is in 2025: only 2024 is a full year
    expect(average[0].value).toBeCloseTo(y2024.points[0].value, 6);
  });

  it('seasonality from weeks where days do not reach back', () => {
    const weeks = Array.from({ length: 120 }, (_, i) => ({ ...bar('2020-12-21', 50 + i), time: at('2020-12-21') + i * 7 * DAY }));
    const { years } = seasonality([], weeks, at('2022-06-01'));
    expect(years[0].year).toBe(2021);
    expect(years[0].points[0].value).toBeCloseTo((51 / 50 - 1) * 100, 6);
  });

  const fact = (start: string, end: string, val: number, filed: string, form = '10-Q'): Fact => ({ start, end, val, filed, form });
  it('seasonality leaves out years with a hole of over 5 weeks', () => {
    const weeks = Array.from({ length: 120 }, (_, i) => ({ ...bar('2020-12-21', 50 + i), time: at('2020-12-21') + i * 7 * DAY })).filter((_, i) => i < 10 || i > 18);
    expect(seasonality([], weeks, at('2022-06-01')).years.map((y) => y.year)).toEqual([2022]);
  });

  it('earnings per share of 12 months: fiscal years, and year to date plus the year before minus the same part', () => {
    const facts = [
      fact('2023-01-01', '2023-12-31', 4, '2024-02-01', '10-K'),
      fact('2023-01-01', '2023-03-31', 1, '2023-05-01'),
      fact('2024-01-01', '2024-03-31', 1.5, '2024-05-01'),
      // Restated in a later filing: that one counts, known from the first
      fact('2024-01-01', '2024-03-31', 1.6, '2025-05-01'),
    ];
    const eps = trailingEps(facts, []);
    expect(eps.map((e) => [e.end, e.eps])).toEqual([['2023-12-31', 4], ['2024-03-31', 4.6]]);
    expect(eps[1].known).toBe(Date.parse('2024-05-01T00:00:00Z'));
  });

  it('earnings per share filed before a split are divided by it, later ones not', () => {
    const splits = [{ time: at('2024-06-10'), ratio: 10, adjusted: true }];
    const eps = trailingEps([fact('2023-01-01', '2023-12-31', 20, '2024-02-01', '10-K'), fact('2024-01-01', '2024-12-31', 3, '2025-02-01', '10-K')], splits);
    expect(eps.map((e) => e.eps)).toEqual([2, 3]);
  });

  it('P/E from the EPS known at each bar, none while it is a loss', () => {
    const eps = [{ known: at('2024-02-01') * 1000, end: '2023-12-31', eps: 4 }, { known: at('2024-05-01') * 1000, end: '2024-03-31', eps: -1 }];
    expect(priceEarnings([bar('2024-01-15', 100), bar('2024-03-01', 100), bar('2024-06-01', 100)], eps)).toEqual([null, 25, null]);
    expect(epsAt(at('2024-06-01'), eps)?.eps).toBe(-1);
  });

  it('daily figures at each bar: the newest up to the bar\'s end', () => {
    const points: [number, number][] = [[at('2024-01-01'), 10], [at('2024-01-05'), 20]];
    expect(dailyAt([bar('2024-01-01', 1), bar('2024-01-08', 1)], points, 7 * DAY)).toEqual([20, 20]);
    expect(dailyAt([bar('2023-01-01', 1)], points, DAY)).toEqual([null]);
  });

  it('reads only known charts from saved settings', () => {
    expect(readBelow('seasonality')).toBe('seasonality');
    expect(readBelow('pie')).toBeNull();
  });
  it('scores the on-chain composite from 0 (bottom) to 100 (overheated), with nothing from later days', () => {
    const day = 86_400;
    const days = Array.from({ length: 800 }, (_, i) => ({
      time: i * day, mvrv: i < 700 ? 1 : 4, hash: 100 + (i >= 740 ? (i - 740) * 5 : 0), issuance: i < 700 ? 1 : 8,
      price: (100 + (i % 2)) * (i < 700 ? 1 : 4), supply: 1,
    }));
    const points = onChain(days);
    // A year of history first
    expect(points[0].time).toBe(364 * day);
    const calm = points.find((p) => p.time === 600 * day)!;
    expect(calm.nupl).toBe(0);
    expect(calm.realized).toBe(100);
    expect(calm.score).toBeCloseTo((0 + 0 + 0 + 50 * Math.log(2) / Math.log(8) * 2 + 100 / 3) / 5, 1);
    const hot = points[points.length - 1];
    expect(hot.nupl).toBe(0.75);
    expect(hot.score).toBeGreaterThan(80);
    // The same day's figures without the later ones
    expect(onChain(days.slice(0, 601)).at(-1)).toEqual(calm);
  });
});
