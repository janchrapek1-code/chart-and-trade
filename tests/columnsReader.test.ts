import { describe, expect, it } from 'vitest';
import { Columns, type KeptBars } from '../server/columns';
import type { Candle, Instrument } from '../shared/types';

const DAY = 86_400;
const WEEK = 7 * DAY;
/** Sunday 22:00 UTC weeks as eToro dates them, up to the one before 14 Dec 2026 */
const weeks = (n: number): Candle[] => Array.from({ length: n }, (_, k) => {
  const time = Date.UTC(2026, 11, 6, 22) / 1000 - (n - 1 - k) * WEEK;
  return { time, open: 40 + k, high: 41 + k, low: 39 + k, close: 40 + k };
});
const days = (n: number): Candle[] => Array.from({ length: n }, (_, k) => ({ time: Date.UTC(2026, 11, 11) / 1000 - (n - 1 - k) * DAY, open: 1, high: 1, low: 1, close: 1 }));

function reader(kept: KeptBars | null) {
  const saved = new Map<string, KeptBars | null>([['TAN', kept]]);
  const asked: { interval: string; count: number }[] = [];
  const store = { columnBars: (s: string) => saved.get(s) ?? null, saveColumnBars: (s: string, k: KeptBars | null) => saved.set(s, k) };
  const all = weeks(30);
  const columns = new Columns(store as never, {
    bars: async (_i, interval, count) => { asked.push({ interval, count }); return (interval === 'OneWeek' ? all : days(400)).slice(-count); },
    outside: () => true, spare: () => 120, find: async () => { throw new Error('none'); }, pauseMs: 0,
    // Monday 14 Dec 2026, 12:00 in New York
    now: () => Date.UTC(2026, 11, 14, 17),
  });
  return { columns, saved, asked, all };
}
const tan: Instrument = { id: 1, symbol: 'TAN', name: 'Invesco Solar ETF', market: 'us' };
const until = async (done: () => boolean) => { for (let n = 0; n < 200 && !done(); n++) await new Promise((r) => setTimeout(r, 5)); };

describe('Columns reader', () => {
  it('fills a week that an earlier read lacked, also beyond the newest few', async () => {
    const { columns, saved, asked, all } = reader(null);
    const holed = all.filter((_, k) => k !== 10).map((c) => [c.time, c.high, c.low, c.close] as [number, number, number, number]);
    // Read for the week before: kept with a hole 20 weeks back
    saved.set('TAN', { days: [], daysFor: 0, weeks: holed.slice(0, -1), weeksFor: 0, ath: null });
    columns.want([tan]);
    await until(() => (saved.get('TAN')?.weeks.length ?? 0) === all.length);
    expect(saved.get('TAN')!.weeks.map((w) => w[0])).toEqual(all.map((c) => c.time));
    expect(asked.find((a) => a.interval === 'OneWeek')!.count).toBe(1000);
    expect(saved.get('TAN')!.whole).toBe(true);
  });

  it('reads weeks kept with a hole once again, even when they are up to date', async () => {
    const { columns, saved, all } = reader(null);
    const now = await (async () => { const r = reader(null); r.columns.want([tan]); await until(() => !!r.saved.get('TAN')); return r.saved.get('TAN')!; })();
    const holed = now.weeks.filter((_, k) => k !== 5);
    saved.set('TAN', { ...now, weeks: holed, whole: undefined });
    columns.want([tan]);
    await until(() => saved.get('TAN')!.weeks.length === all.length);
    expect(saved.get('TAN')!.whole).toBe(true);
  });

  it('tells what is still to be read, so the page shows "…"', async () => {
    const { columns, saved } = reader(null);
    expect(columns.pending(tan)).toBe(true);
    expect(columns.pending({ id: 0, symbol: 'GOLD/SILVER', name: 'GOLD/SILVER' })).toBe(false);
    columns.want([tan]);
    await until(() => !!saved.get('TAN'));
    expect(columns.pending(tan)).toBe(false);
  });

  it('keeps an all-time high older than the weeks read, unless it lies within them', async () => {
    const { columns, saved } = reader({ days: [], daysFor: 0, weeks: [], weeksFor: 0, ath: { price: 500, time: Date.UTC(2005, 0, 3) / 1000 } });
    columns.want([tan]);
    await until(() => saved.get('TAN')!.weeksFor > 0);
    expect(saved.get('TAN')!.ath!.price).toBe(500);
    const slip = reader({ days: [], daysFor: 0, weeks: [], weeksFor: 0, ath: { price: 500, time: Date.UTC(2026, 9, 4, 21) / 1000 } });
    slip.columns.want([tan]);
    await until(() => slip.saved.get('TAN')!.weeksFor > 0);
    expect(slip.saved.get('TAN')!.ath!.price).toBe(70);
  });
});
