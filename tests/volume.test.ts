import { describe, expect, it } from 'vitest';
import { pairsOf, volumePerBar, VolumeSource, type CoinVolume } from '../components/cryptoVolume';
import { anchoredVwap } from '../shared/drawings';
import { isCoin } from '../shared/decimals';

const DAY = 86400;
const NOW = Date.UTC(2026, 11, 15, 12) / 1000;
const TODAY = NOW - DAY / 2;

/** Binance with `days` of bars (a million coins for $10 each, BTC for 50000 USDT and 1 of it), and the others with one pair or none */
function fake(o: { binance?: [string, number]; gate?: [string, number]; days?: number; down?: boolean; cross?: boolean }) {
  const asked: string[] = [];
  const get = async (url: string): Promise<any> => {
    asked.push(url);
    const u = new URL(url);
    if (o.down && u.hostname.includes('binance')) throw new Error('down');
    if (u.hostname.includes('okx')) return { data: [] };
    if (u.hostname.includes('bybit')) return { result: { list: [] } };
    if (u.pathname.endsWith('/ticker/price')) return o.binance ? [{ symbol: o.binance[0], price: String(o.binance[1]) }] : [];
    if (u.pathname.endsWith('/tickers')) return o.gate ? [{ currency_pair: o.gate[0], last: String(o.gate[1]) }] : [];
    const times = Array.from({ length: o.days ?? 10 }, (_, i) => TODAY - ((o.days ?? 10) - 1 - i) * DAY);
    if (u.pathname.endsWith('/klines')) {
      const end = u.searchParams.get('endTime');
      const [coins, money] = !o.cross ? ['1000000', '10000000'] : u.searchParams.get('symbol') === 'BTCUSDT' ? ['2', '100000'] : ['300', '9'];
      return times.filter((t) => !end || t * 1000 <= +end).slice(-1000).map((t) => [t * 1000, '', '', '', '', coins, 0, money]);
    }
    return times.map((t) => [String(t), '500', '', '', '', '', '5']);
  };
  return { asked, source: new VolumeSource(get, () => NOW * 1000) };
}

describe('volume of coins', () => {
  it('knows coins from other tickers', () => {
    expect(isCoin('BTC', { id: 100000, symbol: 'BTC', name: 'Bitcoin' })).toBe(true);
    expect(isCoin('GOLD', { id: 18, symbol: 'GOLD', name: 'Gold' })).toBe(false);
    expect(isCoin('LMWR.GATE')).toBe(true);
    expect(isCoin('BTC.D.CAP')).toBe(false);
  });
  it('reads pairs and coins by the million', () => {
    expect(pairsOf('SHIBxM')).toEqual([{ base: 'SHIB', quote: 'USDT', units: 1e6 }]);
    expect(pairsOf('ETHBTC')[1]).toEqual({ base: 'ETH', quote: 'BTC', units: 1 });
    expect(pairsOf('LMWR.GATE')[0].base).toBe('LMWR');
  });
  it('takes the biggest exchange that has the coin', async () => {
    const { source, asked } = fake({ binance: ['BTCUSDT', 100], gate: ['BTC_USDT', 100] });
    expect((await source.load('BTC', 'OneDay', 101, TODAY - 5 * DAY))?.exchange).toBe('Binance');
    expect(asked.some((u) => u.includes('gate'))).toBe(false);
  });
  it('goes on to the next if the letters are of another coin', async () => {
    const { source } = fake({ binance: ['MUSDT', 9], gate: ['M_USDT', 1.01] });
    expect((await source.load('M', 'OneDay', 1, TODAY - 5 * DAY))?.exchange).toBe('Gate');
    expect(await source.load('M', 'OneDay', 5, TODAY - 5 * DAY)).toBeNull();
  });
  it('counts in dollars, also coins by the million', async () => {
    expect((await fake({ binance: ['SHIBUSDT', 0.00001] }).source.load('SHIBxM', 'OneDay', 10, TODAY - 5 * DAY))?.rows[0][1]).toBe(10_000_000);
    expect((await fake({ gate: ['M_USDT', 1] }).source.load('M', 'OneDay', 1, TODAY - 5 * DAY))?.rows[0][1]).toBe(500);
  });
  it('converts what another coin paid for', async () => {
    const { source, asked } = fake({ binance: ['ETHBTC', 0.03], cross: true, days: 1500 });
    const v = (await source.load('ETHBTC', 'OneDay', 0.03, TODAY - 1400 * DAY))!;
    expect([v.rows.length, v.rows[0][1], v.rows[0][2], v.rows.at(-1)![1]]).toEqual([1500, 450_000, 300, 450_000]);
    expect(asked.filter((u) => u.includes('symbol=BTCUSDT'))).toHaveLength(2);
  });
  it('says so if one did not answer and no other has it', async () => {
    await expect(fake({ down: true }).source.load('BTC', 'OneDay', 100, 0)).rejects.toThrow('down');
  });
  it('reads back as far as the chart, and later only what is missing', async () => {
    const { source, asked } = fake({ binance: ['BTCUSDT', 100], days: 3500 });
    const v = (await source.load('BTC', 'OneWeek', 100, TODAY - 1500 * DAY))!;
    expect(v.rows).toHaveLength(2000);
    asked.length = 0;
    const same = (await source.load('BTC', 'OneWeek', 100, TODAY - 1500 * DAY, v))!;
    expect([same.rows.length, asked.length]).toEqual([2000, 1]);
    const older = (await source.load('BTC', 'OneWeek', 100, TODAY - 9000 * DAY, same))!;
    expect([older.rows.length, older.first]).toEqual([3500, true]);
    expect(new Set(older.rows.map((r) => r[0])).size).toBe(3500);
  });
  it('puts exchange days into weeks that begin on Sunday evening', () => {
    const monday = Date.UTC(2026, 11, 7) / 1000;
    const bar = (time: number) => ({ time, open: 1, high: 1, low: 1, close: 1 });
    const bars = [bar(monday - 7200), bar(monday + 7 * DAY - 7200)];
    const rows = Array.from({ length: 10 }, (_, i): [number, number, number] => [monday + (i - 1) * DAY, 1, 2]);
    const volume: CoinVolume = { exchange: 'Binance', base: 'BTC', quote: 'USDT', size: '1d', first: true, rows };
    expect(volumePerBar(bars, 'OneWeek', volume)).toEqual([7, 2]);
    expect(volumePerBar(bars, 'OneWeek', volume, 'coins')).toEqual([14, 4]);
  });
  it('weights VWAP by it, from the first bar that has some', () => {
    const bars = [5, 10, 20, 30].map((p, i) => ({ time: i, open: p, high: p, low: p, close: p, volume: 999 }));
    expect(anchoredVwap(bars, 2, { values: [null, 1, 1, 3] }).values).toEqual([20, 27.5]);
    expect(anchoredVwap(bars, 0, { values: [null, 1, 3, 0] })).toMatchObject({ first: 1, values: [10, 17.5, 17.5] });
    // None yet: equal, and never the bars' own, which can be another unit
    expect(anchoredVwap(bars, 1, { values: [], waiting: true })).toMatchObject({ first: 1, values: [10, 15, 20], hasVolume: false });
    expect(anchoredVwap(bars, 2).values).toEqual([20, 25]);
  });
});
