import type { Store } from './store';

/**
 * The National Bank of Poland's average dollar rates (table A), official and free: api.nbp.pl. Kept in setting `nbp-usd`, as
 * published rates don't change; each request covers at most 93 days.
 */
const KEY = 'nbp-usd';
const DAY = 86_400_000;
const SPAN = 90;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

interface Kept { rates: Record<string, [number, string]>; from: string; through: string }

export class NbpRates {
  constructor(private store: Store, private fetcher: typeof fetch = fetch) {}

  private kept(): Kept | null {
    try { return JSON.parse(this.store.setting(KEY) ?? 'null'); } catch { return null; }
  }

  /** Every table from `from` to `to` (YYYY-MM-DD): date → [mid rate, table number] */
  async between(from: string, to: string): Promise<Map<string, [number, string]>> {
    const today = iso(Date.now());
    const last = to > today ? today : to;
    const saved = this.kept();
    const kept = saved ?? { rates: {}, from, through: last };
    const want: [string, string][] = [];
    if (!saved) want.push([from, last]);
    else {
      if (from < kept.from) want.push([from, iso(Date.parse(kept.from) - DAY)]);
      // A day's table appears around noon, and late ones are added: the last 3 days kept are asked for again
      const again = iso(Date.parse(kept.through) - 3 * DAY);
      if (last > kept.through || (kept.through >= iso(Date.now() - 3 * DAY) && last >= again)) want.push([again < from ? from : again, last]);
    }
    for (const [a, b] of want) {
      for (let t = Date.parse(a); t <= Date.parse(b); t += SPAN * DAY) {
        const end = iso(Math.min(t + (SPAN - 1) * DAY, Date.parse(b)));
        const res = await this.fetcher(`https://api.nbp.pl/api/exchangerates/rates/a/usd/${iso(t)}/${end}/?format=json`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(30_000) });
        // 404 = no table in those days (holidays)
        if (res.status === 404) continue;
        if (!res.ok) throw new Error(`NBP answered ${res.status}`);
        const body = await res.json() as { rates: { no: string; effectiveDate: string; mid: number }[] };
        for (const r of body.rates) kept.rates[r.effectiveDate] = [r.mid, r.no];
      }
      kept.from = a < kept.from ? a : kept.from;
      kept.through = b > kept.through ? b : kept.through;
    }
    if (want.length) this.store.saveSetting(KEY, JSON.stringify(kept));
    return new Map(Object.entries(kept.rates).filter(([d]) => d >= from && d <= to).sort(([a], [b]) => a.localeCompare(b)));
  }
}

/** The rate of the last table before `day` (YYYY-MM-DD), as Polish tax law takes it: the business day before the income or cost */
export function rateBefore(rates: [string, [number, string]][], day: string): { date: string; rate: number; table: string } | null {
  let lo = 0;
  let hi = rates.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (rates[mid][0] < day) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found < 0 ? null : { date: rates[found][0], rate: rates[found][1][0], table: rates[found][1][1] };
}

/** The day in Poland of a time */
const WARSAW = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Warsaw', year: 'numeric', month: '2-digit', day: '2-digit' });
export const warsawDay = (time: string | number | Date) => WARSAW.format(new Date(time));
