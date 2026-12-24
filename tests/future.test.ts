import { describe, expect, it } from 'vitest';
import { futureTimes, needsHours } from '../shared/future';
import { INTERVALS, type Candle, type Interval } from '../shared/types';

const at = (text: string) => Date.parse(`${text}Z`) / 1000;
const bar = (time: number): Candle => ({ time, open: 1, high: 1, low: 1, close: 1 });
const bars = (from: string, to: string, step: number, keep: (d: Date) => boolean = () => true) => {
  const out: Candle[] = [];
  for (let t = at(from); t <= at(to); t += step) if (keep(new Date(t * 1000))) out.push(bar(t));
  return out;
};
const next = (candles: Candle[], interval: Interval, n: number, opts?: { us?: boolean; hours?: Candle[] }) => {
  const when = futureTimes(candles, interval, opts);
  return Array.from({ length: n }, (_, i) => new Date(when(i + 1)! * 1000).toISOString().slice(0, 16));
};
const weekday = (d: Date) => d.getUTCDay() % 6 !== 0;

describe('the dates after the newest bar', () => {
  it('skips weekends and US holidays in days', () => {
    const days = bars('2026-10-01T00:00', '2026-12-23T00:00', 86400, (d) => weekday(d) && d.toISOString().slice(0, 10) !== '2026-11-26');
    expect(next(days, 'OneDay', 3, { us: true })).toEqual(['2026-12-24T00:00', '2026-12-28T00:00', '2026-12-29T00:00']);
    expect(next(days, 'OneDay', 8, { us: true })[5]).toBe('2027-01-04T00:00');
  });
  it('has every day where weekends trade', () => {
    expect(next(bars('2026-11-01T00:00', '2026-12-24T00:00', 86400), 'OneDay', 3)).toEqual(['2026-12-25T00:00', '2026-12-26T00:00', '2026-12-27T00:00']);
  });
  it('pairs two days as the service does', () => {
    expect(next(bars('2026-11-01T00:00', '2026-12-15T00:00', INTERVALS.TwoDays.seconds), 'TwoDays', 2)).toEqual(['2026-12-17T00:00', '2026-12-19T00:00']);
  });
  it('follows the hours of the trading week', () => {
    const hours = bars('2026-11-10T00:00', '2026-12-11T15:00', 3600, (d) => weekday(d) && d.getUTCHours() >= 8 && d.getUTCHours() < 17);
    expect(next(hours, 'OneHour', 3)).toEqual(['2026-12-11T16:00', '2026-12-14T08:00', '2026-12-14T09:00']);
  });
  it('knows the week of minutes from hourly bars', () => {
    const hours = bars('2026-11-10T00:00', '2026-12-11T16:00', 3600, (d) => weekday(d) && d.getUTCHours() >= 8 && d.getUTCHours() < 17);
    const minutes = bars('2026-12-11T08:00', '2026-12-11T16:58', 60);
    expect(needsHours(minutes, 'OneMinute')).toBe(true);
    expect(next(minutes, 'OneMinute', 2, { hours })).toEqual(['2026-12-11T16:59', '2026-12-14T08:00']);
  });
  it('goes on in weeks, months and quarters', () => {
    expect(next(bars('2026-10-18T21:00', '2026-12-13T21:00', 7 * 86400), 'OneWeek', 2)).toEqual(['2026-12-20T21:00', '2026-12-27T21:00']);
    const months = [7, 8, 9, 10, 11].map((m) => bar(Date.UTC(2026, m) / 1000));
    expect(next(months, 'OneMonth', 2)).toEqual(['2027-01-01T00:00', '2027-02-01T00:00']);
    // Published once a month, on daily bars
    expect(next(months, 'OneDay', 1)).toEqual(['2027-01-01T00:00']);
    expect(next([0, 3, 6, 9].map((m) => bar(Date.UTC(2026, m) / 1000)), 'ThreeMonths', 2)).toEqual(['2027-01-01T00:00', '2027-04-01T00:00']);
  });
});
