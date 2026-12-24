import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { NbpRates, rateBefore, warsawDay } from '../server/nbp';
import { taxWorkbook } from '../server/tax';
import { workbook } from '../server/xlsx';
import { mergeTransfers, parseStatement, statementNumber, transfersOf } from '../shared/statement';
import type { Transfer } from '../shared/transfers';
import type { ClosedPosition } from '../shared/types';

function unzip(zip: Buffer): Record<string, string> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const files: Record<string, string> = {};
  for (let i = 0; i < count; i++) {
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const extra = zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString('utf8');
    const local = zip.readUInt32LE(at + 42);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    files[name] = inflateRawSync(zip.subarray(start, start + size)).toString('utf8');
    at += 46 + nameLength + extra;
  }
  return files;
}

const position = (id: string, opened: string, closed: string): ClosedPosition => ({
  positionId: id, symbol: 'AAPL', side: 'buy', leverage: 1, units: 1, amount: 100, openRate: 1, closeRate: 1, opened, closed, profit: 10, fees: null,
});

describe('tax information', () => {
  const rates: [string, [number, string]][] = [['2024-12-30', [4.1, 'a']], ['2024-12-31', [4.2, 'b']], ['2025-01-02', [4.3, 'c']], ['2025-01-03', [4.4, 'd']]];

  it('takes the rate of the last business day before the day', () => {
    expect(rateBefore(rates, '2025-01-02')?.rate).toBe(4.2);
    expect(rateBefore(rates, '2025-01-01')?.rate).toBe(4.2);
    expect(rateBefore(rates, '2025-01-04')?.table).toBe('d');
    expect(rateBefore(rates, '2024-12-30')).toBeNull();
  });

  it('counts days in Poland', () => {
    expect(warsawDay('2024-12-31T23:30:00Z')).toBe('2025-01-01');
    expect(warsawDay('2025-07-01T21:59:00Z')).toBe('2025-07-01');
  });

  it('reads NBP in spans of at most 93 days and keeps what it read', async () => {
    const asked: string[] = [];
    const fetcher = (async (url: string) => {
      asked.push(url);
      const [, from] = /usd\/(\d{4}-\d{2}-\d{2})\//.exec(url)!;
      return new Response(JSON.stringify({ rates: [{ no: 'x', effectiveDate: from, mid: 4 }] }), { status: 200 });
    }) as typeof fetch;
    const kept = new Map<string, string>();
    const store = { setting: (k: string) => kept.get(k), saveSetting: (k: string, v: string) => { kept.set(k, v); } };
    const nbp = new NbpRates(store as never, fetcher);
    const found = await nbp.between('2024-01-01', '2024-12-31');
    expect(asked).toHaveLength(5);
    for (const url of asked) {
      const [, a, b] = /usd\/(\S+?)\/(\S+?)\//.exec(url)!;
      expect((Date.parse(b) - Date.parse(a)) / 86_400_000).toBeLessThan(93);
    }
    expect(found.get('2024-01-01')?.[0]).toBe(4);
    await nbp.between('2024-03-01', '2024-06-30');
    expect(asked).toHaveLength(5);
  });

  it('lists the positions closed in the year with their rates, and the orange results', () => {
    const files = unzip(taxWorkbook({
      year: 2025, mode: 'real', transfers: [], rates: new Map(rates), at: new Date('2026-01-05T00:00:00Z'),
      positions: [position('in', '2024-12-31T10:00:00Z', '2025-01-03T10:00:00Z'), position('before', '2024-12-30T10:00:00Z', '2024-12-31T10:00:00Z'), position('new year', '2025-01-02T10:00:00Z', '2024-12-31T23:30:00Z')],
    }));
    const sheet = files['xl/worksheets/sheet2.xml'];
    expect(sheet).toContain('>in<');
    expect(sheet).toContain('>new year<');
    expect(sheet).not.toContain('>before<');
    // Opened on 31 Dec: the rate of 30 Dec; closed on 3 Jan: that of 2 Jan
    expect(sheet).toContain('<v>4.1</v>');
    expect(sheet).toContain('<v>4.3</v>');
    const summary = files['xl/worksheets/sheet1.xml'];
    expect(summary).toContain('Tax deductible expenses');
    expect(summary).toContain('Show tax on this income paid abroad');
    expect(files['xl/styles.xml']).toContain('FFF79646');
  });

  it('reads eToro\'s account statement and fills the summary, the dividends and the check of method 2', async () => {
    const lines: [string, number][] = [['Beginning Realized Equity', 1000], ['Deposits', 100], ['Refunds', 5], ['Profit or Loss (Closed positions only)', -20],
      ['Overnight Fees', -10], ['Deposit/Withdrawal FX Conversion Fee', -1], ['Ending Realized Equity', 1070]];
    const file = workbook([
      { name: 'Account Summary', rows: [['Details'], ['Currency', 'USD'], ['Start Date', '01/01/2025 00:00:00'], ['End Date', '31/12/2025 23:59:59'], [],
        ['Account Summary (USD)', 'Total (USD)'], ...lines, ['Values shown in brackets indicate negative amounts']] },
      { name: 'Dividends', rows: [['Date of Payment', 'Instrument Name', 'Net Dividend Received (USD)', 'Withholding Tax Amount (USD)'], ['02/01/2025', 'A & B', 0.85, 0.15], ['03/01/2025', 'C', '1.70', '0.30']] },
    ]);
    const statement = await parseStatement(new Uint8Array(file), new Date('2026-01-05T00:00:00Z'));
    expect(statement).toMatchObject({ from: '2025-01-01', to: '2025-12-31', year: 2025, lines });
    expect(statement.dividends).toEqual([{ day: '2025-01-02', instrument: 'A & B', net: 0.85, withheld: 0.15 }, { day: '2025-01-03', instrument: 'C', net: 1.7, withheld: 0.3 }]);
    expect(statementNumber('(12.30)')).toBe(-12.3);
    expect(statementNumber('1,234.5')).toBe(1234.5);
    await expect(parseStatement(new Uint8Array(workbook([{ name: 'Other', rows: [['x']] }])))).rejects.toThrow('Account Summary');

    const files = unzip(taxWorkbook({ year: 2025, mode: 'real', transfers: [], rates: new Map(rates), statement, at: new Date('2026-01-05T00:00:00Z'), positions: [] }));
    const summary = files['xl/worksheets/sheet1.xml'];
    expect(summary).toContain('Total P/L, method 2');
    expect(summary).toContain('<v>1070</v>');
    // Dividends: paid on 2 Jan → rate of 31 Dec; 3 Jan → 2 Jan
    const dividends = files['xl/worksheets/sheet3.xml'];
    expect(dividends).toContain('<v>4.2</v>');
    expect(dividends).toContain('<v>4.3</v>');
    expect(files['xl/workbook.xml']).toContain('name="Dividends"');
  });

  it('takes deposits and withdrawals from the account activity and merges them once', () => {
    const rows = [['Date', 'Type', 'Details', 'Amount', 'Units / Contracts', 'Realized Equity Change'],
      ['04/04/2025 19:07:29', 'Deposit', '1970.00 PLN CreditCard', 499.15, '-', 499.15],
      ['04/04/2025 19:07:29', 'Deposit Conversion Fee', '-', -5.24, '-', 0],
      ['01/01/2025 23:34:02', 'Overnight fee', 'Daily', -0.02, '-', -0.02],
      ['05/05/2025 10:00:00', 'Withdraw Request', '-', -200, '-', -200],
      ['06/05/2025 10:00:00', 'Withdraw Request', '-', -50, '-', -50],
      ['07/05/2025 10:00:00', 'Withdraw Request Cancelled', '-', 50, '-', 50],
      ['09/12/2025 18:38:12', 'Transfer: EUR > USD', 'EUR', 106.46, '-', 106.46]];
    const found = transfersOf(rows);
    expect(found).toEqual([
      { time: '2025-04-04T19:07:29.000Z', kind: 'deposit', usd: 499.15, amount: 1970, currency: 'PLN', method: 'CreditCard', fee: 5.24 },
      { time: '2025-05-05T10:00:00.000Z', kind: 'withdrawal', usd: 200, amount: 200, currency: 'USD', method: '' },
      { time: '2025-12-09T18:38:12.000Z', kind: 'deposit', usd: 106.46, amount: 106.46, currency: 'USD', method: 'eToro Money', money: true },
    ]);
    const money = [{ id: 'm', time: '2025-12-09T18:38:11.58Z', kind: 'deposit' as const, amount: 92.15, currency: 'EUR', source: 'etoro-money' as const }];
    const typed = { id: 't', time: '2025-05-05', kind: 'withdrawal' as const, amount: 200, currency: 'USD', source: 'manual' as const };
    const merged = mergeTransfers([typed], money, found);
    expect(merged.add).toHaveLength(1);
    // The typed withdrawal has the statement's day and amount: left as it is
    expect(merged.corrected).toEqual([]);
    expect(merged.add[0]).toMatchObject({ kind: 'deposit', amount: 1970, currency: 'PLN', note: 'From the account statement: CreditCard, conversion fee $5.24' });
    expect(merged.add[0].amount * merged.add[0].rate!).toBeCloseTo(499.15, 6);
    expect(merged.already).toBe(1);
    expect(merged.moneyRates.m * 92.15).toBeCloseTo(106.46, 6);
    // Imported again: nothing new
    expect(mergeTransfers([typed, ...merged.add], money, found)).toMatchObject({ add: [], corrected: [], already: 2 });
    // $500 typed for the 1970 PLN that brought $499.15, and 1970 PLN without a rate: the statement's figures replace them, notes kept
    const roughly = { id: 'r', time: '2025-04-04', kind: 'deposit' as const, amount: 500, currency: 'USD', note: 'card', source: 'manual' as const };
    const noRate = { id: 'p', time: '2025-04-05', kind: 'deposit' as const, amount: 1970, currency: 'PLN', source: 'manual' as const };
    for (const k of [roughly, noRate] as Transfer[]) {
      const fixed = mergeTransfers([k], money, found.slice(0, 1));
      expect(fixed.add).toEqual([]);
      expect(fixed.corrected).toHaveLength(1);
      expect(fixed.corrected[0]).toMatchObject({ id: k.id, time: '2025-04-04T19:07:29.000Z', amount: 1970, currency: 'PLN', note: k.note ?? 'From the account statement: CreditCard, conversion fee $5.24' });
      expect(fixed.corrected[0].amount * fixed.corrected[0].rate!).toBeCloseTo(499.15, 6);
    }
    // One typed entry matches one transfer only
    const twice = [found[0], { ...found[0], time: '2025-04-04T20:00:00.000Z' }];
    expect(mergeTransfers([roughly], [], twice)).toMatchObject({ add: [{ time: '2025-04-04T20:00:00.000Z' }], corrected: [{ id: 'r' }] });
  });
});
