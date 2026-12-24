import { describe, expect, it } from 'vitest';
import { PUT_CALL_A_DAY, PutCalls } from '../server/putCall';
import { averageOf, fearGreed, ranked, type Series } from '../shared/fearGreed';

const DAY = 86_400;
const store = () => {
  const map = new Map<string, string>();
  return { setting: (k: string) => map.get(k), saveSetting: (k: string, v: string) => void map.set(k, v) };
};

/** Answers with the asked day's ratio, or with what `answer` makes of it */
function fake(answer: (date: string) => unknown = (date) => ({ date, put_call_ratio_full_chain: '0.75' })) {
  const asked: string[] = [];
  const fetcher = (async (url: string) => {
    const date = new URL(url).searchParams.get('date')!;
    asked.push(date);
    return new Response(JSON.stringify(answer(date)));
  }) as typeof fetch;
  return { asked, fetcher };
}

describe('put/call ratio', () => {
  it('collects trading days, newest first, up to the daily number', async () => {
    let now = Date.parse('2026-12-21T12:00:00Z');
    const { asked, fetcher } = fake();
    const calls = new PutCalls(store(), 'key', fetcher, () => now);
    for (let i = 0; i < 20; i++) await calls.step();
    expect(asked.length).toBe(PUT_CALL_A_DAY);
    // Today isn't finished, and weekends aren't asked for
    expect(asked.slice(0, 3)).toEqual(['2026-12-18', '2026-12-17', '2026-12-16']);
    expect(asked[5]).toBe('2026-12-11');
    expect(calls.series().at(-1)).toEqual([Date.parse('2026-12-18') / 1000, 0.75]);
    now += 86_400_000;
    await calls.step();
    expect(asked.at(-1)).toBe('2026-12-21');
  });

  it('waits after a refusal and passes over a day without a figure', async () => {
    let now = Date.parse('2026-12-21T12:00:00Z');
    let refuse = true;
    const { asked, fetcher } = fake((date) => (refuse ? { Information: 'limit' } : date === '2026-12-18' ? {} : { date, put_call_ratio_full_chain: '1.1' }));
    const calls = new PutCalls(store(), 'key', fetcher, () => now);
    await calls.step();
    await calls.step();
    expect(asked).toEqual(['2026-12-18']);
    refuse = false;
    now += 3_600_000;
    await calls.step();
    now += 3_600_000;
    await calls.step();
    expect(asked.slice(1)).toEqual(['2026-12-18', '2026-12-17']);
    expect(calls.series()).toHaveLength(1);
  });

  it('asks nothing without a key', async () => {
    const { asked, fetcher } = fake();
    await new PutCalls(store(), '', fetcher).step();
    expect(asked).toEqual([]);
  });

  it('counts before a whole year of days is there', () => {
    const s: Series = Array.from({ length: 6 }, (_, i) => [i * DAY, i]);
    expect(ranked(s, 252, 5).map(([, v]) => v)).toEqual([100, 100]);
    // A hole in the figures: no average across it
    expect(averageOf([[0, 1], [DAY, 3], [30 * DAY, 5], [31 * DAY, 7]], 2)).toEqual([[DAY, 2], [31 * DAY, 6]]);
  });

  it('is a part of the index, a high ratio being fear', () => {
    const days = (values: number[]): Series => values.map((v, i) => [i * DAY, v]);
    const rising = days(Array.from({ length: 500 }, (_, i) => 100 + i));
    const putCall = days(Array.from({ length: 100 }, (_, i) => 1 + i / 100)).map(([t, v]) => [t + 400 * DAY, v] as [number, number]);
    const points = fearGreed({ spx: rising, vix: rising, stocks: rising, bonds: rising, junk: [], strength: rising, breadth: rising, putCall });
    expect(points.at(-1)!.parts.putCall).toBe(0);
    expect(points.find((p) => p.time === 450 * DAY)!.parts.putCall).toBeUndefined();
  });
});
