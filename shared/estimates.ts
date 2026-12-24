import { bold } from './hints';

/** Analysts' average revenue estimate of a fiscal year, by its last day */
export interface YearEstimate { end: string; revenue: number; eps?: number }
/** Growth that analysts expect in a fiscal year that hasn't ended, in percent over the year before */
export interface Expected { end: string; growth: number }
/** What the page gets: the growth, or why there is none to show */
export type Forecast = { growth: Expected[] } | { problem: 'no-key' | 'limit' | 'unread' };

const DAY = 86_400_000;
const time = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** The fiscal years of Alpha Vantage's EARNINGS_ESTIMATES answer */
export function yearEstimates(rows: { date?: string; horizon?: string; revenue_estimate_average?: string | null; eps_estimate_average?: string | null }[]): YearEstimate[] {
  return rows.flatMap((r) => (/fiscal year/i.test(r.horizon ?? '') && r.date && Number(r.revenue_estimate_average) > 0
    ? [{ end: r.date, revenue: Number(r.revenue_estimate_average), ...(Number(r.eps_estimate_average) ? { eps: Number(r.eps_estimate_average) } : {}) }] : []))
    .sort((a, b) => a.end.localeCompare(b.end));
}

/**
 * This fiscal year and the next, each against the year before it: its estimate, or else what the company reported (Alpha
 * Vantage gives only the running year and the next, so this year's is compared with the SEC's figure).
 */
export function expectedGrowth(years: YearEstimate[], now: number, reported?: YearEstimate): Expected[] {
  return years.filter((y) => time(y.end) >= now).slice(0, 2).flatMap((y) => {
    const yearBefore = (b: YearEstimate) => Math.abs((time(y.end) - time(b.end)) / DAY - 365) <= 20;
    const before = years.find(yearBefore) ?? (reported && yearBefore(reported) ? reported : undefined);
    return before ? [{ end: y.end, growth: (y.revenue / before.revenue - 1) * 100 }] : [];
  });
}

const PROBLEMS = {
  'no-key': 'needs a free Alpha Vantage key (ALPHAVANTAGE_API_KEY in config.env)',
  limit: "Alpha Vantage's free requests of the day are used up",
  unread: "Alpha Vantage couldn't be read",
};
const month = new Intl.DateTimeFormat('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const percent = (n: number) => `${n > 0.5 ? '+' : n < -0.5 ? '\u2212' : ''}${Math.abs(n).toFixed(0)} %`;

/** The hint's line; '' where analysts have no estimates */
export function forecastLine(f: Forecast | undefined): string {
  if (!f) return '';
  if ('problem' in f) return `Expected revenue growth: ${PROBLEMS[f.problem]}`;
  if (!f.growth.length) return '';
  return `Expected revenue growth (analysts): ${f.growth.map((g) => `${bold(percent(g.growth))} in the year to ${bold(month.format(time(g.end)))}`).join(', ')}`;
}
