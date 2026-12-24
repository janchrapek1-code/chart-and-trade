import { CHANGES, ESTIMATES } from '../shared/external';
import { INTERVALS, type BaseInterval, type Candle } from '../shared/types';
import { BrokerError } from './broker';
import { join, weekOf } from './candles';

const API = 'https://api.stlouisfed.org/fred';
const DAY = 86400;
/** The figures come once a day at most */
const FRESH = 3 * 3_600_000;
const RETRY = 5 * 60_000;

/** time = midnight UTC of the day, or of the first day of the week, month or quarter, that the value is for */
export interface Point { time: number; value: number }
interface Series { at: number; name: string; points: Point[] }
export interface SettingStore { setting(key: string): string | undefined; saveSetting(key: string, value: string): void }

/**
 * Bars of a value that stays until the next one. There is one for every time that others can have one, also on holidays, so that it can be
 * used in formulas in every interval. They end when the next value is long overdue.
 */
export function steps(points: Point[], interval: BaseInterval, nowMs: number): Candle[] {
  if (interval === 'OneWeek') return join(steps(points, 'OneDay', nowMs), (c) => weekOf(c.time), (_, week) => (week * 7 + 4) * DAY);
  const last = points.at(-1);
  if (!last) return [];
  const { seconds } = INTERVALS[interval];
  const overdue = last.time + 4 * (last.time - (points.at(-2)?.time ?? last.time)) + 30 * DAY;
  const now = Math.floor(nowMs / 1000 / seconds) * seconds;
  // Short bars reach back a few weeks, those of four hours two years
  const start = seconds < DAY ? now - 4500 * seconds : points[0].time;
  const bars: Candle[] = [];
  let i = -1;
  for (let time = start; time <= Math.min(now, overdue); time += seconds) {
    while (points[i + 1]?.time <= time) i++;
    const weekday = (Math.floor(time / DAY) + 4) % 7; // 0 = Sunday, when trading begins in the evening
    if (i < 0 || weekday === 6 || (weekday === 0 && (seconds === DAY || time % DAY < 20 * 3600))) continue;
    const { value } = points[i];
    bars.push({ time, open: value, high: value, low: value, close: value });
  }
  return bars;
}

/** A bar for each figure. Of several in the same week, the last one counts. */
export const figures = (points: Point[], interval: BaseInterval): Candle[] => {
  const bars = points.map(({ time, value }): Candle => ({ time, open: value, high: value, low: value, close: value }));
  return interval === 'OneWeek' ? join(bars, (c) => weekOf(c.time), (_, week) => (week * 7 + 4) * DAY) : bars;
};

/** Calculates with the newest figure that each has at the time, whenever one of them has a new one */
export function calculated(lists: Point[][], run: (values: number[]) => number): Point[] {
  const at = lists.map(() => -1);
  return [...new Set(lists.flatMap((l) => l.map((p) => p.time)))].sort((a, b) => a - b).flatMap((time) => {
    lists.forEach((l, i) => { while (l[at[i] + 1]?.time <= time) at[i]++; });
    if (at.some((i) => i < 0)) return [];
    const value = Number(run(lists.map((l, i) => l[at[i]].value)).toPrecision(8));
    return Number.isFinite(value) ? [{ time, value }] : [];
  });
}

/** FRED has some dollar totals in millions and others in billions. Here all are in billions, so that they can be added up. */
function inBillions(units: string): { factor: number; units: string } {
  const [, size] = /^(Thousands|Millions|Billions|Trillions) of .*Dollars/i.exec(units) ?? [];
  if (!size) return { factor: 1, units };
  return { factor: { thousands: 1e-6, millions: 1e-3, billions: 1, trillions: 1e3 }[size.toLowerCase()]!, units: units.replace(size, 'Billions') };
}

const ORDERS = ['NOCDISA066MSFRBNY', 'NOCDFSA066MSFRBPHI', 'VNWOSAMFRBDAL'];
/**
 * ISM's PMI is the average of new orders, production, employment, deliveries and inventories. These are the same of New York, Philadelphia and
 * Texas, but as percent more minus percent less, so 0 is ISM's 50. May 2020 to November 2026: 1.6 points from ISM's on average, new orders (to 2025) 3.1.
 */
const AVERAGES: Record<string, string[]> = {
  PMIEST: [...ORDERS, ...['SH', 'NE', 'DT', 'IV'].flatMap((x) => [`${x}CDISA066MSFRBNY`, `${x}CDFSA066MSFRBPHI`]), 'PRODSAMFRBDAL', 'NEMPSAMFRBDAL', 'DTMSAMFRBDAL', 'FGISAMFRBDAL'],
  NEWORDEST: ORDERS,
};
/** Only months that all surveys have */
export function estimate(lists: Point[][]): Point[] {
  const others = lists.slice(1).map((l) => new Map(l.map((p) => [p.time, p.value])));
  return (lists[0] ?? []).flatMap(({ time, value }) => {
    const all = [value, ...others.flatMap((o) => o.get(time) ?? [])];
    return all.length === lists.length ? [{ time, value: Number((50 + all.reduce((a, b) => a + b, 0) / all.length / 2).toFixed(1)) }] : [];
  });
}

/** From each month to the next, without the first one and those after a gap */
export const changes = (points: Point[], run: (value: number, before: number) => number): Point[] =>
  points.flatMap((p, i) => (i && p.time - points[i - 1].time < 32 * DAY ? [{ time: p.time, value: run(p.value, points[i - 1].value) }] : []));

/** Calculated from others */
const MADE: Record<string, { parts: string[]; run: (lists: Point[][]) => Point[] }> = {
  ...Object.fromEntries(Object.entries(AVERAGES).map(([id, parts]) => [id, { parts, run: estimate }])),
  NFPCHG: { parts: ['PAYEMS'], run: ([p]) => changes(p, (a, b) => a - b) },
  DGXTCHG: { parts: ['ADXTNO'], run: ([p]) => changes(p, (a, b) => Number(((a / b - 1) * 100).toFixed(1))) },
};

/** Economic data of the St. Louis Fed (M2SL.FRED), with the user's own free key. Kept in the database, so that a restart needn't ask for all again. */
export class Fred {
  private known = new Map<string, Series>();
  private loading = new Map<string, Promise<Series | null>>();
  private tried = new Map<string, number>();
  private queue: Promise<unknown> = Promise.resolve();

  /** gap = ms between requests: FRED allows 120 a minute */
  constructor(private fetcher: typeof fetch, private now: () => number, private store: SettingStore, private key: string, private gap = 550) {}

  /** null = there is no such series. Errors never contain the address, because the key is in it. */
  private get(path: string, id: string, more = ''): Promise<any> {
    const run = this.queue.then(async () => {
      let res: Response;
      let data: any;
      try {
        res = await this.fetcher(`${API}/${path}?series_id=${encodeURIComponent(id)}${more}&file_type=json&api_key=${encodeURIComponent(this.key)}`, { signal: AbortSignal.timeout(20_000) });
        data = await res.json();
      } catch { throw new BrokerError('FRED could not be read.', 502); }
      if (res.ok) return data;
      const message = String(data?.error_message ?? '');
      if (/does not exist/i.test(message)) return null;
      throw new BrokerError(/api_key/i.test(message) ? 'FRED refused the key: check FRED_API_KEY in config.env.' : `FRED could not be read (HTTP ${res.status}).`, 502);
    });
    this.queue = run.catch(() => {}).then(() => new Promise((r) => setTimeout(r, this.gap)));
    return run;
  }

  private saved(id: string): Series | undefined {
    let found = this.known.get(id);
    if (!found) {
      const text = this.store.setting(`fred-${id}`);
      if (text) { found = JSON.parse(text) as Series; this.known.set(id, found); }
    }
    return found;
  }

  private load(id: string): Promise<Series | null> {
    let running = this.loading.get(id);
    if (!running) {
      this.tried.set(id, this.now());
      running = this.read(id).finally(() => this.loading.delete(id));
      this.loading.set(id, running);
    }
    return running;
  }

  private async read(id: string): Promise<Series | null> {
    const about = (await this.get('series', id))?.seriess?.[0];
    if (!about) return null;
    const { factor, units } = inBillions(String(about.units ?? ''));
    const rows: any[] = (await this.get('series/observations', id, '&observation_start=2000-01-01'))?.observations ?? [];
    // A missing value is a dot
    const points = rows.flatMap((r): Point[] => {
      const [time, value] = [Date.parse(r.date) / 1000, r.value === '' ? NaN : Number(r.value)];
      return Number.isFinite(time) && Number.isFinite(value) ? [{ time, value: Number((value * factor).toPrecision(10)) }] : [];
    });
    if (!points.length) return null;
    const series = { at: this.now(), name: `${about.title}${units ? ` (${units})` : ''}`, points };
    this.known.set(id, series);
    this.store.saveSetting(`fred-${id}`, JSON.stringify(series));
    return series;
  }

  /** What is known, asking for newer figures in the background */
  private current(id: string): Series | undefined {
    const found = this.saved(id);
    if (this.now() - (found?.at ?? -Infinity) > FRESH && this.now() - (this.tried.get(id) ?? -Infinity) > RETRY) void this.load(id).catch(() => {});
    return found;
  }

  async name(id: string): Promise<string | null> {
    if (Object.hasOwn(MADE, id)) return ESTIMATES[`${id}.FRED`] ?? CHANGES[`${id}.FRED`];
    return (this.current(id) ?? await this.load(id))?.name ?? null;
  }

  latest(id: string): { last: Point; previous: Point | undefined } | null {
    const lists = (Object.hasOwn(MADE, id) ? MADE[id].parts : [id]).map((s) => this.current(s)?.points);
    if (lists.some((l) => !l)) return null;
    const points = Object.hasOwn(MADE, id) ? MADE[id].run(lists as Point[][]) : lists[0];
    return points?.length ? { last: points.at(-1)!, previous: points.at(-2) } : null;
  }

  async bars(id: string, interval: BaseInterval): Promise<Candle[]> {
    return steps(await this.points(id), interval, this.now());
  }

  async points(id: string): Promise<Point[]> {
    if (Object.hasOwn(MADE, id)) return MADE[id].run(await Promise.all(MADE[id].parts.map((s) => this.points(s))));
    return (this.current(id) ?? await this.load(id))?.points ?? [];
  }
}
