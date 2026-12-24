import { assetOf, sessionLabel } from '../shared/assets';
import { shownTicker } from '../shared/names';
import { closeCause, type CloseCause } from '../shared/positions';
import type { ClosedPosition, Mode } from '../shared/types';
import type { Broker, CashTransfer } from './broker';
import { column, workbook, type Cell, type Sheet, type Style, type Value } from './xlsx';

/** rate = dollars per unit of its currency on that day; missing if it couldn't be found */
export type Transfer = CashTransfer & { rate?: number };

export interface ExportInput {
  mode: Mode;
  positions: ClosedPosition[];
  transfers: Transfer[];
  /** Why the deposits couldn't be read, if they couldn't */
  transfersProblem?: string;
  /** Cash + invested + open P/L when exported; null if the account couldn't be read */
  value: number | null;
  at: Date;
}

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const DAY = 86_400_000;
const MONEY = '$#,##0.00;[Red]-$#,##0.00;-';
const PERCENT = '0.00%;[Red]-0.00%;-';
const DATE = 'yyyy-mm-dd hh:mm';
const MONTH = 'mmm yyyy';
const COUNT = '#,##0';
/** Empty rows on the deposits sheet for those eToro doesn't report; the summary counts them too */
const EMPTY_TRANSFER_ROWS = 200;
const POSITIONS = 'Closed positions';
const TRANSFERS = 'Deposits and withdrawals';
const ACCOUNT = { real: 'real account', demo: 'demo account', sim: 'simulator' };

const header = (value: string): Cell => ({ value, style: { font: 'bold', header: true, wrap: true, center: true } });
const f = (formula: string, style?: Style): Cell => ({ value: { formula }, style });
const styled = (value: Value, format: string, font?: Style['font']): Cell => ({ value, style: { format, font } });
const muted = (value: string): Cell => ({ value, style: { font: 'muted' } });
const time = (iso: string) => new Date(iso);
/** How the positions sheet names close causes; the summaries count by these words */
const CAUSE: Record<CloseCause, string> = { stopLoss: 'Stop loss', takeProfit: 'Take profit', expiry: 'Expiry (probably)', other: 'Other' };
const CAUSE_NOTE = 'eToro\'s history doesn\'t say why a position closed. Stop loss / take profit: the close price reached the level it had then (within 0.5 %). '
  + 'Expiry: an expiring future that closed otherwise between 10:00 and 10:15 or 15:00 and 15:15 UTC, when eToro closes expiring contracts; a close by hand at those times counts too.';

/** Fees as the app knows them: from eToro, estimated (server/history.ts) or not known */
const feeSource = (p: ClosedPosition) => (p.fees === null ? 'unknown' : p.feesEstimated ? 'estimated' : 'eToro');
const net = (p: ClosedPosition) => p.profit - (p.fees ?? 0);

/**
 * Dollars per unit of each transfer's currency, from eToro's daily closes of that currency against the dollar (weekly ones
 * for days further back than the daily ones go). What eToro itself converted at isn't reported.
 */
export async function inDollars(broker: Broker, transfers: CashTransfer[], now = Date.now()): Promise<Transfer[]> {
  const rates = new Map<string, { time: number; close: number }[]>();
  for (const currency of new Set(transfers.map((t) => t.currency).filter((c) => c !== 'USD'))) {
    try {
      const instrument = await broker.findInstrument(`${currency}USD`);
      if (!instrument) continue;
      const oldest = Math.min(...transfers.filter((t) => t.currency === currency).map((t) => Date.parse(t.time)));
      const days = Math.ceil((now - oldest) / DAY) + 7;
      let candles = await broker.candles(instrument, 'OneDay', Math.min(days, 1000));
      if (!candles.length || candles[0].time * 1000 > oldest) candles = [...await broker.candles(instrument, 'OneWeek', Math.min(Math.ceil(days / 7) + 2, 1000)), ...candles];
      rates.set(currency, candles.map((c) => ({ time: c.time * 1000, close: c.close })).sort((a, b) => a.time - b.time));
    } catch { /* left without a rate: the sheet says to enter it */ }
  }
  return transfers.map((t) => {
    if (t.currency === 'USD') return { ...t, rate: 1 };
    const at = Date.parse(t.time);
    const before = (rates.get(t.currency) ?? []).filter((c) => c.time <= at);
    return before.length ? { ...t, rate: before.at(-1)!.close } : t;
  });
}

export function exportFileName(mode: Mode, at: Date) {
  const day = `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, '0')}-${String(at.getDate()).padStart(2, '0')}`;
  return `etoro-${mode}-results-${day}.xlsx`;
}

/** The closed positions, the deposits and withdrawals, and summaries of them, which are formulas over those two sheets */
export function exportWorkbook(input: ExportInput): Buffer {
  const { positions, transfers } = input;
  const sorted = [...positions].sort((a, b) => Date.parse(b.closed) - Date.parse(a.closed));
  // At least one row, so that a range never takes in the header
  const lastPosition = Math.max(2, sorted.length + 1);
  const range = (col: string) => `'${POSITIONS}'!$${col}$2:$${col}$${lastPosition}`;
  const lastTransfer = transfers.length + 1 + EMPTY_TRANSFER_ROWS;
  const transferRange = (col: string) => `'${TRANSFERS}'!$${col}$2:$${col}$${lastTransfer}`;

  const positionSheet: Sheet = {
    name: POSITIONS,
    widths: [17, 17, 8, 16, 34, 7, 8, 12, 12, 12, 12, 14, 10, 11, 12, 10, 13, 11, 11, 15, 10, 14, 13, 14, 10, 10, 14, 10],
    heights: { 1: 30 },
    freeze: { rows: 1, columns: 1 },
    filter: `A1:AB${lastPosition}`,
    rows: [
      ['Closed (UTC)', 'Opened (UTC)', 'Year closed', 'Symbol', 'Name', 'Side', 'Leverage', 'Units', 'Invested ($)', 'Open price', 'Close price',
        'P/L before fees ($)', 'Fees ($)', 'Fees from', 'Net P/L ($)', 'Net P/L (%)', 'Position ID', 'Stop loss', 'Take profit', 'Closed by', 'Month closed', 'Symbol\'s net P/L that month ($)', 'Net P/L that month ($)',
        'Symbol\'s net P/L that year ($)', 'First of the symbol that year', 'First of the symbol that month', 'Symbol\'s net P/L ($)', 'First of the symbol'].map(header),
      ...sorted.map((p, i): Cell[] => {
        const r = i + 2;
        return [
          styled(time(p.closed), DATE), styled(time(p.opened), DATE), f(`YEAR(A${r})`, { format: '0' }), { value: shownTicker(assetOf(p.symbol)) }, { value: [p.name, sessionLabel(p.symbol) && `(${sessionLabel(p.symbol)})`].filter(Boolean).join(' ') },
          { value: p.side === 'buy' ? 'Long' : 'Short' }, { value: p.leverage }, styled(p.units, '#,##0.######'), styled(p.amount, MONEY),
          styled(p.openRate, '#,##0.#####'), styled(p.closeRate, '#,##0.#####'), styled(p.profit, MONEY), styled(p.fees, MONEY), { value: feeSource(p) },
          f(`L${r}-N(M${r})`, { format: MONEY }), f(`IF(I${r}=0,0,O${r}/I${r})`, { format: PERCENT }), { value: p.positionId },
          styled(p.stopLoss, '#,##0.#####'), styled(p.takeProfit, '#,##0.#####'), { value: CAUSE[closeCause(p)] },
          // The month's figures, from which the summaries pick the best and worst months
          f(`DATE(YEAR(A${r}),MONTH(A${r}),1)`, { format: MONTH }), f(`SUMIFS(${range('O')},${range('D')},D${r},${range('U')},U${r})`, { format: MONEY }),
          f(`SUMIFS(${range('O')},${range('U')},U${r})`, { format: MONEY }),
          // A position in the summaries is all trades of a symbol (in a year or month: those closed then): its net P/L, and 1 on one of its rows to count it
          f(`SUMIFS(${range('O')},${range('D')},D${r},${range('C')},C${r})`, { format: MONEY }),
          f(`IF(COUNTIFS($D$2:D${r},D${r},$C$2:C${r},C${r})=1,1,0)`, { format: '0' }),
          f(`IF(COUNTIFS($D$2:D${r},D${r},$U$2:U${r},U${r})=1,1,0)`, { format: '0' }),
          f(`SUMIFS(${range('O')},${range('D')},D${r})`, { format: MONEY }),
          f(`IF(COUNTIF($D$2:D${r},D${r})=1,1,0)`, { format: '0' }),
        ];
      }),
    ],
  };

  const transferRow = (r: number, t?: Transfer): Cell[] => [
    styled(t && time(t.time), DATE), { value: t && (t.kind === 'deposit' ? 'Deposit' : 'Withdrawal') }, styled(t?.amount, '#,##0.00'), { value: t?.currency },
    styled(t?.rate, '0.0000'),
    f(`IF(C${r}="","",IF(OR(D${r}="",D${r}="USD"),C${r},IF(E${r}="","",C${r}*E${r})))`, { format: MONEY }), { value: t?.source },
  ];
  const transferSheet: Sheet = {
    name: TRANSFERS,
    widths: [17, 12, 12, 9, 10, 13, 14, 4, 60],
    heights: { 1: 30 },
    freeze: { rows: 1, columns: 0 },
    rows: [
      [...['Date (UTC)', 'Type', 'Amount', 'Currency', 'Rate to $', 'Amount ($)', 'From'].map(header), null,
        { value: 'Add the deposits and withdrawals eToro doesn\'t report in the empty rows: the date, Deposit or Withdrawal, the amount and the currency (blank = USD). '
          + 'For another currency, enter the rate in dollars too. The summary counts every row.', style: { font: 'muted', wrap: true } }],
      ...transfers.map((t, i) => transferRow(i + 2, t)),
      ...Array.from({ length: EMPTY_TRANSFER_ROWS }, (_, i) => transferRow(transfers.length + 2 + i)),
    ],
  };

  // Summary: rows are numbered as they are added, so that later formulas can refer to earlier ones
  const rows: (Value | Cell)[][] = [
    [{ value: `eToro ${ACCOUNT[input.mode]}: results`, style: { font: 'title' } }],
    [muted(`Exported ${input.at.toISOString().slice(0, 16).replace('T', ' ')} UTC from the app. Amounts in US dollars. The other sheets have the tables and the data.`)],
  ];
  const at: Record<string, string> = {};
  const add = (key: string, label: string, value: Cell, note?: string) => {
    rows.push([{ value: label, style: key === 'net' || key === 'gain' ? { font: 'bold' } : undefined }, key === 'net' || key === 'gain' ? { ...value, style: { ...value.style, font: 'bold' } } : value, note ? muted(note) : null]);
    at[key] = `B${rows.length}`;
  };
  const section = (title: string) => rows.push([], [{ value: title, style: { font: 'bold', header: true } }, { value: null, style: { header: true } }]);

  section('Closed positions');
  add('count', 'Trades', f(`COUNTA(${range('Q')})`, { format: COUNT }), 'Every closed trade');
  add('positions', 'Positions', f(`SUM(${range('AB')})`, { format: COUNT }), 'All trades of one ticker count as one position');
  add('first', 'First close (UTC)', f(`IF(${at.count}=0,"",MIN(${range('A')}))`, { format: DATE }));
  add('last', 'Last close (UTC)', f(`IF(${at.count}=0,"",MAX(${range('A')}))`, { format: DATE }));
  add('invested', 'Total invested', f(`SUM(${range('I')})`, { format: MONEY }));
  add('profit', 'P/L before fees', f(`SUM(${range('L')})`, { format: MONEY }));
  add('fees', 'Fees (known and estimated)', f(`SUM(${range('M')})`, { format: MONEY }));
  add('net', 'Total net P/L', f(`SUM(${range('O')})`, { format: MONEY }));
  add('percent', 'Net P/L of the amount invested', f(`IF(${at.invested}=0,0,${at.net}/${at.invested})`, { format: PERCENT }));
  add('feesEtoro', 'Trades with fees from eToro', f(`COUNTIF(${range('N')},"eToro")`, { format: COUNT }));
  add('feesEstimated', 'Trades with estimated fees', f(`COUNTIF(${range('N')},"estimated")`, { format: COUNT }),
    'Twice the fee for opening the trade, as the app estimates it');
  add('feesUnknown', 'Trades with unknown fees', f(`COUNTIF(${range('N')},"unknown")`, { format: COUNT }),
    'eToro\'s history often leaves fees out; these count as $0, so the net P/L is somewhat too high');
  add('won', 'Winning trades (net)', f(`COUNTIF(${range('O')},">0")`, { format: COUNT }));
  add('lost', 'Losing trades (net)', f(`COUNTIF(${range('O')},"<0")`, { format: COUNT }));
  add('rate', 'Win rate', f(`IF(${at.count}=0,0,${at.won}/${at.count})`, { format: PERCENT }), 'Win rates count trades, not positions');
  add('byStop', 'Closed by stop loss', f(`COUNTIF(${range('T')},"${CAUSE.stopLoss}")`, { format: COUNT }));
  add('byTake', 'Closed by take profit', f(`COUNTIF(${range('T')},"${CAUSE.takeProfit}")`, { format: COUNT }));
  add('byExpiry', 'Closed at contract expiry (probably)', f(`COUNTIF(${range('T')},"${CAUSE.expiry}")`, { format: COUNT }));
  add('byOther', 'Closed otherwise', f(`COUNTIF(${range('T')},"${CAUSE.other}")`, { format: COUNT }), 'By you, or by eToro for another reason');
  add('rateNoStop', 'Win rate without stop-loss closes', f(`IF(${at.count}-${at.byStop}=0,0,COUNTIFS(${range('O')},">0",${range('T')},"<>${CAUSE.stopLoss}")/(${at.count}-${at.byStop}))`, { format: PERCENT }),
    'Trades that reached their stop loss left out');
  add('rateNoStopExpiry', 'Win rate without stop losses and expiries', f(`IF(${at.count}-${at.byStop}-${at.byExpiry}=0,0,COUNTIFS(${range('O')},">0",${range('T')},"<>${CAUSE.stopLoss}",${range('T')},"<>${CAUSE.expiry}")/(${at.count}-${at.byStop}-${at.byExpiry}))`, { format: PERCENT }),
    'Also leaves out trades that probably closed at contract expiry');
  add('average', 'Average net P/L per position', f(`IF(${at.positions}=0,0,${at.net}/${at.positions})`, { format: MONEY }));
  add('best', 'Best position (net)', f(`IF(${at.count}=0,0,MAX(${range('AA')}))`, { format: MONEY }), 'The ticker whose trades together made the most');
  add('bestTicker', 'Ticker of the best position', f(`IF(${at.count}=0,"",INDEX(${range('D')},MATCH(${at.best},${range('AA')},0)))`));
  add('worst', 'Worst position (net)', f(`IF(${at.count}=0,0,MIN(${range('AA')}))`, { format: MONEY }));
  add('worstTicker', 'Ticker of the worst position', f(`IF(${at.count}=0,"",INDEX(${range('D')},MATCH(${at.worst},${range('AA')},0)))`));
  add('bestMonth', 'Best month (UTC)', f(`IF(${at.count}=0,"",_xlfn.MINIFS(${range('U')},${range('W')},MAX(${range('W')})))`, { format: MONTH }),
    'By the net P/L of the positions closed in the month; the sheet "By month" has every month');
  add('bestMonthNet', 'Net P/L of the best month', f(`IF(${at.count}=0,0,MAX(${range('W')}))`, { format: MONEY }));
  add('worstMonth', 'Worst month (UTC)', f(`IF(${at.count}=0,"",_xlfn.MINIFS(${range('U')},${range('W')},MIN(${range('W')})))`, { format: MONTH }));
  add('worstMonthNet', 'Net P/L of the worst month', f(`IF(${at.count}=0,0,MIN(${range('W')}))`, { format: MONEY }));

  section('Deposits and withdrawals');
  add('deposited', 'Deposited', f(`SUMIFS(${transferRange('F')},${transferRange('B')},"Deposit")`, { format: MONEY }));
  add('withdrawn', 'Withdrawn', f(`SUMIFS(${transferRange('F')},${transferRange('B')},"Withdrawal")`, { format: MONEY }));
  add('netDeposited', 'Net deposited', f(`${at.deposited}-${at.withdrawn}`, { format: MONEY }));
  add('value', 'Account value when exported', styled(input.value, MONEY), 'Cash, invested and open P/L, as the app showed them');
  add('gain', 'Gain since the first deposit', f(`IF(${at.value}="","",${at.value}+${at.withdrawn}-${at.deposited})`, { format: MONEY }),
    'Account value + withdrawn − deposited. Right only if every deposit and withdrawal is on their sheet');
  add('gainPercent', 'Gain of the net deposit', f(`IF(OR(${at.value}="",${at.netDeposited}<=0),"",${at.gain}/${at.netDeposited})`, { format: PERCENT }));
  rows.push([]);
  const why = input.mode === 'real'
    ? 'eToro reports only the transfers through eToro Money. Deposits by card or bank straight into the trading account are in none of its API endpoints: add them in the app\'s Transfers tab or on the sheet "Deposits and withdrawals".'
    : input.mode === 'demo' ? 'eToro reports no deposits for the demo account; its virtual starting money is not counted.' : 'The simulator has no deposits.';
  rows.push([muted(why)]);
  rows.push([muted(CAUSE_NOTE)]);
  if (input.transfersProblem) rows.push([muted(`The deposits couldn't be read from eToro: ${input.transfersProblem}`)]);
  if (transfers.some((t) => t.currency !== 'USD')) rows.push([muted('Other currencies are converted at eToro\'s close of that currency against the dollar on that day; eToro\'s own rate isn\'t reported.')]);

  const summary: Sheet = { name: 'Summary', widths: [36, 18, 90], rows };

  // Tables per year, month and symbol with the figures of the summary, each a COUNTIFS/SUMIFS/MAXIFS/MINIFS over the trades
  interface TableOptions {
    /** The positions sheet's columns for positions (all trades of a ticker within the row's key): 1 on one trade of each, and their net P/L */
    positions?: { first: string; net: string };
    /** The positions sheet's column with each trade's month figure for this table's key; without it, no best and worst months */
    monthNet?: string;
    keyFormat?: string;
  }
  interface Column { key: string; header: string; width: number; format: string; row: (r: number) => string; total: (r: number) => string }
  const table = (name: string, keyHeader: string, keys: (string | number | Date)[], keyColumn: string, note: string, opts: TableOptions = {}): Sheet => {
    const last = keys.length + 1;
    const total = last + 1;
    const columns: Column[] = [];
    /** The letter of a column of this table, by its key */
    const L = (key: string) => {
      const i = columns.findIndex((c) => c.key === key);
      if (i < 0) throw new Error(`No column ${key}`);
      return column(i + 2);
    };
    /** The trades of the row's key; nothing for the total row, which counts all trades */
    const of = (r: number) => (r === total ? '' : `${range(keyColumn)},$A${r}`);
    const ifs = (fn: string, col: string, r: number, ...more: string[]) => {
      const criteria = [of(r), ...more].filter(Boolean).join(',');
      return criteria ? `${fn}(${range(col)},${criteria})` : `${fn.replace(/IFS$/, '').replace(/^_xlfn\./, '')}(${range(col)})`;
    };
    const countIf = (r: number, ...criteria: string[]) => {
      const all = [of(r), ...criteria].filter(Boolean).join(',');
      return all ? `COUNTIFS(${all})` : `COUNTA(${range('Q')})`;
    };
    const ratio = (a: string, b: string) => (r: number) => `IF(${L(b)}${r}=0,0,${L(a)}${r}/${L(b)}${r})`;
    const both = (fn: (r: number) => string) => ({ row: fn, total: fn });
    const add = (key: string, header: string, width: number, format: string, formulas: { row: (r: number) => string; total: (r: number) => string }) =>
      columns.push({ key, header, width, format, ...formulas });
    const not = (cause: string) => `${range('T')},"<>${cause}"`;

    add('trades', 'Trades', 9, COUNT, both((r) => countIf(r)));
    const pos = opts.positions;
    if (pos) add('positions', 'Positions', 9, COUNT, { row: (r) => `SUMIFS(${range(pos.first)},${of(r)})`, total: () => `SUM(${range('AB')})` });
    add('first', 'First close (UTC)', 16, DATE, both((r) => `IF(${L('trades')}${r}=0,"",${ifs('_xlfn.MINIFS', 'A', r)})`));
    add('last', 'Last close (UTC)', 16, DATE, both((r) => `IF(${L('trades')}${r}=0,"",${ifs('_xlfn.MAXIFS', 'A', r)})`));
    add('invested', 'Invested ($)', 13, MONEY, both((r) => ifs('SUMIFS', 'I', r)));
    add('profit', 'P/L before fees ($)', 14, MONEY, both((r) => ifs('SUMIFS', 'L', r)));
    add('fees', 'Fees ($)', 11, MONEY, both((r) => ifs('SUMIFS', 'M', r)));
    add('net', 'Net P/L ($)', 13, MONEY, both((r) => ifs('SUMIFS', 'O', r)));
    add('percent', 'Net P/L of invested', 11, PERCENT, both(ratio('net', 'invested')));
    add('feesEtoro', 'Trades with fees from eToro', 10, COUNT, both((r) => countIf(r, `${range('N')},"eToro"`)));
    add('feesEstimated', 'Trades with fees estimated', 10, COUNT, both((r) => countIf(r, `${range('N')},"estimated"`)));
    add('feesUnknown', 'Trades with fees unknown', 10, COUNT, both((r) => countIf(r, `${range('N')},"unknown"`)));
    add('won', 'Winning trades (net)', 9, COUNT, both((r) => countIf(r, `${range('O')},">0"`)));
    add('lost', 'Losing trades (net)', 9, COUNT, both((r) => countIf(r, `${range('O')},"<0"`)));
    add('rate', 'Win rate (trades)', 9, PERCENT, both(ratio('won', 'trades')));
    add('byStop', 'Closed by stop loss', 10, COUNT, both((r) => countIf(r, `${range('T')},"${CAUSE.stopLoss}"`)));
    add('byExpiry', 'Closed at expiry (probably)', 10, COUNT, both((r) => countIf(r, `${range('T')},"${CAUSE.expiry}"`)));
    add('rateNoStop', 'Win rate without stop losses (trades)', 11, PERCENT, both((r) => {
      const left = `${L('trades')}${r}-${L('byStop')}${r}`;
      return `IF(${left}=0,0,${countIf(r, `${range('O')},">0"`, not(CAUSE.stopLoss))}/(${left}))`;
    }));
    add('rateNoBoth', 'Win rate without stop losses and expiries (trades)', 12, PERCENT, both((r) => {
      const left = `${L('trades')}${r}-${L('byStop')}${r}-${L('byExpiry')}${r}`;
      return `IF(${left}=0,0,${countIf(r, `${range('O')},">0"`, not(CAUSE.stopLoss), not(CAUSE.expiry))}/(${left}))`;
    }));
    if (pos) {
      add('average', 'Average net P/L per position ($)', 12, MONEY, both(ratio('net', 'positions')));
      // A position's net P/L is on each of its trades: the best is the highest, and LOOKUP(2, 1/(…)) finds its ticker without an array formula
      const extreme = (fn: 'MAXIFS' | 'MINIFS', key: string) => ({
        row: (r: number) => `IF(${L('trades')}${r}=0,0,_xlfn.${fn}(${range(pos.net)},${of(r)}))`,
        total: () => `${fn === 'MAXIFS' ? 'MAX' : 'MIN'}(${range('AA')})`,
        ticker: {
          row: (r: number) => `IF(${L('trades')}${r}=0,"",LOOKUP(2,1/((${range(keyColumn)}=$A${r})*(${range(pos.net)}=${L(key)}${r})),${range('D')}))`,
          total: (r: number) => `IF(${L('trades')}${r}=0,"",INDEX(${range('D')},MATCH(${L(key)}${r},${range('AA')},0)))`,
        },
      });
      const best = extreme('MAXIFS', 'best');
      const worst = extreme('MINIFS', 'worst');
      add('best', 'Best position ($)', 12, MONEY, best);
      add('bestTicker', 'Ticker of the best position', 12, '@', best.ticker);
      add('worst', 'Worst position ($)', 12, MONEY, worst);
      add('worstTicker', 'Ticker of the worst position', 12, '@', worst.ticker);
    } else {
      // Every row is one ticker, so one position: its best and worst trades instead
      add('average', 'Average net P/L per trade ($)', 12, MONEY, both(ratio('net', 'trades')));
      add('best', 'Best trade ($)', 12, MONEY, both((r) => `IF(${L('trades')}${r}=0,0,${ifs('_xlfn.MAXIFS', 'O', r)})`));
      add('worst', 'Worst trade ($)', 12, MONEY, both((r) => `IF(${L('trades')}${r}=0,0,${ifs('_xlfn.MINIFS', 'O', r)})`));
    }
    const monthNet = opts.monthNet;
    if (monthNet) {
      // The row's best month is the first with the highest net P/L of its trades; the total row's is that of all trades
      const extreme = (fn: 'MAXIFS' | 'MINIFS') => (r: number) => (r === total ? `${fn === 'MAXIFS' ? 'MAX' : 'MIN'}(${range('W')})` : `_xlfn.${fn}(${range(monthNet)},${of(r)})`);
      const month = (fn: 'MAXIFS' | 'MINIFS') => (r: number) => (r === total
        ? `IF(${L('trades')}${r}=0,"",_xlfn.MINIFS(${range('U')},${range('W')},${extreme(fn)(r)}))`
        : `IF(${L('trades')}${r}=0,"",_xlfn.MINIFS(${range('U')},${of(r)},${range(monthNet)},${extreme(fn)(r)}))`);
      add('bestMonth', 'Best month (UTC)', 10, MONTH, both(month('MAXIFS')));
      add('bestMonthNet', 'Net P/L of the best month ($)', 12, MONEY, both((r) => `IF(${L('trades')}${r}=0,0,${extreme('MAXIFS')(r)})`));
      add('worstMonth', 'Worst month (UTC)', 10, MONTH, both(month('MINIFS')));
      add('worstMonthNet', 'Net P/L of the worst month ($)', 12, MONEY, both((r) => `IF(${L('trades')}${r}=0,0,${extreme('MINIFS')(r)})`));
    }
    const lastColumn = column(columns.length + 1);
    const positionsNote = pos ? ' A position is all trades of one ticker closed in the row\'s period; win rates count trades.' : ' Win rates count trades.';
    return {
      name,
      widths: [16, ...columns.map((c) => c.width), 4, 60],
      heights: { 1: 54 },
      freeze: { rows: 1, columns: 1 },
      filter: keys.length ? `A1:${lastColumn}${last}` : undefined,
      rows: [
        [header(keyHeader), ...columns.map((c) => header(c.header)), null,
          { value: `${note}.${positionsNote} Fees: twice the fee for opening when estimated; unknown ones count as $0, as on the summary. ${CAUSE_NOTE}`, style: { font: 'muted', wrap: true } }],
        ...keys.map((k, i): Cell[] => [{ value: k, style: opts.keyFormat ? { format: opts.keyFormat } : undefined }, ...columns.map((c) => f(c.row(i + 2), { format: c.format }))]),
        [{ value: 'Total', style: { font: 'bold' } },
          ...columns.map((c) => f(keys.length ? c.total(total) : [DATE, MONTH, '@'].includes(c.format) ? '""' : '0', { font: 'bold', format: c.format }))],
      ],
    };
  };
  const years = [...new Set(sorted.map((p) => time(p.closed).getUTCFullYear()))].sort((a, b) => b - a);
  const bySymbol = new Map<string, number>();
  for (const p of sorted) bySymbol.set(shownTicker(assetOf(p.symbol)), (bySymbol.get(shownTicker(assetOf(p.symbol))) ?? 0) + net(p));
  const symbols = [...bySymbol.keys()].sort((a, b) => bySymbol.get(b)! - bySymbol.get(a)!);
  // Months as the first day at midnight UTC, which is what the positions sheet's DATE(YEAR, MONTH, 1) gives
  const months = [...new Set(sorted.map((p) => p.closed.slice(0, 7)))].sort().reverse().map((m) => new Date(`${m}-01T00:00:00Z`));

  return workbook([
    summary,
    table('By year', 'Year closed', years, 'C', 'By the year the trade was closed (UTC). Best and worst months: by the net P/L of all trades closed in the month', { positions: { first: 'Y', net: 'X' }, monthNet: 'W' }),
    table('By month', 'Month closed', months, 'U', 'By the month the trade was closed (UTC)', { positions: { first: 'Z', net: 'V' }, keyFormat: MONTH }),
    table('By symbol', 'Symbol', symbols, 'D', 'Sorted by net P/L when exported. Best and worst months: by the net P/L of the symbol\'s trades closed in the month', { monthNet: 'V' }),
    positionSheet,
    transferSheet,
  ]);
}
