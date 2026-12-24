import { trailingEps } from './belowCharts';
import type { Fact } from './columns';
import type { Candle, Split } from './types';

/**
 * The measures of the valuation chart of shares, funds and indices (the user's wish, 2026-12-21). Past "forward" figures are what
 * the company then reported for the next 12 months, as analysts' expectations of the past aren't to be had; for the newest year
 * they go from the last reported figure to today's expectations.
 */
export const VALUATION_VIEWS = [
  { key: 'pe', group: 'Value', name: 'P/E', hint: 'P/E: trailing (the price over the diluted earnings per share of the last 12 months) and forward (over those of the following 12 months)' },
  { key: 'peg', group: 'Growth', name: 'PEG', hint: 'PEG: the trailing P/E over the yearly growth of earnings per share of the last 3 years, in percent. None while earnings fell.' },
  { key: 'evs', group: 'Growth', name: 'EV/Sales', hint: 'EV/Sales: market value plus debt less cash, over the revenue of the last 12 months' },
  { key: 'fps', group: 'Growth', name: 'Forward P/S', hint: 'Forward P/S: the price over the revenue per share of the following 12 months' },
  { key: 'pfcf', group: 'Growth', name: 'P/FCF', hint: 'P/FCF: the price over the free cash flow per share of the last 12 months (operating cash flow less capital spending)' },
  { key: 'r40', group: 'Growth', name: 'Rule of 40', hint: 'Rule of 40: revenue growth of the last 12 months plus the free cash flow margin, both in percent. 40 or more is good for a growing company.' },
] as const;
export type ValuationView = (typeof VALUATION_VIEWS)[number]['key'];
export const readView = (saved: unknown): ValuationView => VALUATION_VIEWS.find((v) => v.key === saved)?.key ?? 'pe';

/** The 12 months to `end`, known since `known` (ms). Per share where the name says so, adjusted for splits. */
export interface Period {
  known: number; end: string;
  eps: number | null; sps: number | null; fcfps: number | null;
  /** Debt less cash, per share */
  debtps: number | null;
  revenue: number | null; fcf: number | null;
}
/** What is expected for the 12 months from today, per share */
export interface Ahead { eps: number | null; sps: number | null }
/** A company: the ticker itself, or one of the largest holdings of a fund. closes: [time in seconds, close], for holdings only. */
export interface Holding { symbol: string; weight: number; periods: Period[]; ahead: Ahead | null; closes?: [number, number][] }

type Concepts = Record<string, { units?: Record<string, Fact[]> }>;
const REVENUE = ['Revenues', 'RevenueFromContractWithCustomerExcludingAssessedTax', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'SalesRevenueNet', 'RevenuesNetOfInterestExpense'];
const OPERATING = ['NetCashProvidedByUsedInOperatingActivities', 'NetCashProvidedByUsedInOperatingActivitiesContinuingOperations'];
const CAPEX = ['PaymentsToAcquirePropertyPlantAndEquipment', 'PaymentsToAcquireProductiveAssets'];
const CASH = ['CashAndCashEquivalentsAtCarryingValue', 'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents'];
const REPORTS = /^10-[KQ]/;
const DAY = 86_400_000;
const time = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** A company's periods from all its XBRL figures at the SEC (companyfacts, US dollars). splits: time in seconds. */
export function periodsFrom(facts: { 'us-gaap'?: Concepts }, splits: Split[]): Period[] {
  const gaap: Concepts = facts['us-gaap'] ?? {};
  const of = (names: string[], unit = 'USD') => names.flatMap((n) => gaap[n]?.units?.[unit] ?? []);
  const diluted = of(['EarningsPerShareDiluted'], 'USD/shares');
  const eps = trailingEps(diluted.length ? diluted : of(['EarningsPerShareBasic'], 'USD/shares'), splits);
  const revenue = trailingEps(of(REVENUE), []);
  const operating = trailingEps(of(OPERATING), []);
  const capex = trailingEps(of(CAPEX), []);
  const noCapex = !of(CAPEX).length;

  // The diluted shares of the shortest period that ends on each day
  const shares = new Map<string, Fact>();
  const days = (f: Fact) => time(f.end) - time(f.start!);
  for (const f of of(['WeightedAverageNumberOfDilutedSharesOutstanding'], 'shares')) {
    if (!f.start || !REPORTS.test(f.form) || !(f.val > 0)) continue;
    const was = shares.get(f.end);
    if (!was || days(f) < days(was) || (days(f) === days(was) && f.filed > was.filed)) shares.set(f.end, f);
  }
  /** In today's shares */
  const sharesAt = (end: string) => {
    const f = shares.get(end);
    return f ? f.val * splits.filter((s) => s.time > time(f.filed) / 1000 + 86_400 && s.ratio > 0).reduce((a, s) => a * s.ratio, 1) : null;
  };
  /** The newest filing's figure of a balance sheet's day; the first concept that has one */
  const at = (end: string, names: string[]) => {
    for (const name of names) {
      const f = (gaap[name]?.units?.USD ?? []).filter((x) => !x.start && x.end === end).sort((a, b) => b.filed.localeCompare(a.filed))[0];
      if (f) return f.val;
    }
    return null;
  };
  const netDebt = (end: string) => {
    const cash = at(end, CASH);
    if (cash === null) return null;
    const long = at(end, ['LongTermDebtNoncurrent', 'ConvertibleDebtNoncurrent', 'ConvertibleLongTermNotesPayable']);
    const debt = (long === null ? at(end, ['LongTermDebt', 'ConvertibleNotesPayable']) ?? 0 : long + (at(end, ['LongTermDebtCurrent', 'ConvertibleDebtCurrent']) ?? 0))
      + (at(end, ['ShortTermBorrowings', 'CommercialPaper']) ?? 0);
    return debt - cash - (at(end, ['ShortTermInvestments', 'MarketableSecuritiesCurrent', 'AvailableForSaleSecuritiesDebtSecuritiesCurrent']) ?? 0);
  };

  const by = (list: { end: string; eps: number; known: number }[]) => new Map(list.map((p) => [p.end, p]));
  const [e, r, o, c] = [by(eps), by(revenue), by(operating), by(capex)];
  return [...new Set([...e.keys(), ...r.keys()])].sort().map((end) => {
    const count = sharesAt(end);
    const per = (v: number | null) => (v === null || !count ? null : v / count);
    const spent = c.get(end)?.eps ?? (noCapex ? 0 : null);
    const flow = o.get(end);
    const fcf = flow && spent !== null ? flow.eps - spent : null;
    const sales = r.get(end)?.eps ?? null;
    return {
      known: Math.max(e.get(end)?.known ?? 0, r.get(end)?.known ?? 0), end,
      eps: e.get(end)?.eps ?? null, sps: per(sales), fcfps: per(fcf), debtps: per(netDebt(end)), revenue: sales, fcf,
    };
  });
}

/** How far a period's end may be from the wanted day */
const SLACK = 46 * DAY;
const endingAround = (periods: Period[], at: number) => periods.reduce<Period | null>((best, p) => {
  const off = Math.abs(time(p.end) - at);
  return off <= SLACK && (!best || off < Math.abs(time(best.end) - at)) ? p : best;
}, null);

/** Of the 12 months after `at` (ms): what was reported, or, for the newest year, on the way to what is expected now */
function following(h: Holding, key: 'eps' | 'sps', at: number, now: number): number | null {
  const last = h.periods.findLast((p) => p[key] !== null);
  if (!last) return null;
  const year = 365 * DAY;
  if (at + year <= time(last.end)) return endingAround(h.periods, at + year)?.[key] ?? null;
  const expected = h.ahead?.[key] ?? null;
  const from = time(last.end) - year;
  if (expected === null || !(now > from)) return null;
  return last[key]! + (expected - last[key]!) * Math.min(1, Math.max(0, (at - from) / (now - from)));
}

type Part = 'pe' | 'fpe' | 'evs' | 'fps' | 'pfcf' | 'growth' | 'r40';
/** What adds up over the holdings of a fund (a yield or a percentage) for one of them at a time and price; null = not known */
function part(measure: Part, h: Holding, at: number, price: number, now: number): number | null {
  const p = h.periods.findLast((x) => x.known <= at);
  if (!p || !(price > 0) || at - time(p.end) > 200 * DAY) return null;
  const yearsBefore = (n: number) => endingAround(h.periods, time(p.end) - n * 365 * DAY);
  switch (measure) {
    case 'pe': return p.eps === null ? null : p.eps / price;
    case 'fpe': { const v = following(h, 'eps', at, now); return v === null ? null : v / price; }
    case 'evs': return p.sps === null || p.debtps === null || !(price + p.debtps > 0) ? null : p.sps / (price + p.debtps);
    case 'fps': { const v = following(h, 'sps', at, now); return v === null ? null : v / price; }
    case 'pfcf': return p.fcfps === null ? null : p.fcfps / price;
    case 'growth': {
      const was = yearsBefore(3);
      return p.eps === null || !was || was.eps === null || !(was.eps > 0) || !(p.eps > 0) ? null : ((p.eps / was.eps) ** (1 / 3) - 1) * 100;
    }
    case 'r40': {
      const was = yearsBefore(1);
      return p.revenue === null || p.fcf === null || !was?.revenue || !(p.revenue > 0) ? null : (p.revenue / was.revenue - 1) * 100 + (p.fcf / p.revenue) * 100;
    }
  }
}

/** The close of a holding at or before a time (seconds), no older than two weeks */
function closeAt(closes: [number, number][], at: number): number | null {
  let [lo, hi, found] = [0, closes.length - 1, -1];
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (closes[mid][0] <= at) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found < 0 || at - closes[found][0] > 14 * 86_400 ? null : closes[found][1];
}

/**
 * A measure at each bar: of one company, or of a fund from its holdings, weighted as they are today. A fund's ratio is that of
 * the holdings' earnings (sales, cash flow) together to their price, so losses count; those without the figure are left out, and
 * at least half of the weight must have it.
 */
export function measureSeries(measure: ValuationView | 'fpe', bars: Candle[], holdings: Holding[], now = Date.now()): (number | null)[] {
  const total = holdings.reduce((a, h) => a + h.weight, 0);
  const together = (name: Part, bar: Candle): number | null => {
    let [sum, weight] = [0, 0];
    for (const h of holdings) {
      const price = h.closes ? closeAt(h.closes, bar.time) : bar.close;
      const v = price === null ? null : part(name, h, bar.time * 1000, price, now);
      if (v !== null) { sum += v * h.weight; weight += h.weight; }
    }
    return weight > 0 && weight >= total / 2 ? sum / weight : null;
  };
  const inverse = (y: number | null) => (y !== null && y > 0 ? 1 / y : null);
  return bars.map((bar) => {
    if (measure === 'r40') return together('r40', bar);
    if (measure === 'peg') {
      const [pe, growth] = [inverse(together('pe', bar)), together('growth', bar)];
      return pe !== null && growth !== null && growth > 0 ? pe / growth : null;
    }
    return inverse(together(measure, bar));
  });
}
