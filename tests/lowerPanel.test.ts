import { describe, expect, it } from 'vitest';
import { dollars, formatPrice, quantity, signed, tablePrice, trimmed, watchPrice, wholePrice } from '../components/numbers';
import { arrange, compare, nextSort, type Col } from '../components/tableColumns';
import { assetKind } from '../shared/assetKinds';
import { priceText } from '../shared/decimals';
import { decimalsOf } from '../shared/geometry';
import { openedIn, periodName, periodStart } from '../shared/positions';
import type { ClosedPosition } from '../shared/types';

describe('numbers that are not prices', () => {
  it('have no decimals from 100, one from 10 and two below', () => {
    expect([quantity(123.456), quantity(45.678), quantity(3.14159), quantity(9.999)]).toEqual(['123', '45.7', '3.14', '10.0']);
    expect(quantity(0.0012345)).toBe('0.0012');
    expect(quantity(0)).toBe('0.00');
    expect([dollars(-1234.5), dollars(49.97)]).toEqual(['\u2212$1,235', '$50.0']);
    expect([signed(12.34, '%'), signed(-0.5, '$')]).toEqual(['+12.3%', '\u2212$0.50']);
  });
  it('and names are cut to 20 characters', () => {
    expect(trimmed('Apple')).toBe('Apple');
    expect(trimmed('Taiwan Semiconductor Manufacturing')).toHaveLength(20);
  });
});

describe('tiny prices', () => {
  it('are written as the digits after the zeros, never as zero', () => {
    for (const [n, text] of [[0.000834, '\u2026834'], [0.00000284, '\u2026284'], [0.000000012, '\u202612'], [0.0000000234, '\u2026234']] as const) {
      expect([tablePrice(n, 4), formatPrice(n), watchPrice(n, 4), priceText(n)]).toEqual([text, text, text, text]);
    }
    expect([priceText(-0.0000000234), priceText(0.001), priceText(12.5)]).toEqual(['-\u2026234', '0.001', '12.5']);
    expect(wholePrice(0.0000000234, 4)).toBe('0.0000000234');
    expect([decimalsOf([0.000000284]), decimalsOf([0.0000000234]), decimalsOf([12.5])]).toEqual([9, 10, 2]);
  });
});

describe('periods of the lower panel', () => {
  const now = new Date(2026, 11, 21, 12).getTime();
  it('reach years back or start on a chosen day', () => {
    expect(periodStart('2y', now)).toBe(new Date(2024, 11, 21, 12).getTime());
    expect(periodStart('from:2025-03-01', now)).toBe(new Date(2025, 2, 1).getTime());
    expect(periodStart('from:0002-03-01', now)).toBeNull();
    expect(periodName('from:2025-03-01')).toBe('Since 1 Mar 2025');
  });
  it('filter closed positions by when they were opened', () => {
    const list = [{ opened: '2024-01-01T00:00:00Z' }, { opened: '2026-06-01T00:00:00Z' }] as ClosedPosition[];
    expect(openedIn(list, '1y', now)).toEqual([list[1]]);
    expect(openedIn(list, 'all', now)).toEqual(list);
  });
});

describe('asset type filters', () => {
  it('follow eToro\u2019s types, and of outside tickers only coins and Warsaw shares are told apart', () => {
    expect([assetKind('AAPL', 'Stocks'), assetKind('SMH', 'ETF'), assetKind('EURUSD', 'Forex'), assetKind('GOLD', 'Commodity'), assetKind('SPX500', 'Indices'), assetKind('BTC', 'Crypto')])
      .toEqual(['Stocks', 'ETFs', 'Currencies', 'Commodities', 'Indices', 'Crypto']);
    expect([assetKind('PKO.WA'), assetKind('BTC3X'), assetKind('VIX.YF'), assetKind('XYZ', '')]).toEqual(['Stocks', 'Crypto', null, null]);
  });
});

describe('table columns', () => {
  type Row = { name: string; n: number | null };
  const columns: Col<Row>[] = [
    { key: 'name', name: 'Name', ascFirst: true, value: (r) => r.name, cell: () => null },
    { key: 'n', name: 'N', value: (r) => r.n, cell: () => null },
  ];
  const rows: Row[] = [{ name: 'b', n: 1 }, { name: 'a', n: null }, { name: 'c', n: 5 }];
  const sorted = (key: string, down: boolean) => [...rows].sort(compare(columns, { key, down })).map((r) => r.name);

  it('sort names from A and numbers from the largest at the first click, empty ones last', () => {
    expect(nextSort(null, columns[0])).toEqual({ key: 'name', down: false });
    expect(nextSort(null, columns[1])).toEqual({ key: 'n', down: true });
    expect(nextSort({ key: 'n', down: false }, columns[1])).toBeNull();
    expect(sorted('n', true)).toEqual(['c', 'b', 'a']);
    expect(sorted('n', false)).toEqual(['b', 'c', 'a']);
    expect(sorted('name', false)).toEqual(['a', 'b', 'c']);
  });
  it('keep the saved order, with a new column after its default neighbour', () => {
    expect(arrange(['c', 'a', 'gone'], ['a', 'b', 'c'])).toEqual(['c', 'a', 'b']);
    expect(arrange([], ['a', 'b', 'c'])).toEqual(['a', 'b', 'c']);
  });
});
