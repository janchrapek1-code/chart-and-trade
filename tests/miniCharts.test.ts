import { describe, expect, it } from 'vitest';
import { miniShows, readMini } from '../shared/miniCharts';

describe('mini charts', () => {
  it('show indicators, alarms and drawings until switched off, the rest only once switched on', () => {
    expect(['sma', 'alarms', 'drawings', 'positions', 'stopLoss', 'orders'].map((k) => miniShows(undefined, k))).toEqual([true, true, true, false, false, false]);
    expect([miniShows({ drawings: false }, 'drawings'), miniShows({ positions: true }, 'positions')]).toEqual([false, true]);
  });
  it('remember the choices of each watchlist, and ignore what is wrong', () => {
    expect(readMini({ on: true, choices: { a: { sma: false, x: 1 }, b: 5 } })).toEqual({ on: true, choices: { a: { sma: false } } });
    expect(readMini(null)).toEqual({ on: false, choices: {} });
  });
});
