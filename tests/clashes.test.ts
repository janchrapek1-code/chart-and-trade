import { afterEach, describe, expect, it } from 'vitest';
import { BrokerError } from '../server/broker';
import { Clashes, decide, STEP } from '../server/clashes';
import { Store } from '../server/store';
import { assetOf, learnAssets, sessionLabel, variantNames } from '../shared/assets';
import type { SearchResult } from '../shared/types';

afterEach(() => { learnAssets({}); });
const make = (id: number, symbol: string, name: string, type = 'Stocks', market: SearchResult['market'] = 'us'): SearchResult => ({ id, symbol, name, type, market });
const variant = make(900, 'QQZ.RTH', 'Quartz Inc', 'Stocks', 'stock');
const coin = make(100900, 'QQZ', 'Quazar', 'Crypto', 'always');
const share = make(901, 'QQZ.US', 'Quartz Inc');

describe('which asset a listing belongs to', () => {
  it('is the share, not a coin with its letters', () => {
    expect(decide(variant, [coin, share])).toEqual({ asset: 'QQZ.US', id: 901 });
  });
  it('is never another type, or a share from elsewhere for RTH', () => {
    expect(decide(variant, [make(5, 'QQZ', 'Quartz', 'Commodity', 'always'), make(6, 'QQZ.US', 'Quartz', 'Stocks', 'stock')]).unclear).toBe(true);
  });
  it('is the one of two with the same name, and none if that is not certain', () => {
    expect(decide(variant, [make(7, 'QQZ', 'Queen City Zinc'), share]).asset).toBe('QQZ.US');
    expect(decide(variant, [make(7, 'QQZ', 'Quartz Corp'), share])).toEqual({ asset: 'QQZ.RTH', id: 0, unclear: true });
  });
  it('stays once it was clear, also when the share gets another ticker or is delisted', () => {
    const twin = make(7, 'QQZ', 'Quartz Corp');
    expect(decide(variant, [twin, share], { asset: 'QQZ.US', id: 901 }).asset).toBe('QQZ.US');
    expect(decide(variant, [coin, share], { asset: 'QQZ', id: 901 }).asset).toBe('QQZ.US');
    expect(decide(variant, [coin], { asset: 'QQZ.US', id: 901 }).asset).toBe('QQZ.US');
  });
  it('is as entered by hand where names can not tell', () => {
    expect(decide(make(1, 'SP.24-7', 'S&P 24/7', 'Indices', 'always'), []).asset).toBe('SPX500');
    expect(decide(make(2, 'COHR.RTH', 'Coherent'), [make(3, 'COHR', 'Coherent Corp'), make(4, 'COHR.US', 'Coherent Inc')]).asset).toBe('COHR');
  });
});

describe('the slow check', () => {
  const setup = (all: SearchResult[], pages: SearchResult[][]) => {
    const clock = { now: 1_000_000 };
    const asked: string[] = [];
    const fail = { status: 0 };
    const broker = {
      listedPage: async (token: string) => {
        asked.push(`page ${token}`);
        if (fail.status) throw new BrokerError('no', fail.status);
        const at = Number(token || 0);
        return { items: pages[at], next: at + 1 < pages.length ? String(at + 1) : null };
      },
      listed: async (symbols: string[]) => {
        asked.push(symbols.join());
        if (fail.status) throw new BrokerError('no', fail.status);
        return all.filter((i) => symbols.includes(i.symbol.toUpperCase()));
      },
    };
    const store = new Store(':memory:');
    let changes = 0;
    const open = () => new Clashes(store, broker as any, { now: () => clock.now, changed: () => { changes++; } });
    return { clock, asked, fail, store, open, changes: () => changes };
  };

  it('makes one request each 20 minutes, goes on after a restart and maps a new clash', async () => {
    const { clock, asked, open, changes } = setup([variant, coin, share], [[coin], [variant, share]]);
    let check = open();
    await check.step();
    await check.step();
    expect(asked).toEqual(['page ']);
    check = open();
    await check.step();
    expect(asked).toHaveLength(1);
    clock.now += STEP;
    await check.step();
    expect(asked[1]).toBe('page 1');
    expect(assetOf('QQZ.RTH')).toBe('QQZ');
    clock.now += STEP;
    await check.step();
    expect(asked[2]).toBe('QQZ.RTH,QQZ,QQZ.US');
    expect([assetOf('QQZ.RTH'), sessionLabel('QQZ.RTH'), changes()]).toEqual(['QQZ.US', 'RTH', 1]);
    expect(variantNames('QQZ.US')).toContain('QQZ.RTH');
    expect(variantNames('QQZ')).not.toContain('QQZ.RTH');
    learnAssets({});
    expect(open().assets).toEqual({ 'QQZ.RTH': 'QQZ.US' });
    expect(assetOf('QQZ.RTH')).toBe('QQZ.US');
  });
  it('looks up one in the account without waiting, once, and tells of an unclear one once', async () => {
    const { asked, open, store, clock } = setup([variant, share, make(7, 'QQZ', 'Quartz Corp')], [[]]);
    const check = open();
    await check.step();
    check.seen(['QQZ.RTH', 'AAPL']);
    await check.step();
    check.seen(['QQZ.RTH']);
    await check.step();
    expect(asked).toEqual(['page ', 'QQZ.RTH,QQZ,QQZ.US']);
    expect([assetOf('QQZ.RTH'), sessionLabel('QQZ.RTH')]).toEqual(['QQZ.RTH', null]);
    clock.now += STEP;
    await check.step();
    expect(store.corporateEvents()).toMatchObject([{ id: 'listing:900', kind: 'listing', symbol: 'QQZ.RTH' }]);
  });
  it('waits after a refusal, keeps its place, and begins again if eToro refuses the place', async () => {
    const { asked, fail, open, clock } = setup([], [[], [], []]);
    const check = open();
    await check.step();
    fail.status = 429;
    clock.now += STEP;
    await check.step();
    await check.step();
    clock.now += STEP;
    fail.status = 400;
    await check.step();
    fail.status = 0;
    clock.now += STEP;
    await check.step();
    expect(asked).toEqual(['page ', 'page 1', 'page 1', 'page ']);
  });
});
