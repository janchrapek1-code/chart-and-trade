import { describe, expect, it } from 'vitest';
import { oscNow, oscState } from '../shared/columns';
import { macd, rsi } from '../shared/indicators';
import { passes } from '../components/watchFilters';

describe('oscillators', () => {
  const closes = Array.from({ length: 120 }, (_, i) => 100 + 20 * Math.sin(i / 7) + i / 10);

  it('gives the chart\'s RSI and MACD colour, with and without a running week', () => {
    for (const price of [null, 130, 90]) {
      const all = price === null ? closes : [...closes, price];
      const now = oscNow(oscState(closes)!, price);
      expect(now.rsi).toBeCloseTo(rsi(all).at(-1)!, 8);
      const h = macd(all).histogram;
      const [before, hist] = [h.at(-2)!, h.at(-1)!];
      const back = hist >= 0 === before >= 0 && Math.abs(hist) < Math.abs(before);
      expect(now.color).toBe(`${hist >= 0 ? 'up' : 'down'}${back ? 'Back' : ''}`);
    }
  });

  it('needs enough weeks', () => {
    expect(oscState(closes.slice(0, 14))).toBeNull();
    expect(oscNow(oscState(closes.slice(0, 20))!, null).color).toBeNull();
  });

  it('is filtered by colour and range together', () => {
    const f = { values: ['up'], min: 30, max: 70 };
    expect([passes(f, { n: 50, v: 'up' }), passes(f, { n: 80, v: 'up' }), passes(f, { n: 50, v: 'down' }), passes(f, null)]).toEqual([true, false, false, false]);
    expect(passes({ values: [], min: 30, max: null }, { n: 50, v: 'down' })).toBe(true);
  });
});
