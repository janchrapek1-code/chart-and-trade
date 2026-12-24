import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../server/app';
import { EtoroBroker } from '../server/etoro';
import { exportWorkbook, inDollars } from '../server/export';
import { SimBroker } from '../server/sim';
import { Store } from '../server/store';
import { workbook } from '../server/xlsx';
import { History } from '../server/history';
import { closeCause } from '../shared/positions';
import type { ClosedPosition } from '../shared/types';

/** The files in a zip archive, read from its central directory */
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

const position = (positionId: string, symbol: string, closed: string, profit: number, fees: number | null): ClosedPosition => ({
  positionId, symbol, side: 'buy', leverage: 1, units: 2, amount: 100, openRate: 50, closeRate: 51, opened: '2024-01-02T10:00:00Z', closed, profit, fees,
});

describe('why a position closed', () => {
  const p = (extra: Partial<ClosedPosition>): ClosedPosition => ({ ...position('1', 'X', '2026-01-05T12:00:00Z', 1, null), ...extra });

  it('at the stop loss or take profit when the close price reached it, also a little off or past it', () => {
    expect(closeCause(p({ side: 'buy', stopLoss: 50, closeRate: 49.5 }))).toBe('stopLoss');
    expect(closeCause(p({ side: 'buy', stopLoss: 50, closeRate: 50.2 }))).toBe('stopLoss');
    expect(closeCause(p({ side: 'sellShort', stopLoss: 50, closeRate: 50.4 }))).toBe('stopLoss');
    expect(closeCause(p({ side: 'buy', stopLoss: 40, takeProfit: 60, closeRate: 60.1 }))).toBe('takeProfit');
    expect(closeCause(p({ side: 'sellShort', takeProfit: 40, closeRate: 40.1 }))).toBe('takeProfit');
    expect(closeCause(p({ side: 'buy', stopLoss: 40, takeProfit: 60, closeRate: 51 }))).toBe('other');
  });

  it('probably at expiry for an expiring future closed otherwise at the times eToro closes them', () => {
    const future = { symbol: 'POWER.FUT', name: 'German Power (Expiring Future)', stopLoss: 40, closeRate: 51 };
    expect(closeCause(p({ ...future, closed: '2026-11-25T10:03:06Z' }))).toBe('expiry');
    expect(closeCause(p({ ...future, closed: '2026-10-28T15:05:00Z' }))).toBe('expiry');
    expect(closeCause(p({ ...future, closed: '2026-11-25T12:03:06Z' }))).toBe('other');
    expect(closeCause(p({ symbol: 'GOLD', name: 'Gold (Non Expiry)', closed: '2026-11-25T10:03:06Z' }))).toBe('other');
  });

  it('reads the levels from the history without the placeholders eToro sends for none', async () => {
    const fetcher = (async (url: string) => new Response(JSON.stringify(url.includes('history')
      ? [{ positionId: 1, instrumentId: 1, isBuy: true, leverage: 1, units: 1, investment: 50, openRate: 67.74, closeRate: 73.6, openTimestamp: '2026-02-06T19:43:30Z', closeTimestamp: '2026-12-11T15:51:51Z', netProfit: 4.33, orderId: 5, fees: 0, stopLossRate: 0.0001, takeProfitRate: 73.5 }]
      : { results: [{ instrumentId: 1, symbol: 'X', displayName: 'X' }] }), { status: 200 })) as unknown as typeof fetch;
    const [closed] = await new EtoroBroker('app-key', 'user-key', fetcher, 1000, 'real').history('2026-12-01');
    expect(closed.stopLoss).toBeUndefined();
    expect(closed.takeProfit).toBe(73.5);
    expect(closeCause(closed)).toBe('takeProfit');
  });

  it('downloads the whole history once more for positions saved without their levels', async () => {
    const asked: (string | undefined)[] = [];
    const broker = { history: async (since?: string) => { asked.push(since); return [position('1', 'X', '2026-03-10T10:00:00Z', 1, 0.1)]; } } as unknown as SimBroker;
    const store = new Store(':memory:');
    store.saveClosedPositions([position('1', 'X', '2026-03-10T10:00:00Z', 1, 0.1)]);
    await new History(broker, store, 0).list();
    await new History(broker, store, 0).list();
    expect(asked).toEqual([undefined, '2026-03-07']);
  });
});

describe('Excel export', () => {
  it('writes a workbook that Excel calculates when it opens it, with text made safe', () => {
    const files = unzip(workbook([{ name: 'A & B', rows: [['x < y', 1.5, new Date('1900-03-01T00:00:00Z'), { formula: 'SUM(B1:B1)' }]], freeze: { rows: 1, columns: 0 }, filter: 'A1:D1' }]));
    expect(Object.keys(files)).toEqual(expect.arrayContaining(['[Content_Types].xml', 'xl/workbook.xml', 'xl/styles.xml', 'xl/worksheets/sheet1.xml']));
    expect(files['xl/workbook.xml']).toContain('<sheet name="A &amp; B"');
    expect(files['xl/workbook.xml']).toContain('fullCalcOnLoad="1"');
    expect(files['xl/workbook.xml']).toContain("'A &amp; B'!$A$1:$D$1");
    const sheet = files['xl/worksheets/sheet1.xml'];
    expect(sheet).toContain('<t xml:space="preserve">x &lt; y</t>');
    expect(sheet).toContain('<c r="B1"><v>1.5</v></c>');
    expect(sheet).toContain('<c r="C1"><v>61</v></c>');
    expect(sheet).toContain('<c r="D1"><f>SUM(B1:B1)</f></c>');
    expect(sheet).toContain('state="frozen"');
  });

  it('puts each table on its own sheet and sums deposits and withdrawals, also rows added later', () => {
    const files = unzip(exportWorkbook({
      mode: 'real',
      positions: [position('1', 'AAPL', '2025-03-01T10:00:00Z', 5, 0.5), position('2', 'TSLA', '2026-02-01T10:00:00Z', -3, null)],
      transfers: [{ time: '2025-01-01T09:00:00Z', kind: 'deposit', amount: 100, currency: 'EUR', source: 'eToro Money', rate: 1.1 }],
      value: 1234.5,
      at: new Date('2026-12-13T12:00:00Z'),
    }));
    expect([...files['xl/workbook.xml'].matchAll(/<sheet name="([^"]+)"/g)].map((m) => m[1]))
      .toEqual(['Summary', 'By year', 'By month', 'By symbol', 'Closed positions', 'Deposits and withdrawals']);
    const [summary, years, months, symbols, positions, transfers] = [1, 2, 3, 4, 5, 6].map((n) => files[`xl/worksheets/sheet${n}.xml`]);
    // The newest first, with the year and the net P/L as formulas
    expect(positions.indexOf('TSLA')).toBeLessThan(positions.indexOf('AAPL'));
    expect(positions).toContain('<f>L2-N(M2)</f>');
    expect(positions).toContain('<t xml:space="preserve">unknown</t>');
    expect(positions).toContain('<t xml:space="preserve">Closed by</t>');
    expect(summary).toContain("COUNTIFS('Closed positions'!$O$2:$O$3,&quot;&gt;0&quot;,'Closed positions'!$T$2:$T$3,&quot;&lt;&gt;Stop loss&quot;)");
    expect(years).toContain('<t xml:space="preserve">Win rate without stop losses and expiries (trades)</t>');
    // One deposit and 200 empty rows, all of them counted
    expect(transfers).toContain('<v>1.1</v>');
    expect(transfers).toContain('IF(C202=&quot;&quot;');
    expect(summary).toContain("SUMIFS('Deposits and withdrawals'!$F$2:$F$202,'Deposits and withdrawals'!$B$2:$B$202,&quot;Deposit&quot;)");
    expect(summary).toContain('<v>1234.5</v>');
    expect(summary).toContain("SUM('Closed positions'!$O$2:$O$3)");
    expect(years).toContain('<v>2026</v>');
    // The figures of the summary per year and per symbol
    expect(years).toContain('<t xml:space="preserve">Win rate (trades)</t>');
    expect(years).toContain('<f>IF(B2=0,0,N2/B2)</f>');
    expect(years).toContain("COUNTIFS('Closed positions'!$C$2:$C$3,$A2,'Closed positions'!$O$2:$O$3,&quot;&gt;0&quot;)");
    expect(symbols).toContain("_xlfn.MAXIFS('Closed positions'!$O$2:$O$3,'Closed positions'!$D$2:$D$3,$A2)");
    expect(years).toContain("<f>SUM('Closed positions'!$O$2:$O$3)</f>");
    expect(years).toContain("<f>MIN('Closed positions'!$AA$2:$AA$3)</f>");
    // The tickers of the best and worst positions; per symbol they would only repeat it
    expect(summary).toMatch(/INDEX\('Closed positions'!\$D\$2:\$D\$3,MATCH\(B\d+,'Closed positions'!\$AA\$2:\$AA\$3,0\)\)/);
    // A position is all trades of a ticker: counted once, overall and per year or month
    expect(positions).toContain('<f>IF(COUNTIF($D$2:D2,D2)=1,1,0)</f>');
    expect(positions).toContain('<f>IF(COUNTIFS($D$2:D3,D3,$C$2:C3,C3)=1,1,0)</f>');
    expect(summary).toContain("<f>SUM('Closed positions'!$AB$2:$AB$3)</f>");
    expect(years).toContain("SUMIFS('Closed positions'!$Y$2:$Y$3,'Closed positions'!$C$2:$C$3,$A2)");
    expect(months).toContain("SUMIFS('Closed positions'!$Z$2:$Z$3,'Closed positions'!$U$2:$U$3,$A2)");
    expect(symbols).toContain('Best trade');
    expect(years).toContain("LOOKUP(2,1/(('Closed positions'!$C$2:$C$3=$A2)*('Closed positions'!$X$2:$X$3=");
    expect(months).toContain('Ticker of the worst position');
    expect(symbols).not.toContain('Ticker of the best position');
    // Best and worst months: overall, per year from all positions, per symbol from the symbol's
    expect(positions).toContain("<f>SUMIFS('Closed positions'!$O$2:$O$3,'Closed positions'!$D$2:$D$3,D2,'Closed positions'!$U$2:$U$3,U2)</f>");
    expect(summary).toContain("_xlfn.MINIFS('Closed positions'!$U$2:$U$3,'Closed positions'!$W$2:$W$3,MAX('Closed positions'!$W$2:$W$3))");
    expect(years).toContain("_xlfn.MAXIFS('Closed positions'!$W$2:$W$3,'Closed positions'!$C$2:$C$3,$A2)");
    expect(symbols).toContain("_xlfn.MINIFS('Closed positions'!$V$2:$V$3,'Closed positions'!$D$2:$D$3,$A2)");
    expect(months).not.toContain('Best month');
    // Months as the serial number of their first day: February 2026, then March 2025
    expect(months.indexOf('<v>46054</v>')).toBeLessThan(months.indexOf('<v>45717</v>'));
    // The best result first
    expect(symbols.indexOf('AAPL')).toBeLessThan(symbols.indexOf('TSLA'));
  });

  it('sums the listings of an asset as one symbol, with the listing beside the name', () => {
    const files = unzip(exportWorkbook({
      mode: 'real', transfers: [], value: null, at: new Date('2026-12-13T12:00:00Z'),
      positions: [position('1', 'MSTR', '2026-03-01T10:00:00Z', 5, 0), { ...position('2', 'MSTR.RTH', '2026-03-02T10:00:00Z', 5, 0), name: 'MicroStrategy' }],
    }));
    expect(files['xl/worksheets/sheet4.xml']).not.toContain('MSTR.RTH');
    expect(files['xl/worksheets/sheet4.xml'].split('<t xml:space="preserve">MSTR</t>')).toHaveLength(2);
    expect(files['xl/worksheets/sheet5.xml']).toContain('MicroStrategy (RTH)');
  });

  it('keeps every range below the headers without any positions', () => {
    const files = unzip(exportWorkbook({ mode: 'demo', positions: [], transfers: [], value: null, at: new Date() }));
    expect(files['xl/worksheets/sheet1.xml']).toContain("COUNTA('Closed positions'!$Q$2:$Q$2)");
    expect(files['xl/worksheets/sheet1.xml']).toContain('no deposits for the demo account');
  });

  it("converts at the currency's close on or before the day", async () => {
    const day = (iso: string) => Date.parse(iso) / 1000;
    const broker = {
      findInstrument: async (symbol: string) => (symbol === 'EURUSD' ? { id: 1, symbol, name: 'EUR/USD' } : null),
      candles: async (_: unknown, interval: string) => (interval === 'OneDay'
        ? [{ time: day('2025-01-02'), close: 1.03 }, { time: day('2025-01-03'), close: 1.04 }]
        : [{ time: day('2024-12-23'), close: 1.05 }]),
    } as unknown as SimBroker;
    const transfer = (time: string, currency: string) => ({ time, kind: 'deposit' as const, amount: 10, currency, source: 'eToro Money' });
    const rates = await inDollars(broker, [transfer('2025-01-03T15:00:00Z', 'EUR'), transfer('2024-12-27T10:00:00Z', 'EUR'), transfer('2025-01-03T15:00:00Z', 'USD'), transfer('2025-01-03T15:00:00Z', 'GBP')],
      Date.parse('2025-01-10'));
    expect(rates.map((t) => t.rate)).toEqual([1.04, 1.05, 1, undefined]);
  });

  it("reads the real account's transfers through eToro Money, and none for the demo account", async () => {
    const urls: string[] = [];
    const fetcher = (async (url: string) => {
      urls.push(url);
      const tx = (id: string, direction: string, counterparty: string, status = 'settled') =>
        ({ id, transactionType: 'internalTransfer', direction, status, amount: '92.00', currency: 'EUR', postedAt: '2025-12-09T18:38:11.5833333Z', counterparty: { name: counterparty } });
      const body = url.includes('/balances/cash') ? { balances: [{ accountId: 'cash-1' }] }
        : url.includes('pageToken=next') ? { results: [tx('3', 'credit', 'eToro Trading Platform WDL')], pagination: { hasNext: false } }
          : { results: [tx('1', 'debit', 'eToro Trading Platform DPT'), tx('2', 'debit', 'Some shop'), tx('4', 'debit', 'eToro Trading Platform DPT', 'failed')], pagination: { hasNext: true, nextPageToken: 'next' } };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as unknown as typeof fetch;
    const real = new EtoroBroker('app-key', 'user-key', fetcher, 1000, 'real');
    expect(await real.cashTransfers()).toEqual([
      { time: '2025-12-09T18:38:11.5833333Z', kind: 'deposit', amount: 92, currency: 'EUR', source: 'eToro Money' },
      { time: '2025-12-09T18:38:11.5833333Z', kind: 'withdrawal', amount: 92, currency: 'EUR', source: 'eToro Money' },
    ]);
    expect(urls[1]).toContain('/api/v1/money/accounts/cash/cash-1/transactions?pageSize=500');
    const count = urls.length;
    expect(await new EtoroBroker('app-key', 'user-key', fetcher).cashTransfers()).toEqual([]);
    expect(urls).toHaveLength(count);
  });

  it('is downloaded from the service with a file name', async () => {
    const app = buildApp(new SimBroker(), new Store(':memory:'), { mode: 'sim', maxOrderUsd: 1000 });
    const res = await app.inject({ method: 'GET', url: '/api/export', headers: { host: '127.0.0.1:4100', origin: 'http://127.0.0.1:3000' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('spreadsheetml');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="etoro-sim-results-\d{4}-\d\d-\d\d\.xlsx"$/);
    expect(res.headers['access-control-expose-headers']).toBe('content-disposition');
    expect(unzip(res.rawPayload)['xl/worksheets/sheet1.xml']).toContain('eToro simulator: results');
  });
});
