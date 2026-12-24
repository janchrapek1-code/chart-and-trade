import { describe, expect, it } from 'vitest';
import { Estimates } from '../server/estimates';
import { forecastLine } from '../shared/estimates';
import { plainText } from '../shared/hints';

const row = (date: string, revenue: string, horizon = 'fiscal year') => ({ date, horizon, revenue_estimate_average: revenue });
const answer = { symbol: 'IBM', estimates: [row('2027-12-31', '121'), row('2026-12-31', '110'), row('2027-03-31', '30', 'fiscal quarter')] };
const made = (body: unknown, key = 'secret') => {
  const saved = new Map<string, string>();
  const urls: string[] = [];
  const store = { setting: (k: string) => saved.get(k) ?? null, saveSetting: (k: string, v: string) => void saved.set(k, v) };
  const e = new Estimates(store as never, key, (async (url: string) => { urls.push(url); return new Response(JSON.stringify(body)); }) as typeof fetch, () => Date.parse('2026-12-21'));
  return { e, urls };
};

describe("analysts' revenue forecasts", () => {
  it('gives the growth of this fiscal year and the next, and keeps them', async () => {
    const { e, urls } = made(answer);
    expect(plainText(forecastLine(await e.of('IBM', 'IBM', { end: '2025-12-31', revenue: 100 })))).toBe('Expected revenue growth (analysts): +10 % in the year to Dec 2026, +10 % in the year to Dec 2027');
    // Without the reported year only the next one has something to be compared with
    expect(await e.of('IBM', 'IBM')).toMatchObject({ growth: [{ end: '2027-12-31' }] });
    expect(urls.length).toBe(1);
  });

  it("says why there are none, without asking again after the day's limit", async () => {
    expect(plainText(forecastLine(await made(answer, '').e.of('IBM', 'IBM')))).toContain('ALPHAVANTAGE_API_KEY');
    const { e, urls } = made({ Information: 'Our standard API rate limit is 25 requests per day.' });
    expect(await e.of('IBM', 'IBM')).toEqual({ problem: 'limit' });
    expect(await e.of('MSFT', 'MSFT')).toEqual({ problem: 'limit' });
    expect(urls.length).toBe(1);
  });
});
