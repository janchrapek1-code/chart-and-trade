import { describe, expect, it } from 'vitest';
import { watchPrice } from '../components/numbers';

describe('watchlist prices', () => {
  it('has no decimals from 1000 and only the digits after the zeros below 0.001', () => {
    expect(watchPrice(44258.12, 2)).toBe('44,258');
    expect(watchPrice(0.00000284, 8)).toBe('\u2026284');
    expect(watchPrice(0.2808, 4)).toBe('0.2808');
    expect(watchPrice(44.86, 2)).toBe('44.86');
  });
});
