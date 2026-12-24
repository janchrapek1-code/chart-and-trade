import { describe, expect, it } from 'vitest';
import { sessionDays } from '../shared/sessions';

const at = (iso: string) => Date.parse(iso) / 1000;
const bar = (iso: string, price: number) => ({ time: at(iso), open: price, high: price + 1, low: price - 1, close: price });

describe('sessionDays', () => {
  it('keeps only the regular session of each day, dated midnight UTC', () => {
    const bars = [
      bar('2026-12-16T13:00:00Z', 1), // 8:00 New York: before the open, dropped
      bar('2026-12-16T14:30:00Z', 10), // 9:30, the open
      bar('2026-12-16T18:00:00Z', 12),
      bar('2026-12-16T20:30:00Z', 15), // 15:30
      bar('2026-12-16T21:00:00Z', 99), // 16:00: after the close
      bar('2026-12-19T15:00:00Z', 50), // Saturday
    ];
    expect(sessionDays(bars)).toEqual([{ time: at('2026-12-16T00:00:00Z'), open: 10, high: 16, low: 9, close: 15 }]);
  });

  it('drops a first day that began before the bars', () => {
    expect(sessionDays([bar('2026-12-16T16:00:00Z', 5), bar('2026-12-17T14:30:00Z', 7)]).map((d) => d.open)).toEqual([7]);
  });

  it('ends half days at 13:00', () => {
    const days = sessionDays([bar('2026-11-27T14:30:00Z', 3), bar('2026-11-27T18:30:00Z', 4), bar('2026-11-27T17:30:00Z', 6)]);
    expect(days[0].close).toBe(6);
  });
});
