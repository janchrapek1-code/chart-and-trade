import { draggedFactor, stretchRange } from '../shared/scale';
import { describe, expect, it } from 'vitest';
import { barsPlaced, barsScale, defaultStyle } from '../shared/drawings';
import { futuresOf, nearestExpiry } from '../shared/futures';
import { measureSeries, periodsFrom, type Holding, type Period } from '../shared/valuationSeries';

const at = (day: string) => Date.parse(`${day}T00:00:00Z`);
const year = (y: number, val: number) => ({ start: `${y}-01-01`, end: `${y}-12-31`, val, form: '10-K', filed: `${y + 1}-02-01` });
const instant = (y: number, val: number) => ({ end: `${y}-12-31`, val, form: '10-K', filed: `${y + 1}-02-01` });
const bar = (day: string, close: number) => ({ time: at(day) / 1000, open: close, high: close, low: close, close });

describe('the valuation chart of shares and funds', () => {
  const facts = {
    'us-gaap': {
      EarningsPerShareDiluted: { units: { 'USD/shares': [year(2022, 1), year(2023, 2), year(2024, 3), year(2025, 8)] } },
      Revenues: { units: { USD: [year(2022, 500), year(2023, 600), year(2024, 1000), year(2025, 1200)] } },
      NetCashProvidedByUsedInOperatingActivities: { units: { USD: [year(2024, 300), year(2025, 500)] } },
      PaymentsToAcquirePropertyPlantAndEquipment: { units: { USD: [year(2024, 100), year(2025, 140)] } },
      WeightedAverageNumberOfDilutedSharesOutstanding: { units: { shares: [year(2022, 100), year(2023, 100), year(2024, 100), year(2025, 100)] } },
      CashAndCashEquivalentsAtCarryingValue: { units: { USD: [instant(2025, 200)] } },
      LongTermDebt: { units: { USD: [instant(2025, 500)] } },
    },
  };
  const periods = periodsFrom(facts, []);
  const holding: Holding = { symbol: 'X', weight: 1, periods, ahead: null };
  const bars = [bar('2024-02-05', 60), bar('2026-03-01', 80)];
  const one = (m: Parameters<typeof measureSeries>[0], h = [holding]) => measureSeries(m, bars, h, at('2026-03-02'));

  it('takes 12 months of figures, per share, from the reports', () => {
    expect(periods.at(-1)).toMatchObject({ end: '2025-12-31', eps: 8, sps: 12, fcfps: 3.6, debtps: 3, revenue: 1200, fcf: 360 });
  });

  it('works out each measure at a bar from what was known then', () => {
    expect(one('pe')).toEqual([30, 10]);
    // What was then reported for the following year; for the newest bar nothing is expected here
    expect(one('fpe')).toEqual([20, null]);
    expect(one('evs')[1]).toBeCloseTo(83 / 12);
    expect(one('pfcf')[1]).toBeCloseTo(80 / 3.6);
    // Earnings per share from 1 to 8 in 3 years: 100 % a year
    expect(one('peg')[1]).toBeCloseTo(0.1);
    // Revenue +20 %, free cash flow 30 % of it
    expect(one('r40')[1]).toBeCloseTo(50);
  });

  it('goes to what is expected today for the newest year', () => {
    const v = one('fpe', [{ ...holding, ahead: { eps: 10, sps: null } }]);
    expect(v[1]).toBeCloseTo(8);
  });

  it('weighs the holdings of a fund by their earnings over their price, and needs half of its weight', () => {
    const loss: Period = { ...periods.at(-1)!, eps: -2 };
    const fund: Holding[] = [
      { symbol: 'X', weight: 0.6, periods, ahead: null, closes: [[at('2026-02-27') / 1000, 80]] },
      { symbol: 'Y', weight: 0.4, periods: [loss], ahead: null, closes: [[at('2026-02-27') / 1000, 100]] },
    ];
    expect(one('pe', fund)[1]).toBeCloseTo(1 / (0.6 * 0.1 + 0.4 * -0.02));
    // At the first bar the second one has no prices: 60 % still counts, 40 % wouldn't
    expect(one('pe', [{ ...fund[0], closes: [[at('2024-02-05') / 1000, 60]] }, fund[1]])[0]).toBeCloseTo(30);
    expect(one('pe', [{ ...fund[0], weight: 0.4, closes: [[at('2024-02-05') / 1000, 60]] }, { ...fund[1], weight: 0.6 }])[0]).toBeNull();
  });
});

describe('eToro’s dated futures', () => {
  it('asks about the coming months of a ticker, and finds the nearest', () => {
    expect(futuresOf('NATGAS', at('2026-12-21')).slice(0, 2)).toEqual(['NatGas.DEC26', 'NatGas.JAN27']);
    expect(futuresOf('NatGas.FEB27', at('2026-12-21'))).toEqual(['NatGas.FEB27']);
    expect(futuresOf('AAPL', at('2026-12-21'))).toEqual([]);
    const list = [{ symbol: 'B', expires: '2027-02-01T00:00:00Z' }, { symbol: 'A', expires: '2026-12-28T21:00:00Z' }, { symbol: 'old', expires: '2026-11-28T00:00:00Z' }];
    expect(nearestExpiry(list, at('2026-12-21'))?.symbol).toBe('A');
  });
});

describe('a new bars pattern', () => {
  const bars = [[1, 1.1, 0.9, 1.05], [1.05, 1.3, 1, 1.2]];
  const style = defaultStyle('bars');
  it('has the copied bars’ own height, not a flat line', () => {
    const points = barsPlaced({ time: 0, price: 100 }, { time: 60, price: 100 }, bars, style);
    expect(points[1].price).toBeCloseTo(120);
    expect(barsScale({ bars, style, points }).k).toBeCloseTo(1);
  });
  it('shows one that was saved flat with its height', () => {
    expect(barsScale({ bars, style, points: [{ time: 0, price: 100 }, { time: 60, price: 100 }] }).k).toBe(1);
  });
});

describe('stretching the axis of a compared ticker', () => {
  it('widens a log range about its middle, and dragging down squeezes', () => {
    const wide = stretchRange({ minValue: 50, maxValue: 200 }, 2);
    expect([wide.minValue, wide.maxValue]).toEqual([25, 400]);
    expect(draggedFactor(1, 100, 200, 400)).toBeGreaterThan(1);
    expect(draggedFactor(1, 200, 100, 400)).toBeLessThan(1);
    expect(draggedFactor(3, 100, 100, 400)).toBe(3);
  });
});
