import { describe, expect, it } from 'vitest';
import { isSet, passes, sameFilters } from '../components/watchFilters';

describe('watchlist filters', () => {
  it('lets chosen icons through', () => {
    expect(passes({ values: ['up', 'none'] }, 'up')).toBe(true);
    expect(passes({ values: ['up'] }, 'down')).toBe(false);
    expect(passes({ values: ['up'] }, null)).toBe(false);
  });
  it('lets numbers within the range through, any of several', () => {
    expect(passes({ min: null, max: -30 }, -42)).toBe(true);
    expect(passes({ min: null, max: -30 }, -12)).toBe(false);
    expect(passes({ min: 3, max: null }, [-4, 5])).toBe(true);
    expect(passes({ min: 3, max: null }, [-4, 2])).toBe(false);
    expect(passes({ min: 3, max: null }, [])).toBe(false);
  });
  it('counts empty filters as none and compares presets by content', () => {
    expect(isSet({ values: [] })).toBe(false);
    expect(isSet({ min: null, max: null })).toBe(false);
    expect(sameFilters({ trend: { values: ['up', 'down'] }, drawdown: { min: null, max: -30 } }, { drawdown: { min: null, max: -30 }, trend: { values: ['down', 'up'] }, risk: { values: [] } })).toBe(true);
    expect(sameFilters({ trend: { values: ['up'] } }, { trend: { values: ['down'] } })).toBe(false);
    expect(sameFilters({ drawdown: { min: null, max: -30 } }, { drawdown: { min: null, max: -20 } })).toBe(false);
  });
});
