import { describe, expect, it } from 'vitest';
import { byTime, inUsd, transferTotals, type Transfer } from '../shared/transfers';

const t = (extra: Partial<Transfer>): Transfer => ({ id: 'a', time: '2025-01-01', kind: 'deposit', amount: 100, currency: 'USD', source: 'manual', ...extra });

describe('transfers', () => {
  it('converts with the entered rate first, then eToro\'s', () => {
    expect(inUsd(t({}), null).usd).toBe(100);
    expect(inUsd(t({ currency: 'PLN' }), 0.25).usd).toBe(25);
    expect(inUsd(t({ currency: 'PLN', rate: 0.3 }), 0.25)).toMatchObject({ usd: 30, usedRate: 0.3 });
    expect(inUsd(t({ currency: 'PLN' }), null).usd).toBeNull();
  });

  it('sums deposits and withdrawals, leaving out those without a rate', () => {
    const list = [inUsd(t({ amount: 500 }), null), inUsd(t({ kind: 'withdrawal', amount: 120 }), null), inUsd(t({ currency: 'PLN' }), null)];
    expect(transferTotals(list)).toEqual({ deposited: 500, withdrawn: 120, net: 380, unknown: 1 });
  });

  it('lists the newest first', () => {
    const list = [t({ id: 'b', time: '2024-05-01' }), t({ id: 'c', time: '2025-02-01T10:00:00Z', source: 'etoro-money' }), t({ id: 'a', time: '2025-02-01' })];
    expect(list.sort(byTime).map((x) => x.id)).toEqual(['c', 'a', 'b']);
  });
});
