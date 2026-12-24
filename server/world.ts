import { BrokerError } from './broker';
import type { Point, SettingStore } from './fred';

const HOUR = 3_600_000;
const DAY = 86400;
const CURRENCIES = ['USD', 'JPY', 'GBP', 'CNY', 'CAD', 'SEK', 'CHF'] as const;
type Currency = (typeof CURRENCIES)[number];
/** Units of each currency for one euro on a working day */
export type Rates = { time: number } & Partial<Record<Currency, number>>;

/** Euro reference rates since 1999 */
const ECB = `https://data-api.ecb.europa.eu/service/data/EXR/D.${CURRENCIES.join('+')}.EUR.SP00.A?format=csvdata&detail=dataonly`;
/** Assets of China's central bank in billions of yuan */
const BIS = 'https://stats.bis.org/api/v1/data/WS_CBTA/M.CN.B.XDC.CNY.N?format=csv&detail=dataonly';
/** Broad money in millions: M3, for China M2 */
const OECD = 'https://sdmx.oecd.org/public/rest/data/OECD.SDD.STES,DSD_STES@DF_MONAGG,4.0/CHN+JPN+EA20+GBR.M.MABM.XDC.....?startPeriod=1999-01&format=csvfile';
/** Adjusted for the season or not: whichever TradingView has */
const ADJUSTED: Record<string, string> = { CHN: 'N', JPN: 'N', EA20: 'N', GBR: 'Y' };
/** The yuan was fixed until July 2005, and the ECB's rate begins in April */
const FIXED_YUAN = 8.277;

/** By the names in the first line. None of these files has commas within a cell. */
export const readCsv = (csv: string): Record<string, string>[] => {
  const [head, ...rows] = csv.replace(/^\uFEFF/, '').trim().split(/\r?\n/).map((l) => l.split(','));
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ''])));
};
/** The last day of a month, such as 2026-10 or any day in it: these are the amounts at its end */
export const monthEnd = (time: number) => { const d = new Date(time * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0) / 1000; };
const monthly = (rows: Record<string, string>[], factor: number): Point[] => rows
  .filter((r) => Number(r.OBS_VALUE) > 0).map((r) => ({ time: monthEnd(Date.parse(`${r.TIME_PERIOD}-01`) / 1000), value: Number(r.OBS_VALUE) * factor })).sort((a, b) => a.time - b.time);

/** ICE's formula for the dollar index */
export const dollarIndex = (r: Required<Rates>) =>
  50.14348112 * r.USD ** -0.576 * (r.JPY / r.USD) ** 0.136 * (r.USD / r.GBP) ** -0.119 * (r.CAD / r.USD) ** 0.091 * (r.SEK / r.USD) ** 0.042 * (r.CHF / r.USD) ** 0.036;

/** One value for each day with exchange rates, from the newest amounts at the time. Begins when all are there. */
export function daily(rates: Rates[], lists: Point[][], run: (amounts: number[], rates: Required<Rates>) => number): Point[] {
  const at = lists.map(() => -1);
  return rates.flatMap((r) => {
    lists.forEach((l, i) => { while (l[at[i] + 1]?.time <= r.time) at[i]++; });
    const all = { ...r, CNY: r.CNY ?? FIXED_YUAN * (r.USD ?? NaN) } as Required<Rates>;
    const value = at.some((i) => i < 0) ? NaN : run(lists.map((l, i) => l[at[i]].value), all);
    return Number.isFinite(value) ? [{ time: r.time, value: Number(value.toPrecision(8)) }] : [];
  });
}

/** Amounts in billions of the currency, in dollars */
const inDollars = (amount: number, currency: Currency | 'EUR', r: Required<Rates>) => (currency === 'EUR' ? amount * r.USD : (amount / r[currency]) * r.USD);

interface Saved { at: number; rates: Rates[]; china: Point[]; money: Record<string, Point[]> }
const SAVED = 'world-money';

/** Central banks' assets and the money supply of the largest economies in billions of dollars: NETLIQ.WORLD, M2.WORLD and M2DXY.WORLD. The American, euro and Japanese parts are from FRED. */
export class World {
  private data: Saved | null = null;
  private loading: Promise<Saved> | null = null;
  private tried = -Infinity;
  private made = new Map<string, { until: number; points: Promise<Point[]> }>();

  constructor(private fetcher: typeof fetch, private now: () => number, private store: SettingStore, private fred: (id: string) => Promise<Point[]>) {}

  private async read(url: string, who: string): Promise<Record<string, string>[]> {
    let res: Response;
    let text: string;
    try {
      // The OECD answers Node's own accept-language, *, with an error
      res = await this.fetcher(url, { headers: { 'user-agent': 'Mozilla/5.0', 'accept-language': 'en' }, signal: AbortSignal.timeout(60_000) });
      text = await res.text();
    } catch { throw new BrokerError(`${who} could not be read.`, 502); }
    if (!res.ok) throw new BrokerError(`${who} could not be read (HTTP ${res.status}).`, 502);
    return readCsv(text);
  }

  private async rates(old: Rates[]): Promise<Rates[]> {
    const since = old.length ? `&startPeriod=${new Date((old.at(-1)!.time - 10 * DAY) * 1000).toISOString().slice(0, 10)}` : '';
    const days = new Map(old.map((r) => [r.time, r]));
    for (const r of await this.read(ECB + since, 'The European Central Bank')) {
      const time = Date.parse(r.TIME_PERIOD) / 1000;
      if (Number(r.OBS_VALUE) > 0) days.set(time, { ...days.get(time), time, [r.CURRENCY]: Number(r.OBS_VALUE) });
    }
    return [...days.values()].sort((a, b) => a.time - b.time);
  }

  private async load(old: Saved | null): Promise<Saved> {
    // What one of them doesn't answer stays as it was
    const or = <T,>(value: Promise<T>, before: T | undefined) => value.catch((e) => { if (before === undefined) throw e; return before; });
    const [rates, china, money] = await Promise.all([
      or(this.rates(old?.rates ?? []), old?.rates),
      or(this.read(BIS, 'The Bank for International Settlements').then((rows) => { const p = monthly(rows, 1); if (!p.length) throw new BrokerError('The Bank for International Settlements has no figures.', 502); return p; }), old?.china),
      or(this.read(OECD, 'The OECD').then((rows) => {
        const found = Object.fromEntries(Object.entries(ADJUSTED).map(([area, adjusted]) => [area, monthly(rows.filter((r) => r.REF_AREA === area && r.ADJUSTMENT === adjusted), 1e-3)]));
        if (Object.values(found).some((p) => !p.length)) throw new BrokerError('The OECD has no figures.', 502);
        return found;
      }), old?.money),
    ]);
    const saved = { at: this.now(), rates, china, money };
    this.store.saveSetting(SAVED, JSON.stringify(saved));
    this.data = saved;
    this.made.clear();
    return saved;
  }

  /** The figures come once a day at most. Older ones are used while newer ones are asked for. */
  private async current(): Promise<Saved> {
    if (!this.data) { const text = this.store.setting(SAVED); if (text) this.data = JSON.parse(text); }
    if ((!this.data || this.now() - this.data.at > 3 * HOUR) && !this.loading && (!this.data || this.now() - this.tried > HOUR / 6)) {
      this.tried = this.now();
      this.loading = this.load(this.data).finally(() => { this.loading = null; });
      this.loading.catch(() => {});
    }
    return this.data ?? this.loading!;
  }

  private async make(name: string): Promise<Point[]> {
    const { rates, china, money } = await this.current();
    if (name === 'NETLIQ') {
      const [fed, treasury, repo, ecb, japan] = await Promise.all(['WALCL', 'WDTGAL', 'RRPONTSYD', 'ECBASSETSW', 'JPNASSETS'].map((id) => this.fred(id)));
      // FRED has euros in millions and yen in hundreds of millions, the yen at the end of the month but dated at its beginning
      const yen = japan.map((p) => ({ time: monthEnd(p.time), value: p.value / 10 }));
      return daily(rates, [fed, treasury, repo, ecb, yen, china], ([us, t, r, eu, jp, cn], x) => us - t - r + inDollars(eu / 1000, 'EUR', x) + inDollars(jp, 'JPY', x) + inDollars(cn, 'CNY', x));
    }
    return daily(rates, [await this.fred('WM2NS'), money.CHN, money.JPN, money.EA20, money.GBR], ([us, cn, jp, eu, gb], x) =>
      (us + inDollars(cn, 'CNY', x) + inDollars(jp, 'JPY', x) + inDollars(eu, 'EUR', x) + inDollars(gb, 'GBP', x)) * (name === 'M2DXY' ? dollarIndex(x) : 1));
  }

  points(symbol: string): Promise<Point[]> {
    const name = symbol.toUpperCase().replace(/\.WORLD$/, '');
    let found = this.made.get(name);
    if (!found || found.until < this.now()) {
      // So that newer figures are asked for even if nothing here has changed
      const points = this.make(name);
      found = { until: this.now() + HOUR / 6, points };
      this.made.set(name, found);
      points.catch(() => this.made.delete(name));
    }
    return found.points;
  }
}
