import { describe, expect, it } from 'vitest';
import {
  addedKeys, capSize, categoryLevel, closeSwings, closesOf, gannSwings, gannTrend, riskEstimate, RISK_CATEGORIES, withCategory, yearVolatility, splitAdjusted, adjustedToDays, repairedSlips, trailingProfit, operatingCompany, divergences, drawdownAllowed, swingsOf, firstCloseAfter, lastClosed, lastSma, maAverages, maPhase, priorSums, touches200, nearestTarget, pivots, sessionPart,
  recency, sortStreaks, streakOf, streakText, unseenEarnings, weeklyTrend, withoutSpikes, type ColumnBar,
} from '../shared/columns';
import { rsi } from '../shared/indicators';

const WEEK = 7 * 86_400;
/** Weekly bars from closes, highs and lows a little around them */
const bars = (closes: number[], start = Date.UTC(2020, 0, 6) / 1000): ColumnBar[] => closes.map((c, i) => ({ time: start + i * WEEK, high: c * 1.01, low: c * 0.99, close: c }));
/** A zigzag between the given turning points, `steps` bars per leg */
function zigzag(points: number[], steps = 4): number[] {
  const out: number[] = [points[0]];
  for (let i = 1; i < points.length; i++) for (let s = 1; s <= steps; s++) out.push(points[i - 1] + ((points[i] - points[i - 1]) * s) / steps);
  return out;
}

describe('streaks', () => {
  it('finds 3+ in a row and 1–2 the other way after them', () => {
    expect(streakOf([1, 2, 1, 0.9, 0.8], 'D')).toEqual({ unit: 'D', dir: -1, length: 3 });
    expect(streakOf([5, 4, 3, 2, 2.5, 2.6], 'D')).toEqual({ unit: 'D', dir: -1, length: 3, after: 2 });
    expect(streakOf([5, 4, 3, 2, 2.5, 2.6, 2.7], 'D')).toEqual({ unit: 'D', dir: 1, length: 3 });
    // Two down is nothing, nor 3 the other way after a row of 2
    expect(streakOf([1, 2, 1.5, 1.2], 'W')).toBeNull();
    // An unchanged close ends the row
    expect(streakOf([1, 2, 3, 3, 2], 'D')).toBeNull();
  });
  it('sorts the longest first, the higher timeframe if as long, and writes 3/2D', () => {
    const list = sortStreaks([{ unit: 'D', dir: 1, length: 3, after: 2 }, { unit: 'W', dir: -1, length: 3 }, { unit: 'M', dir: 1, length: 5 }]);
    expect(list.map(streakText)).toEqual(['5M', '3W', '3/2D']);
  });
  it('counts only closed periods', () => {
    // Monday 2026-12-14 16:00 in New York: the day isn't closed yet, the week before is
    const c = lastClosed(0, false, { day: '2026-12-14', minutes: 16 * 60 });
    const day = Date.UTC(2026, 11, 14) / 86_400_000;
    expect(c.D).toBe(day - 1);
    const after = lastClosed(0, false, { day: '2026-12-18', minutes: 17 * 60 + 5 });
    // Friday after 17:00: the week is closed for shares, not for coins
    expect(after.W).toBe(c.W + 1);
    expect(lastClosed(0, true, { day: '2026-12-18', minutes: 17 * 60 + 5 }).W).toBe(c.W);
    const days = [10, 11, 12, 13, 14].map((d, i) => ({ time: Date.UTC(2026, 11, d) / 1000, close: i }));
    expect(closesOf(days, 'D', c.D)).toEqual([0, 1, 2, 3]);
  });
});

describe('market cycle', () => {
  it('is yellow under the 200-week average, else by the 20 and 50 weeks', () => {
    expect(maPhase({ sma20: 10, sma50: 9, sma200: 12 }, 11)).toBe('below200');
    expect(maPhase({ sma20: 10, sma50: 11, sma200: 8 }, 9)).toBe('bear');
    expect(maPhase({ sma20: 10, sma50: 9, sma200: null }, 9)).toBe('bull');
    expect(maPhase({ sma20: null, sma50: null, sma200: null }, 9)).toBeNull();
  });
  it('is yellow after the price reached the 200-week average while the 20-week is under the 50-week', () => {
    // 200 weeks at 100, 60 at 300, then a fall until a week's low reaches the 200-week average, and two weeks up
    const c: number[] = [...Array(200).fill(100), ...Array(60).fill(300)];
    while (c.at(-1)! - 20 > lastSma(c, 200)! * 1.1) c.push(c.at(-1)! - 20);
    const touch = lastSma([...c, c.at(-1)!], 200)!;
    c.push(touch * 1.05, touch * 1.08, touch * 1.1);
    const b = bars(c).map((x, i) => (i === c.length - 3 ? { ...x, low: touch } : x));
    const found = touches200(b, null, false);
    expect(found.touch200?.ago).toBe(2);
    expect(found.bearWeeks).toBeGreaterThan(2);
    const a = { sma20: lastSma(c, 20), sma50: lastSma(c, 50), sma200: lastSma(c, 200) };
    expect(a.sma20! < a.sma50!).toBe(true);
    expect(maPhase({ ...a, ...found }, c.at(-1)!)).toBe('bounce200');
    // Without the touch it stays red
    expect(maPhase({ ...a, ...found, touch200: null }, c.at(-1)!)).toBe('bear');
    // A touch from before this phase doesn't count
    expect(maPhase({ ...a, touch200: { ago: 30, time: 0 }, bearWeeks: 5 }, c.at(-1)!)).toBe('bear');
  });
  it('counts the running week at the price now, as the chart does', () => {
    // Without a running week the closed weeks' averages stay
    const closed = { sma20: 160, sma50: 176, sma200: null, weeks: 60 };
    expect(maAverages({ ...closed, prior: null }, 100)).toMatchObject({ sma20: 160, running: false });
    // CRDO on 2026-12-17: closed weeks still had the 20-week above, the running week brings it under
    const crdo = { sma20: 172.97, sma50: 170.33, sma200: null, weeks: 159, prior: { 20: 167.87 * 20 - 105.03, 50: 169.57 * 50 - 105.03, 200: null } };
    expect(maPhase(crdo, 105)).toBe('bull');
    const a = maAverages(crdo, 105.03);
    expect(a.running).toBe(true);
    expect(a.sma20).toBeCloseTo(167.87);
    expect(maPhase(a, 105.03)).toBe('bear');
    const closes = [...Array(40).fill(200), ...Array(20).fill(160)];
    expect(priorSums(closes)[20]).toBe(160 * 19);
    expect(priorSums(closes)[200]).toBeNull();
  });
});

describe('weekly trend', () => {
  it('finds swing highs and lows', () => {
    const b = bars(zigzag([10, 20, 12, 22, 14], 6));
    const { highs, lows } = pivots(b);
    expect(highs.map((i) => Math.round(b[i].close))).toEqual([20, 22]);
    expect(lows.map((i) => Math.round(b[i].close))).toEqual([12]);
  });
  it('tells an uptrend, a downtrend and their breaks', () => {
    // Rising legs that grow: no bearish divergence
    expect(weeklyTrend(bars(zigzag([10, 20, 12, 26, 18, 40, 30, 60, 50], 6)))?.kind).toBe('up');
    // A lower high after an uptrend, a higher low after a downtrend (the user's drawings): also after one more swing
    expect(weeklyTrend(bars(zigzag([15, 20, 10, 22, 14, 26, 18, 23, 19], 6)))?.kind).toBe('lowerHigh');
    expect(weeklyTrend(bars(zigzag([15, 20, 10, 22, 14, 26, 18, 23, 19.5, 21], 6)))?.kind).toBe('lowerHigh');
    expect(weeklyTrend(bars(zigzag([25, 20, 30, 18, 28, 14, 24, 17, 21], 6)))?.kind).toBe('higherLow');
    // A consolidation until a close below the last low: with the lower high that is a downtrend (the user, 2026-12-17)
    expect(weeklyTrend(bars(zigzag([15, 20, 10, 22, 14, 26, 18, 23, 16], 6)))?.kind).toBe('down');
    expect(weeklyTrend(bars(zigzag([25, 20, 30, 18, 28, 14, 24, 17, 26], 6)))?.kind).toBe('up');
    // An uptrend begins with a low (the user's rule, 2026-12-18): high, low, higher high, higher low isn't one yet, as SCHW,
    // so its lower high is no consolidation; the same the other way
    expect(weeklyTrend(bars(zigzag([5, 10, 20, 15, 25, 18, 22, 19], 6)))).toBeNull();
    expect(weeklyTrend(bars(zigzag([5, 10, 20, 15, 25, 18], 6)))).toBeNull();
    expect(weeklyTrend(bars(zigzag([5, 10, 20, 15, 25, 18, 28], 6)))?.base).toBe('up');
    expect(weeklyTrend(bars(zigzag([40, 30, 20, 25, 15, 22, 18, 21], 6)))).toBeNull();
    // Rising legs that shrink in percent: highs at RSI 72.8, 68.9 and 67.2, so bearish from the high two back, like AAPL's
    // (the user, 2026-12-18); from the last two alone (68.9 to 67.2) it wouldn't be one, as 68.9 isn't overbought
    const shrinking = bars(zigzag([10, 20, 12, 22, 14, 24, 16, 26, 20], 6));
    expect(weeklyTrend(shrinking)).toMatchObject({ kind: 'bearDiv', swings: [shrinking[18].time, shrinking[42].time] });
    // From an overbought RSI (100) to a higher high at 80: bearish; from oversold (0) to a lower low at 20: bullish
    expect(weeklyTrend(bars([...zigzag([10, 30], 20), ...zigzag([30, 26, 31, 27], 6)]))?.kind).toBe('bearDiv');
    expect(weeklyTrend(bars([...zigzag([30, 10], 20), ...zigzag([10, 14, 9, 13], 6)]))?.kind).toBe('bullDiv');
    // Three lower highs and lows (the RSI makes them too, so no divergence)
    const down = zigzag([40, 30, 36, 26, 32, 22, 28, 18, 24], 6);
    const trend = weeklyTrend(bars(down));
    expect(['down', 'bullDiv']).toContain(trend?.kind);
    expect(trend?.base).toBe('down');
    // Falls that grow (no divergence), then a close above the last swing high
    const steep = zigzag([100, 80, 90, 65, 75, 45, 55, 20, 28], 6);
    expect(weeklyTrend(bars(steep))?.kind).toBe('down');
    expect(weeklyTrend(bars([...steep, 40, 50, 60]))?.kind).toBe('downtrendBreakUp');
  });
  it('keeps a break once the low that broke the uptrend is a swing of its own, as TAN', () => {
    const up = zigzag([10, 20, 12, 26, 18, 40, 30, 60, 50], 6);
    // Two closes below the last low (30), then two higher closes confirm the new one
    expect(weeklyTrend(bars([...up, 45, 40, 29, 26, 30, 33]))?.kind).toBe('uptrendBreakDown');
    // A new trend replaces it: a lower high and a lower low after it
    expect(weeklyTrend(bars([...up, ...zigzag([50, 25, 40, 20, 22], 6)]))?.base).toBe('down');
  });
  it('colours swings by the W state in their own week, and finds fakeouts', () => {
    // An uptrend from a low, then a lower high, marked as one though in its own week it wasn't clear yet
    const list = swingsOf(bars(zigzag([15, 20, 10, 22, 14, 26, 18, 23, 19], 6)));
    expect(list.map((s) => s.trend)).toEqual([null, null, null, null, 'up', 'up', 'lowerHigh']);
    expect(list.some((s) => s.fakeout)).toBe(false);
    // A close above the last swing high (26), then back below it the next week
    const fake = swingsOf(bars([...zigzag([15, 20, 10, 22, 14, 26, 18], 6), 21, 24, 27, 25, 23, 21]));
    const out = fake.find((s) => s.fakeout)!;
    expect(out.kind).toBe('high');
    expect(out.price).toBe(27);
    expect(out.fakeout!.price).toBe(26);
  });
  it('counts divergences only from an overbought or oversold RSI', () => {
    const closes = [...zigzag([10, 30], 20), ...zigzag([30, 26, 31, 27], 6)];
    const values = rsi(closes, 14);
    expect(divergences(closes.map((close) => ({ close })), values).map((d) => d.kind)).toEqual(['bear']);
    const calm = zigzag([10, 20, 12, 22, 14, 24, 16, 26, 20], 6);
    const calmRsi = rsi(calm, 14);
    for (const d of divergences(calm.map((close) => ({ close })), calmRsi)) expect(d.kind === 'bear' ? calmRsi[d.from]! >= 70 : calmRsi[d.from]! <= 30).toBe(true);
  });
  it('keeps a bearish divergence while the RSI makes lower highs', () => {
    const at = (closes: number[], rsis: number[]) => {
      const bars = Array.from({ length: 40 }, () => ({ close: 50 }));
      const values: (number | null)[] = Array(40).fill(50);
      const highs = [5, 15, 25, 35].slice(0, closes.length);
      highs.forEach((i, n) => { bars[i].close = closes[n]; values[i] = rsis[n]; });
      return divergences(bars, values, { highs, lows: [] }).filter((d) => d.to === highs.at(-1));
    };
    // SPX from July 2024 to February 2025
    expect(at([5613, 5865, 6085, 6110], [78.6, 69.2, 68.3, 62.5])).toEqual([{ kind: 'bear', from: 5, to: 35 }]);
    // GPW.WA: the middle high a little lower, the newest above both
    expect(at([106.5, 106.4, 106.7], [74, 64.3, 61.2])).toEqual([{ kind: 'bear', from: 5, to: 25 }]);
    // A lower high in a downtrend, and a run that a higher RSI high ended
    expect(at([100, 120, 110], [75, 70, 65])).toEqual([]);
    expect(at([100, 101, 102, 103], [75, 60, 65, 62])).toEqual([]);
  });
  it('counts an oversold RSI anywhere in the fall to the first low, as SPX in May 2022', () => {
    const at = (dip: number) => {
      const bars = Array.from({ length: 40 }, () => ({ close: 50 }));
      const values: (number | null)[] = Array(40).fill(50);
      bars[2].close = 60; bars[5].close = 10; bars[25].close = 9;
      values[4] = dip; values[5] = 31; values[25] = 40;
      return divergences(bars, values, { highs: [2], lows: [5, 25] });
    };
    // The RSI's line begins at its low (bar 4), not at the swing
    expect(at(28)).toEqual([{ kind: 'bull', from: 5, to: 25, rsiFrom: 4 }]);
    expect(at(45)).toEqual([]);
  });
  it('ends a bearish divergence where the RSI becomes oversold, a bullish one where it becomes overbought', () => {
    const run = (dip: number, kind: 'highs' | 'lows') => {
      const bars = Array.from({ length: 40 }, () => ({ close: 50 }));
      const values: (number | null)[] = Array(40).fill(50);
      const swings = [5, 15, 25];
      const bear = kind === 'highs';
      swings.forEach((i, n) => { bars[i].close = bear ? 100 + n : 10 - n; values[i] = bear ? 78 - 9 * n : 22 + 9 * n; });
      values[dip] = bear ? 25 : 75;
      return divergences(bars, values, { highs: bear ? swings : [], lows: bear ? [] : swings }).filter((d) => d.to === 25);
    };
    // The covid crash: SPX's high of February 2020 reached across March's oversold RSI to November
    expect(run(30, 'highs')).toEqual([{ kind: 'bear', from: 5, to: 25 }]);
    expect(run(10, 'highs')).toEqual([]);
    expect(run(10, 'lows')).toEqual([]);
    expect(run(30, 'lows')).toEqual([{ kind: 'bull', from: 5, to: 25 }]);
  });
  it('finds a double bottom after a broken downtrend and a double top after a broken uptrend, as ETHBTC', () => {
    // Falls that grow, two closes above the last high (55), then a higher low (36 over 20) that holds
    const steep = zigzag([100, 80, 90, 65, 75, 45, 55, 20, 28], 6);
    const bottom = [...steep, 40, 50, 58, 60, 52, 44, 36, 40, 44];
    expect(weeklyTrend(bars(bottom))?.kind).toBe('doubleBottom');
    // Over with a close below that low after a high (50); without a high between, a lower close only moves the low
    expect(weeklyTrend(bars([...bottom, 34]))?.kind).toBe('doubleBottom');
    expect(weeklyTrend(bars([...bottom, 48, 50, 46, 42, 38, 34]))?.kind).not.toBe('doubleBottom');
    // The other way: two closes below an uptrend's last low (30), then a lower high (44 under 60)
    const up = zigzag([10, 20, 12, 26, 18, 40, 30, 60, 50], 6);
    const top = [...up, 45, 40, 29, 26, 33, 40, 44, 38, 34];
    expect(weeklyTrend(bars(top))?.kind).toBe('doubleTop');
    expect(weeklyTrend(bars([...top, 30, 32, 36, 40, 46]))?.kind).not.toBe('doubleTop');
  });
  it('calls one lower high and one lower low a downtrend', () => {
    expect(weeklyTrend(bars(zigzag([20, 44, 30, 40, 25, 27], 6)))?.base).toBe('down');
  });
  it('counts no fakeout for a trend or its break, as SPX in October 2020', () => {
    // The lower low was one week below the low before it (30), the next closed back: no downtrend
    expect(weeklyTrend(bars([...zigzag([20, 44, 30, 40], 6), 36, 32, 28, 33, 35, 37]))?.base).not.toBe('down');
    // One close below an uptrend's last low (30) and back: still up; a second one breaks it
    const up = zigzag([10, 20, 12, 26, 18, 40, 30, 60, 50], 6);
    expect(weeklyTrend(bars([...up, 45, 40, 35, 29, 34, 38]))?.kind).toBe('up');
    expect(weeklyTrend(bars([...up, 45, 40, 35, 29, 34, 28]))?.kind).toBe('uptrendBreakDown');
    // The same the other way: one close above a downtrend's last high (55) and back
    const steep = zigzag([100, 80, 90, 65, 75, 45, 55, 20, 28], 6);
    expect(weeklyTrend(bars([...steep, 40, 56, 50, 45]))?.kind).toBe('down');
    expect(weeklyTrend(bars([...steep, 40, 56, 50, 57]))?.kind).toBe('downtrendBreakUp');
  });
  it('has no trend while the swings are mixed, as the rule says', () => {
    // Up with growing legs, then a lower low and a higher high
    const up = zigzag([10, 20, 12, 26, 18, 40, 30, 60, 50], 6);
    // ...where a divergence still counts, whatever the lows did (the user, 2026-12-18): its highs 60 and 70, RSI over 70 at 60
    expect(weeklyTrend(bars([...up, ...zigzag([50, 25, 70, 60], 6)]))?.kind).toBe('bearDiv');
    // An uptrend closing below its last swing low, before a new swing forms
    expect(weeklyTrend(bars([...up, 45, 40, 32, 28]))?.kind).toBe('uptrendBreakDown');
    // A broken uptrend comes before a bearish divergence (TSM, the user's wish, 2026-12-18)
    const div = [...up, ...zigzag([50, 62, 55], 6)];
    expect(weeklyTrend(bars(div))?.kind).toBe('bearDiv');
    expect(weeklyTrend(bars([...div, 52, 48]))?.kind).toBe('uptrendBreakDown');
    // A bull flag (the user's drawing, 2026-12-18): after the uptrend a lower high, then a lower low whose next week closes back
    // above the swing low before; it lasts until a close below the flag's low. A bear flag the other way. The lower low must be
    // the first close below that low (PKO.WA, the user, 2026-12-18)
    const flag = [...up, ...zigzag([50, 55, 51], 6).slice(1), 45, 52, 53];
    expect(weeklyTrend(bars(flag))?.kind).toBe('bullFlag');
    expect(weeklyTrend(bars([...flag, 54, 55, 54]))?.kind).toBe('bullFlag');
    expect(weeklyTrend(bars([...flag, 44]))?.kind).toBe('down');
    // It goes on through lower highs and lower lows that are fakeouts too (the user, 2026-12-18), not through a real lower low or a higher high
    const more = [...flag, ...zigzag([53, 54, 46], 6).slice(1), 40];
    expect(weeklyTrend(bars([...more, 47, 48]))?.kind).toBe('bullFlag');
    expect(weeklyTrend(bars([...more, 41, 42]))?.kind).not.toBe('bullFlag');
    expect(weeklyTrend(bars([...flag, ...zigzag([53, 58, 46], 6).slice(1), 40, 47, 48]))?.kind).not.toBe('bullFlag');
    // Not a fakeout: it closed below the low two weeks running before it closed back
    expect(weeklyTrend(bars([...up, ...zigzag([50, 55, 51], 6).slice(1), 48, 45, 52, 53]))?.kind).not.toBe('bullFlag');
    expect(weeklyTrend(bars([...zigzag([60, 50, 58, 44, 52, 30, 40, 12, 20], 6), ...zigzag([20, 16, 19.5], 6).slice(1), 23, 18, 17, ...zigzag([17, 16.5, 22.5], 6).slice(1), 26, 19, 18]))?.kind).toBe('bearFlag');
    expect(weeklyTrend(bars([...up, ...zigzag([50, 55, 45], 6).slice(1), 47, 49]))?.kind).toBe('down');
    expect(weeklyTrend(bars([...zigzag([60, 50, 58, 44, 52, 30, 40, 12, 20], 6), ...zigzag([20, 16, 19.5], 6).slice(1), 23, 18, 17]))?.kind).toBe('bearFlag');
    // ...and a broken downtrend before a bullish one
    const downs = zigzag([60, 50, 58, 44, 52, 30, 40, 12, 20], 6);
    const bull = [...downs, ...zigzag([20, 10, 16], 6)];
    expect(weeklyTrend(bars(bull))?.kind).toBe('bullDiv');
    expect(weeklyTrend(bars([...bull, 19, 22]))?.kind).toBe('downtrendBreakUp');
    // ...also when a mixed higher high made the divergence, and a close then fell below the low before it (SPXC, 2026-12-18)
    expect(weeklyTrend(bars([...up, ...zigzag([50, 25, 70, 60], 6), 50, 40, 30, 24]))?.kind).toBe('uptrendBreakDown');
    expect(weeklyTrend(bars([...downs, ...zigzag([20, 45, 5, 15], 6), 25, 35, 46]))?.kind).toBe('downtrendBreakUp');
  });
  it('takes swings of closes only, alternating, the extreme of several in a row', () => {
    // A doji whose high reaches far above the swing high's but whose close doesn't is no swing
    const b = bars(zigzag([10, 20, 12, 22, 14], 6));
    const doji = b.findIndex((x) => Math.round(x.close) === 14) - 3;
    b[doji] = { ...b[doji], high: 40 };
    expect(closeSwings(b).map((s) => [s.kind, Math.round(b[s.index].close)])).toEqual([['high', 20], ['low', 12], ['high', 22]]);
    // Two lows without a high between (a small rise that is no swing): only the lower counts
    const closes = [30, 29, 28, 27, 26, 25, 20, 21, 22, 21.5, 21, 20.5, 18, 19, 20, 21, 22, 23, 24, 25, 26];
    const lows = closeSwings(bars(closes), false).filter((s) => s.kind === 'low');
    expect(lows.map((s) => closes[s.index])).toEqual([18]);
  });
  it('counts a close beyond the swing before at once, before later bars confirm it', () => {
    // Lower highs and lows, the third low only one close old: down already
    const down = zigzag([40, 30, 36, 26, 32, 22, 28], 6);
    const fresh = [...down, 21];
    expect(closeSwings(bars(fresh)).at(-1)).toMatchObject({ kind: 'low', tentative: true, index: fresh.length - 1 });
    expect(weeklyTrend(bars(fresh))?.base).toBe('down');
    // A close only near the last low isn't a new one
    expect(closeSwings(bars([...down, 23])).some((s) => s.tentative)).toBe(false);
  });
  it('draws the Gann swing line on closes: it turns after 2 closes in a row against it', () => {
    // One lower close doesn't turn it, two do; the top is the highest close of the leg
    const closes = [10, 11, 12, 11.5, 13, 12.5, 12, 11, 11.5, 12, 12.2];
    const points = gannSwings(closes);
    expect(points.map((p) => [p.kind, closes[p.index]])).toEqual([['low', 10], ['high', 13], ['low', 11], ['high', 12.2]]);
    // Up from a close above the last confirmed top, down below the last confirmed bottom
    const trend = gannTrend([10, 12, 14, 13, 12, 13, 15, 14, 13, 11, 10]);
    expect(trend[6]).toBe('up');
    expect(trend.at(-1)).toBe('down');
    expect(trend[0]).toBeNull();
  });
  it('finds divergences between swings of the closes, not of the wicks', () => {
    const closes = [...zigzag([100, 60], 12), ...zigzag([60, 70, 58], 6), 59, 60, 61];
    const values = closes.map((_, i) => (i < 12 ? null : i < 14 ? 20 : 40));
    expect(divergences(bars(closes), values).some((d) => d.kind === 'bull')).toBe(true);
    // The second low only reaches lower with its wick, it closes higher: no divergence
    const higher = closes.map((c, i) => (i >= 25 ? 61 + i - 25 : c));
    const b = bars(higher);
    b[25] = { ...b[25], low: 50 };
    expect(divergences(b, values).some((d) => d.kind === 'bull')).toBe(false);
  });
  it('finds a bullish divergence: a lower low with a higher RSI', () => {
    // A long, steep fall, then a small dip below its low after a rise
    const closes = [...zigzag([100, 60], 12), ...zigzag([60, 70, 58], 6), 59, 60, 61];
    const b = bars(closes);
    const values = closes.map((_, i) => (i < 12 ? null : i < 14 ? 20 : 40));
    const lows = pivots(b).lows;
    const found = divergences(b, values, { highs: [], lows });
    expect(found.some((d) => d.kind === 'bull')).toBe(lows.length >= 2);
  });
});

describe('drawdown and targets', () => {
  it('counts shares, funds and coins, not short, bear, VIX or gas funds', () => {
    expect(drawdownAllowed({ name: 'Apple', market: 'us' }, false)).toBe(true);
    expect(drawdownAllowed({ name: 'Bitcoin', market: 'always' }, true)).toBe(true);
    expect(drawdownAllowed({ symbol: 'GOLD', name: 'Gold', market: 'always' }, false)).toBe(true);
    expect(drawdownAllowed({ symbol: 'CHINA50', name: 'China 50', market: 'always' }, false)).toBe(true);
    expect(drawdownAllowed({ symbol: 'EURUSD', name: 'EUR/USD', market: 'always' }, false)).toBe(false);
    expect(drawdownAllowed({ symbol: 'VIX', name: 'VIX', market: 'always' }, false)).toBe(false);
    expect(drawdownAllowed({ name: 'ProShares UltraShort QQQ', market: 'us' }, false)).toBe(true);
    expect(drawdownAllowed({ name: 'Direxion Daily Semiconductor Bear 3X', market: 'us' }, false)).toBe(false);
    expect(drawdownAllowed({ name: 'ProShares Short S&P500', market: 'us' }, false)).toBe(false);
    expect(drawdownAllowed({ name: 'iPath Series B S&P 500 VIX Short-Term Futures', market: 'us' }, false)).toBe(false);
    expect(drawdownAllowed({ name: 'United States Natural Gas Fund', market: 'us' }, false)).toBe(false);
  });
  it('takes the nearest target', () => {
    expect(nearestTarget([120, 90], 100)).toEqual({ price: 90, percent: -10 });
    expect(nearestTarget([], 100)).toBeNull();
  });
});

describe('viewed', () => {
  it('colours by calendar days and weeks', () => {
    // Wednesday 16 December 2026, noon, local time
    const now = new Date(2026, 11, 16, 12).getTime();
    const at = (d: number, m = 11, y = 2026) => new Date(y, m, d, 9).getTime();
    expect(recency(at(16), now)?.key).toBe('today');
    expect(recency(at(15), now)?.key).toBe('yesterday');
    expect(recency(at(14), now)?.key).toBe('two');
    expect(recency(at(13), now)?.key).toBe('lastWeek');
    expect(recency(at(3), now)?.key).toBe('month');
    expect(recency(at(20, 9), now)?.key).toBe('three');
    expect(recency(at(20, 2), now)?.key).toBe('year');
    expect(recency(at(20, 10, 2025), now)).toBeNull();
    // Friday: Monday was earlier this week
    expect(recency(at(14), new Date(2026, 11, 18, 12).getTime())?.key).toBe('week');
  });
  it('knows when entries were added', () => {
    expect(addedKeys([{ symbol: 'A' }, { section: 'S' }, { symbol: 'B' }, { tv: 'X:Y' }])).toEqual(['["",\"A\",null]', '["S","B",null]', '["S",null,"X:Y"]']);
  });
});

describe('earnings', () => {
  it('finds the first close after a report', () => {
    // Apple, 2026-10-30 16:30 in New York (20:30 UTC): the next close is Monday 2 November's
    const after = { time: Date.UTC(2026, 9, 30, 20, 30), when: sessionPart(Date.UTC(2026, 9, 30, 20, 30)) };
    expect(after.when).toBe('after');
    expect(new Date(firstCloseAfter(after)).toISOString()).toBe('2026-11-02T21:00:00.000Z');
    // Before the open: that day's close (16:00 EDT = 20:00 UTC)
    const before = { time: Date.UTC(2026, 9, 29, 11), when: sessionPart(Date.UTC(2026, 9, 29, 11)) };
    expect(before.when).toBe('before');
    expect(new Date(firstCloseAfter(before)).toISOString()).toBe('2026-10-29T20:00:00.000Z');
  });
  it('shows the dot until the ticker is viewed after that close', () => {
    const e = { past: [{ time: Date.UTC(2026, 11, 10, 21, 5), when: 'after' as const }], next: null };
    const close = Date.UTC(2026, 11, 11, 21);
    expect(unseenEarnings(e, Date.UTC(2026, 11, 11, 15), close + 1000)).toBe(close);
    expect(unseenEarnings(e, close + 500, close + 1000)).toBeNull();
    // Not before that close
    expect(unseenEarnings(e, undefined, close - 1000)).toBeNull();
  });
});

describe('slips of the data', () => {
  it('drops a single bar at another price level, not a real step', () => {
    const list = [110, 112, 1110, 104, 100].map((close) => ({ close }));
    expect(withoutSpikes(list).map((b) => b.close)).toEqual([110, 112, 104, 100]);
    const step = [110, 112, 50, 52, 51].map((close) => ({ close }));
    expect(withoutSpikes(step)).toHaveLength(5);
  });
});

describe('categories set by hand', () => {
  it('shows them like levels and takes them away', () => {
    expect(RISK_CATEGORIES.map(categoryLevel)).toEqual([1, 2, 3, 4]);
    const one = withCategory({}, 'TTD', 'C', 1000);
    expect(one).toEqual({ TTD: { category: 'C', at: 1000 } });
    const two = withCategory(one, 'TTD', 'D', 2000);
    expect(two.TTD).toEqual({ category: 'D', at: 2000 });
    expect(one.TTD.category).toBe('C');
    expect(withCategory(two, 'TTD', null, 3000)).toEqual({});
  });
});

describe('risk estimate', () => {
  it('rises with volatility and a loss and falls with size', () => {
    // TTD in December 2026: $6.7 bn, 62 %, profitable = DEGIRO's C
    expect(riskEstimate(6.7, 62, true).level).toBe(3);
    expect(riskEstimate(6.7, 62, false).level).toBe(3);
    expect(riskEstimate(6.7, 45, true).level).toBe(2);
    expect(riskEstimate(3500, 25, true).level).toBe(1);
    expect(riskEstimate(0.5, 95, false).level).toBe(4);
    // DEGIRO's categories (half-year volatility as of then): NVDA A, INTU B, MU C, COIN C, MSTR D, ENPH C of December 2026,
    // ZS D of July 2026, CLS C of January and D of December 2026
    expect(riskEstimate(3000, 62.5, true).level).toBe(1);
    expect(riskEstimate(71.8, 46.4, true).level).toBe(2);
    expect(riskEstimate(907, 92.3, true).level).toBe(3);
    expect(riskEstimate(25, 74.3, false).level).toBe(3);
    expect(riskEstimate(23, 88.3, false).level).toBe(4);
    expect(riskEstimate(2.7, 65, true).level).toBe(3);
    expect(riskEstimate(24.5, 83.3, false).level).toBe(4);
    expect(riskEstimate(33.5, 71.4, true).level).toBe(3);
    expect(riskEstimate(24.1, 86.6, true).level).toBe(4);
    expect([250, 50, 5, 1].map(capSize)).toEqual(['mega', 'large', 'mid', 'small']);
  });
  it('annualises the last year of daily returns by the calendar', () => {
    const DAY = 86_400;
    // Weekdays only, up 2 % and down 2 % in turn
    const days: { time: number; close: number }[] = [];
    for (let d = 0, n = 0; d < 500; d++) if ((d + 4) % 7 < 5) days.push({ time: d * DAY, close: n++ % 2 ? 102 : 100 });
    const v = yearVolatility(days, 499)!;
    expect(v.days).toBeGreaterThan(255);
    expect(v.days).toBeLessThan(262);
    // About √(returns a year) × 2 %
    expect(v.percent).toBeGreaterThan(30);
    expect(v.percent).toBeLessThan(33);
    // Not yet closed days don't count, and half a year is the least
    expect(yearVolatility(days, 498)!.days).toBeLessThanOrEqual(v.days);
    expect(yearVolatility(days.slice(0, 100), 499)).toBeNull();
    // Half a year: fewer returns, the same scale
    const half = yearVolatility(days, 499, 182, 100)!;
    expect(half.days).toBeLessThan(132);
    expect(Math.abs(half.percent - v.percent)).toBeLessThan(1);
  });
});
describe('splits in the bars', () => {
  it('adjusts older bars at the price before a split, both ways', () => {
    const bar = (close: number) => ({ high: close, low: close, close });
    expect(splitAdjusted([430, 434, 84.8, 86].map(bar)).map((b) => +b.close.toFixed(2))).toEqual([86, 86.8, 84.8, 86]);
    // The week of the split has the old price as its high
    const week = splitAdjusted([bar(430), { high: 436, low: 84, close: 85 }]);
    expect(week[1].high).toBe(86);
    // A 1:10 reverse split
    expect(splitAdjusted([1, 1.1, 11.2].map(bar)).map((b) => +b.close.toFixed(2))).toEqual([10, 11, 11.2]);
    // A fall of 40 % is no split
    expect(splitAdjusted([100, 60].map(bar)).map((b) => b.close)).toEqual([100, 60]);
  });
  it('repairs a single bar adjusted twice for a split, for the chart (NVDA, 27 May 2024)', () => {
    const c = (close: number, open = close) => ({ open, high: close, low: close, close });
    const out = repairedSlips([c(92.2), c(106.23), c(10.93, 11.02), c(120.65)]);
    expect(out.map((b) => +b.close.toFixed(2))).toEqual([92.2, 106.23, 109.3, 120.65]);
    expect(+out[2].open.toFixed(2)).toBe(110.2);
    // One off at no usual ratio goes; real moves stay
    expect(repairedSlips([c(100), c(40), c(100)]).length).toBe(2);
    expect(repairedSlips([c(100), c(60), c(100)]).length).toBe(3);
  });
  it('sets weeks that eToro left at the price before a split to its adjusted days (CODX, 1:25 in November 2026)', () => {
    const DAY = 86_400;
    const week = (n: number, close: number) => ({ time: n * 7 * DAY, high: close, low: close, close });
    // Weeks 0-2 before the split at the old price, week 3 missing, week 4 after it; days only from week 1
    const weeks = [week(0, 0.36), week(1, 0.25), week(2, 0.25), week(4, 2.2)];
    const days = [[1, 6.4], [2, 6.27], [4, 2.2]].map(([w, close]) => ({ time: w * 7 * DAY + 4 * DAY, close }));
    expect(adjustedToDays(weeks, days).map((w) => +w.close.toFixed(2))).toEqual([9.22, 6.4, 6.27, 2.2]);
    // A move within the week isn't a split
    expect(adjustedToDays([week(0, 10)], [{ time: 3 * DAY, close: 12 }])[0].close).toBe(10);
  });
});

describe('trailingProfit', () => {
  const f = (start: string, end: string, val: number, form = '10-Q', filed = end) => ({ start, end, val, form, filed });
  it('takes a fiscal year that ends with the newest figure', () => {
    const p = trailingProfit([f('2025-09-28', '2026-06-27', 101, '10-Q'), f('2025-09-28', '2026-09-26', 132, '10-K')]);
    expect(p).toMatchObject({ net: 132, from: '2025-09-28', to: '2026-09-26', ttm: true });
  });
  it('adds the year to date to the year before and takes the same part of it away', () => {
    const p = trailingProfit([
      f('2025-01-01', '2025-12-31', -40, '10-K'), f('2025-01-01', '2025-09-30', -30), f('2026-01-01', '2026-09-30', -20),
      f('2026-07-01', '2026-09-30', -5),
    ]);
    expect(p).toMatchObject({ net: -30, from: '2025-10-01', to: '2026-09-30', ttm: true });
  });
  it('uses amended figures and falls back to the newest year', () => {
    const p = trailingProfit([f('2024-01-01', '2024-12-31', 5, '20-F', '2025-03-01'), f('2024-01-01', '2024-12-31', -2, '20-F/A', '2025-05-01'), f('2025-01-01', '2025-06-30', 9, '6-K')]);
    expect(p).toMatchObject({ net: -2, to: '2024-12-31', ttm: true });
    expect(trailingProfit([f('2023-01-01', '2023-12-31', 1, '20-F'), f('2025-01-01', '2025-06-30', 9)])).toMatchObject({ net: 1, ttm: false });
  });
  it('tells companies from funds and trusts', () => {
    expect(operatingCompany('operating', '3571')).toBe(true);
    expect(operatingCompany('operating', '6221')).toBe(false);
    expect(operatingCompany('investment', '')).toBe(false);
    expect(operatingCompany('other', '')).toBe(false);
    expect(operatingCompany('other', '1090')).toBe(true);
  });
});
