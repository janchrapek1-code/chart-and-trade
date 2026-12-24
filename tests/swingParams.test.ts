import { afterEach, describe, expect, it } from 'vitest';
import { closeSwings, DEFAULT_SWINGS, maCross, setSwingParams, swingParams, validSwings, weeklyTrend, type ColumnBar } from '../shared/columns';
import { crossAhead } from '../shared/indicators';

const WEEK = 7 * 86_400;
const bars = (closes: number[]): ColumnBar[] => closes.map((c, i) => ({ time: 1_600_000_000 + i * WEEK, high: c, low: c, close: c }));

describe('swing settings (W column header)', () => {
  afterEach(() => setSwingParams(null));

  it('falls back to the defaults for missing or out-of-range values', () => {
    expect(validSwings(null)).toEqual(DEFAULT_SWINGS);
    expect(validSwings({ left: 0, right: 99, tentative: false })).toEqual({ left: DEFAULT_SWINGS.left, right: DEFAULT_SWINGS.right, tentative: false });
    expect(validSwings({ left: 3, right: 1.5 })).toEqual({ left: 3, right: DEFAULT_SWINGS.right, tentative: true });
  });

  it('changes which closes are swings', () => {
    // A high at index 3 with only 3 bars before it: no swing with 5 bars before, a swing with 3
    const closes = [10, 11, 12, 15, 13, 12, 11, 10, 9, 8, 7];
    expect(closeSwings(bars(closes)).some((s) => s.kind === 'high' && s.index === 3)).toBe(false);
    setSwingParams({ left: 3, right: 2, tentative: true });
    expect(swingParams().left).toBe(3);
    expect(closeSwings(bars(closes)).some((s) => s.kind === 'high' && s.index === 3)).toBe(true);
  });

  it('leaves out unconfirmed swings when asked', () => {
    // Lower highs and lows, then one close below the last low
    const points = [40, 30, 36, 26, 32, 22, 28];
    const closes: number[] = [points[0]];
    for (let i = 1; i < points.length; i++) for (let s = 1; s <= 6; s++) closes.push(points[i - 1] + ((points[i] - points[i - 1]) * s) / 6);
    closes.push(21);
    setSwingParams({ ...DEFAULT_SWINGS, tentative: true });
    expect(closeSwings(bars(closes)).some((s) => s.tentative)).toBe(true);
    setSwingParams({ ...DEFAULT_SWINGS, tentative: false });
    expect(closeSwings(bars(closes)).some((s) => s.tentative)).toBe(false);
  });

  it('weeklyTrend needs enough bars for the settings', () => {
    setSwingParams({ left: 20, right: 10, tentative: true });
    expect(weeklyTrend(bars(Array.from({ length: 30 }, (_, i) => 10 + i)))).toBeNull();
  });
});

describe('projected 20/50 cross (MA column)', () => {
  it('finds the cross that the projection expects', () => {
    // A long fall, then a jump above both averages: the 20-week catches up with the price sooner and crosses above the 50-week
    const closes = [...Array.from({ length: 60 }, (_, i) => 100 - i), 70];
    const c = crossAhead(closes, 20, 50);
    expect(c?.up).toBe(true);
    expect(c!.bars).toBeGreaterThan(0);
    expect(c!.bars).toBeLessThanOrEqual(20);
  });

  it('has none while the averages move apart', () => {
    expect(crossAhead(Array.from({ length: 60 }, (_, i) => 100 + i), 20, 50)).toBeNull();
  });

  it('counts the running week at the price now', () => {
    const recent = Array.from({ length: 50 }, (_, i) => 100 - i);
    expect(maCross({ recent, prior: null }, 200)).toBeNull();
    expect(maCross({ recent, prior: { 20: 0, 50: 0, 200: null } }, 200)?.up).toBe(true);
  });
});
