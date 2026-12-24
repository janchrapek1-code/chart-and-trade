import { trailingProfit, type Fact } from './columns';
import { bold } from './hints';

/**
 * A US company's figures for the valuation in hints (the user's wish, 2026-12-21), from all its XBRL figures at the SEC
 * (companyfacts). Money is in US dollars; a company that reports in another currency has none.
 */
export interface Fundamentals {
  /** Revenue of the last 12 months, or of the last fiscal year */
  revenue: number | null;
  /** Change of each fiscal year's revenue from the one before, in percent: at most 5, the oldest first */
  growth: number[];
  /** The newest fiscal year's revenue, by its last day */
  lastYear?: { end: string; revenue: number };
  /** Average yearly growth of net income over `years` fiscal years, in percent; null where either end is a loss */
  earningsGrowth: number | null;
  years: number;
  /** Of the newest balance sheet */
  debt: number;
  cash: number;
}

type Concepts = Record<string, { units?: Record<string, Fact[]> }>;
const REVENUE = ['RevenueFromContractWithCustomerExcludingAssessedTax', 'RevenueFromContractWithCustomerIncludingAssessedTax', 'Revenues', 'SalesRevenueNet', 'RevenuesNetOfInterestExpense', 'Revenue'];
const INCOME = ['NetIncomeLoss', 'ProfitLoss'];
const REPORTS = /^(10-K|10-Q|20-F|40-F)/;
const time = (day: string) => Date.parse(`${day}T00:00:00Z`);
const DAY = 86_400_000;

/** Of each fiscal year by its last day: the newest filing's figure of each concept, then the largest (a total over its parts) */
function years(concepts: Concepts, names: string[]): { end: string; val: number }[] {
  const found = new Map<string, number>();
  for (const name of names) {
    const newest = new Map<string, Fact>();
    for (const f of concepts[name]?.units?.USD ?? []) {
      const days = f.start ? (time(f.end) - time(f.start)) / DAY : 0;
      if (days < 350 || days > 380 || !REPORTS.test(f.form)) continue;
      const was = newest.get(f.end);
      if (!was || f.filed > was.filed) newest.set(f.end, f);
    }
    for (const [end, f] of newest) found.set(end, Math.max(found.get(end) ?? -Infinity, f.val));
  }
  // Only years that follow each other, back from the newest
  const all = [...found].map(([end, val]) => ({ end, val })).sort((a, b) => b.end.localeCompare(a.end));
  const run = all.slice(0, 1);
  for (const y of all.slice(1)) {
    const gap = (time(run.at(-1)!.end) - time(y.end)) / DAY;
    if (gap < 340) continue;
    if (gap > 390 || run.length === 6) break;
    run.push(y);
  }
  return run.reverse();
}

export function fundamentals(facts: { 'us-gaap'?: Concepts; 'ifrs-full'?: Concepts }, now: number): Fundamentals {
  const concepts: Concepts = { ...facts['ifrs-full'], ...facts['us-gaap'] };
  const recent = (end: string) => now - time(end) < 460 * DAY;
  const trailing = REVENUE.flatMap((name) => trailingProfit(concepts[name]?.units?.USD ?? []) ?? [])
    .filter((p) => recent(p.to)).sort((a, b) => b.to.localeCompare(a.to) || b.net - a.net)[0];
  const sales = years(concepts, REVENUE);
  const growth = sales.slice(1).flatMap((y, i) => (sales[i].val > 0 ? [(y.val / sales[i].val - 1) * 100] : []));
  const income = years(concepts, INCOME);
  const [first, last] = [income[0], income.at(-1)];
  const span = income.length - 1;
  const earningsGrowth = span > 0 && first.val > 0 && last!.val > 0 ? ((last!.val / first.val) ** (1 / span) - 1) * 100 : null;

  // The balance sheet of the newest day that states its cash
  const CASH = ['CashAndCashEquivalentsAtCarryingValue', 'CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents', 'CashAndCashEquivalents'];
  const sheet = CASH.flatMap((n) => concepts[n]?.units?.USD ?? []).reduce((a, f) => (!f.start && f.end > a ? f.end : a), '');
  const at = (...names: string[]) => {
    for (const name of names) {
      const f = (concepts[name]?.units?.USD ?? []).filter((x) => !x.start && x.end === sheet).sort((a, b) => b.filed.localeCompare(a.filed))[0];
      if (f) return f.val;
    }
    return null;
  };
  const long = at('LongTermDebtNoncurrent', 'ConvertibleDebtNoncurrent', 'ConvertibleLongTermNotesPayable');
  const debt = (long === null ? at('LongTermDebt', 'ConvertibleNotesPayable') ?? 0 : long + (at('LongTermDebtCurrent', 'ConvertibleDebtCurrent') ?? 0))
    + (at('ShortTermBorrowings', 'CommercialPaper') ?? 0);
  const cash = (at(...CASH) ?? 0) + (at('ShortTermInvestments', 'MarketableSecuritiesCurrent', 'AvailableForSaleSecuritiesDebtSecuritiesCurrent') ?? 0);
  const newest = sales.at(-1);
  return { revenue: trailing?.net ?? null, growth, ...(newest ? { lastYear: { end: newest.end, revenue: newest.val } } : {}), earningsGrowth, years: span, debt, cash };
}

const figure = (n: number) => (Math.abs(n) >= 100 ? n.toFixed(0) : n.toFixed(1)).replace('-', '\u2212');
const percent = (n: number) => `${n > 0.5 ? '+' : n < -0.5 ? '\u2212' : ''}${Math.abs(n).toFixed(0)} %`;

/**
 * The hint's lines after Profitable / Not profitable: P/E and PEG, or EV/Sales for a company with a loss, then the revenue's
 * growth. cap = market cap in dollars, net = net income of the last 12 months in dollars.
 */
export function valuationLines(f: Fundamentals | undefined, cap: number | null, net: number | null): { ratios: string; growth: string } {
  const ratios: string[] = [];
  if (net !== null && net > 0) {
    if (cap) {
      const pe = cap / net;
      ratios.push(`P/E ${bold(figure(pe))}`);
      const g = f?.earningsGrowth;
      if (f) ratios.push(g && g > 0 ? `PEG ${bold((pe / g).toFixed(2))} (on the past ${f.years} years' growth)` : 'PEG: no growth of earnings to divide by');
    }
  } else if (net !== null && cap && f) {
    ratios.push(f.revenue && f.revenue > 0 ? `EV/Sales ${bold(figure((cap + f.debt - f.cash) / f.revenue))}` : 'EV/Sales: no revenue');
  }
  const g = f?.growth ?? [];
  const average = g.reduce((a, x) => a + x, 0) / g.length;
  return {
    ratios: ratios.join(', '),
    growth: g.length ? `Revenue growth, last ${g.length === 1 ? 'year' : `${g.length} years`}: ${g.map((x) => bold(percent(x))).join(', ')}${g.length > 1 ? ` (average ${bold(percent(average))})` : ''}` : '',
  };
}
