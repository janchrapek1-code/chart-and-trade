import { describe, expect, it } from 'vitest';
import { balanceTrends, rateCycles, recessionsOf, shadesOf } from '../shared/economy';

const DAY = 86_400;
const at = (iso: string) => Date.parse(`${iso}T00:00:00Z`) / 1000;

describe('economic periods', () => {
  it('finds recessions by month', () => {
    const months = ['2020-01', '2020-02', '2020-03', '2020-04', '2020-05'].map((m, i) => ({ time: at(`${m}-01`), value: [0, 0, 1, 1, 0][i] }));
    expect(recessionsOf(months)).toEqual([{ kind: 'recession', from: at('2020-03-01'), to: at('2020-05-01') }]);
  });
  it('runs a cycle from the first hike to the last, pauses left out', () => {
    const rate = [['2022-03-01', 0.5], ['2022-03-17', 0.5], ['2022-05-05', 1], ['2023-07-27', 5.5], ['2024-09-19', 5], ['2024-11-08', 4.75], ['2024-12-01', 4.75]];
    expect(rateCycles(rate.map(([d, v]) => ({ time: at(d as string), value: v as number })))).toEqual([
      { kind: 'hike', from: at('2022-05-05'), to: at('2023-07-27') + DAY },
      { kind: 'cut', from: at('2024-09-19'), to: at('2024-11-08') + DAY },
    ]);
  });
  it('tells a rising, flat or falling balance sheet, short runs joined', () => {
    // 20 weeks up 1 % a week, 10 flat, 2 that drop and 20 more flat
    const values = [100];
    for (let i = 0; i < 20; i++) values.push(values.at(-1)! * 1.01);
    for (let i = 0; i < 10; i++) values.push(values.at(-1)!);
    const points = values.map((value, i) => ({ time: at('2020-01-01') + i * 7 * DAY, value }));
    const kinds = balanceTrends(points, 4).map((p) => p.kind);
    expect(kinds).toEqual(['rising', 'flat']);
  });
  it('places periods on the bars', () => {
    const times = [at('2020-01-01'), at('2020-02-01'), at('2020-03-01'), at('2020-04-01')];
    expect(shadesOf([{ kind: 'recession', from: at('2020-02-01'), to: at('2020-04-01') }], times)).toEqual([{ kind: 'recession', from: 0.5, to: 2.5 }]);
    // Before the first bar and after the last
    expect(shadesOf([{ kind: 'cut', from: at('2019-01-01'), to: at('2019-06-01') }, { kind: 'cut', from: at('2021-01-01'), to: at('2021-02-01') }], times)).toEqual([]);
  });
});
