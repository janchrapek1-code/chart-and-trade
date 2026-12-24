import { describe, expect, it } from 'vitest';
import type { Fact } from '../shared/columns';
import { fundamentals, valuationLines } from '../shared/fundamentals';
import { plainText } from '../shared/hints';

const year = (y: number, val: number): Fact => ({ start: `${y}-01-01`, end: `${y}-12-31`, val, form: '10-K', filed: `${y + 1}-02-01` });
const at = (val: number): Fact => ({ end: '2025-12-31', val, form: '10-K', filed: '2026-02-01' });
const usd = (...f: Fact[]) => ({ units: { USD: f } });

describe('figures for the valuation in hints', () => {
  const f = fundamentals({ 'us-gaap': {
    // A company that changes its tag: each year's largest figure of either counts
    SalesRevenueNet: usd(year(2020, 100), year(2021, 120)),
    Revenues: usd(year(2021, 110), year(2022, 150), year(2023, 150), year(2024, 120), year(2025, 180)),
    NetIncomeLoss: usd(year(2023, 10), year(2024, -5), year(2025, 40)),
    CashAndCashEquivalentsAtCarryingValue: usd(at(50)), ShortTermInvestments: usd(at(20)),
    LongTermDebtNoncurrent: usd(at(80)), LongTermDebtCurrent: usd(at(10)), ShortTermBorrowings: usd(at(5)),
  } }, Date.parse('2026-12-21'));

  it('reads revenue, its growth, the growth of earnings, debt and cash', () => {
    expect(f.revenue).toBe(180);
    expect(f.growth.map(Math.round)).toEqual([20, 25, 0, -20, 50]);
    expect(Math.round(f.earningsGrowth!)).toBe(100);
    expect([f.years, f.debt, f.cash]).toEqual([2, 95, 70]);
  });

  it('writes P/E and PEG for a profit, EV/Sales for a loss', () => {
    expect(plainText(valuationLines(f, 1000, 40).ratios)).toBe("P/E 25.0, PEG 0.25 (on the past 2 years' growth)");
    expect(plainText(valuationLines(f, 1000, -5).ratios)).toBe('EV/Sales 5.7');
    expect(plainText(valuationLines(f, 1000, 40).growth)).toBe('Revenue growth, last 5 years: +20 %, +25 %, 0 %, −20 %, +50 % (average +15 %)');
    expect(valuationLines(undefined, null, null)).toEqual({ ratios: '', growth: '' });
  });
});
