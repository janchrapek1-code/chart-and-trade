import { assetOf } from '../shared/assets';
import { shownTicker } from '../shared/names';
import { BEGINNING, ENDING, wholeYear, type Statement } from '../shared/statement';
import type { Transfer } from '../shared/transfers';
import type { ClosedPosition, Mode } from '../shared/types';
import { rateBefore, warsawDay } from './nbp';
import { workbook, type Cell, type Sheet, type Style, type Value } from './xlsx';

/**
 * Tax information for a year (More → Tax information): eToro's account summary as the user types it from the account statement,
 * with what the app knows beside it, and the figures for the Polish tax return in orange, as formulas that show how they were
 * calculated. Positions are converted to złoty at the NBP average rate of the last business day before they were opened (cost)
 * and closed (revenue); what isn't a position's P/L (dividends, fees outside positions, adjustments) at the year's average rate.
 */
export interface TaxInput {
  year: number;
  mode: Mode;
  /** All closed positions: those closed in the year (in Poland's time) are taken */
  positions: ClosedPosition[];
  /** All deposits and withdrawals of the Transfers tab */
  transfers: Transfer[];
  /** NBP tables from before the oldest opening to the year's end: date → [rate, table number] */
  rates: Map<string, [number, string]>;
  /** eToro's account statement of the year, if imported */
  statement?: Statement;
  at: Date;
}

const SUMMARY = 'Tax';
const POSITIONS = 'Closed positions';
const RATES = 'NBP USD rates';
const DIVIDENDS = 'Dividends';
const USD = '#,##0.00;[Red]-#,##0.00;-';
const PLN = '#,##0.00" zł";[Red]-#,##0.00" zł";-';
const RATE = '0.0000';
const PERCENT = '0.00%';
const DATE = 'yyyy-mm-dd';
const ACCOUNT = { real: 'real account', demo: 'demo account', sim: 'simulator' };

const header = (value: string): Cell => ({ value, style: { font: 'bold', header: true, wrap: true, center: true } });
const f = (formula: string, style?: Style): Cell => ({ value: { formula }, style });
const muted = (value: string): Cell => ({ value, style: { font: 'muted' } });
const bold = (value: string, fill?: Style['fill']): Cell => ({ value, style: { font: 'bold', fill } });
const orange = (value: Value, format?: string): Cell => ({ value, style: { fill: 'orange', format, font: 'bold' } });
const input = (value: Value, format = USD): Cell => ({ value, style: { fill: 'input', format } });
const day = (d: string) => new Date(`${d}T00:00:00Z`);

/** The lines of eToro's account summary, in the order of its statements since 2025 (an imported statement brings its own) */
type Known = 'deposits' | 'fromMoney' | 'pl' | 'withdrawals' | 'toMoney';
const REFUNDS = 'Refunds';
const FX_FEE = 'Deposit/Withdrawal FX Conversion Fee';
const STATEMENT = [BEGINNING, 'Deposits', 'Internal Transfer', 'Transfer to Trading (from eToro Money)', REFUNDS, 'Credits', 'Adjustments', 'Profit or Loss (Closed positions only)',
  'Dividends', 'Dividend CFD', 'Stocks Lending', 'Transfer in', 'Transfer out', 'Overnight Fees', 'Opening and Closing Spread', 'Copy Fee', 'Admin Fees', 'SDRT Charge',
  'Withdrawals', 'Transfer to eToro Money (from Trading)', 'Withdrawal Fees', FX_FEE, ENDING];
const LINES: Record<string, [Known?, string?]> = {
  [BEGINNING]: [undefined, 'Account summary of the account statement for the year (eToro website: Portfolio → History → Account statement, as Excel). More → Export → Import statement fills the yellow cells.'],
  Deposits: ['deposits', 'From the app: deposits entered in the Transfers tab.'],
  'Transfer to Trading (from eToro Money)': ['fromMoney', 'From the app: eToro Money\'s transfers, which eToro\'s API reports.'],
  [REFUNDS]: [undefined, 'Refunds of overnight and weekend fees. Already included in Overnight Fees (net of them), so a plain sum of the lines counts them twice.'],
  'Profit or Loss (Closed positions only)': ['pl', 'From the app: the sum of the P/L that eToro reports for the positions closed in the year (sheet "Closed positions"). A check: the formulas below don\'t use this line.'],
  'Overnight Fees': [undefined, 'Net: the fees charged minus the refunds of the line Refunds.'],
  Withdrawals: ['withdrawals', 'From the app: withdrawals entered in the Transfers tab, as a negative number like on the statement.'],
  'Transfer to eToro Money (from Trading)': ['toMoney', 'From the app: eToro Money\'s transfers, which eToro\'s API reports.'],
  [FX_FEE]: [undefined, 'Already taken off the deposits and transfers (they are credited net of it), so a plain sum of the lines counts it twice.'],
};

export function taxFileName(mode: Mode, year: number) {
  return `etoro-${mode}-tax-${year}.xlsx`;
}

export function taxWorkbook(data: TaxInput): Buffer {
  const { year } = data;
  const inYear = (d: string) => d.startsWith(`${year}-`);
  const rates = [...data.rates].sort(([a], [b]) => a.localeCompare(b));
  const positions = data.positions.filter((p) => inYear(warsawDay(p.closed))).sort((a, b) => a.closed.localeCompare(b.closed));

  // Closed positions with their rates
  const missingRates: string[] = [];
  const rateOf = (time: string) => {
    const r = rateBefore(rates, warsawDay(time));
    if (!r) missingRates.push(time);
    return r;
  };
  const positionRows: (Value | Cell)[][] = positions.map((p, i) => {
    const r = i + 2;
    const open = rateOf(p.opened);
    const close = rateOf(p.closed);
    return [
      p.positionId, shownTicker(assetOf(p.symbol)), p.side === 'buy' ? 'Buy' : 'Short', { value: day(warsawDay(p.opened)), style: { format: DATE } }, { value: day(warsawDay(p.closed)), style: { format: DATE } },
      { value: p.amount, style: { format: USD } }, { value: p.profit, style: { format: USD } },
      { value: open && day(open.date), style: { format: DATE } }, { value: open?.rate, style: { format: RATE } }, f(`IF(I${r}="","",F${r}*I${r})`, { format: PLN }),
      { value: close && day(close.date), style: { format: DATE } }, { value: close?.rate, style: { format: RATE } }, f(`IF(L${r}="","",(F${r}+G${r})*L${r})`, { format: PLN }),
      f(`IF(OR(J${r}="",M${r}=""),"",M${r}-J${r})`, { format: PLN }),
    ];
  });
  const lastPosition = Math.max(positions.length + 1, 2);
  const pos = (col: string) => `'${POSITIONS}'!$${col}$2:$${col}$${lastPosition}`;
  const positionSheet: Sheet = {
    name: POSITIONS,
    widths: [13, 10, 7, 11, 11, 12, 11, 12, 10, 14, 12, 10, 14, 13],
    heights: { 1: 42 },
    freeze: { rows: 1, columns: 0 },
    filter: `A1:N${lastPosition}`,
    rows: [
      ['Position', 'Ticker', 'Side', 'Opened (Poland)', 'Closed (Poland)', 'Invested ($)', 'P/L ($), from eToro', 'NBP table before opening', 'USD/PLN', 'Cost (zł) = invested × rate',
        'NBP table before closing', 'USD/PLN', 'Revenue (zł) = (invested + P/L) × rate', 'P/L (zł)'].map(header),
      ...positionRows,
    ],
  };

  // Dividends of the statement, with the withholding tax at the NBP rate of the business day before the payment
  const statement = data.statement?.year === year ? data.statement : undefined;
  const dividends = statement?.dividends ?? [];
  const dividendRows: (Value | Cell)[][] = dividends.map((d, i) => {
    const r = i + 2;
    const rate = rateBefore(rates, d.day);
    if (!rate) missingRates.push(d.day);
    return [{ value: day(d.day), style: { format: DATE } }, d.instrument, { value: d.net, style: { format: USD } }, { value: d.withheld, style: { format: '#,##0.0000' } },
      { value: rate && day(rate.date), style: { format: DATE } }, { value: rate?.rate, style: { format: RATE } }, f(`IF(F${r}="","",D${r}*F${r})`, { format: '#,##0.0000" zł"' })];
  });
  const lastDividend = Math.max(dividends.length + 1, 2);
  const div = (col: string) => `'${DIVIDENDS}'!$${col}$2:$${col}$${lastDividend}`;
  const dividendSheet: Sheet = {
    name: DIVIDENDS,
    widths: [12, 50, 12, 13, 12, 10, 14],
    heights: { 1: 42 },
    freeze: { rows: 1, columns: 0 },
    rows: [
      ['Paid', 'Instrument', 'Net dividend ($)', 'Withholding tax ($)', 'NBP table before payment', 'USD/PLN', 'Withholding tax (zł)'].map(header),
      ...dividendRows,
    ],
  };

  // NBP rates: those of the year, for the average, and every one used above
  const used = new Set<string>();
  for (const row of positionRows) for (const c of [row[7], row[10]] as Cell[]) if (c.value instanceof Date) used.add(c.value.toISOString().slice(0, 10));
  for (const row of dividendRows) { const c = row[4] as Cell; if (c.value instanceof Date) used.add(c.value.toISOString().slice(0, 10)); }
  const rateRows = rates.filter(([d]) => inYear(d) || used.has(d));
  const lastRate = Math.max(rateRows.length + 1, 2);
  const rateSheet: Sheet = {
    name: RATES,
    widths: [12, 10, 18, 8, 70],
    freeze: { rows: 1, columns: 0 },
    rows: [
      [header('Date'), header('USD/PLN'), header('Table'), null, muted('National Bank of Poland, table A, average rates (api.nbp.pl): every table of the year, and the older ones used on "Closed positions".')],
      ...rateRows.map(([d, [rate, table]]) => [{ value: day(d), style: { format: DATE } }, { value: rate, style: { format: RATE } }, table]),
    ],
  };
  const average = `AVERAGEIFS('${RATES}'!$B$2:$B$${lastRate},'${RATES}'!$A$2:$A$${lastRate},">="&DATE(${year},1,1),'${RATES}'!$A$2:$A$${lastRate},"<="&DATE(${year},12,31))`;

  // What the app knows of the summary's lines
  const transfers = data.transfers.filter((t) => inYear(warsawDay(t.time)));
  const sum = (list: Transfer[]) => list.reduce((s, t) => s + t.amount * (t.currency === 'USD' ? 1 : t.rate ?? NaN), 0);
  const known: Record<Known, number> = {
    deposits: sum(transfers.filter((t) => t.source === 'manual' && t.kind === 'deposit')),
    withdrawals: -sum(transfers.filter((t) => t.source === 'manual' && t.kind === 'withdrawal')),
    fromMoney: sum(transfers.filter((t) => t.source === 'etoro-money' && t.kind === 'deposit')),
    toMoney: -sum(transfers.filter((t) => t.source === 'etoro-money' && t.kind === 'withdrawal')),
    pl: positions.reduce((s, p) => s + p.profit, 0),
  };

  const rows: (Value | Cell)[][] = [];
  const row = (...cells: (Value | Cell)[]) => { rows.push(cells); return rows.length; };
  row({ value: `Tax information ${year}, eToro ${ACCOUNT[data.mode]}`, style: { font: 'title' } });
  const made = `Made by the app on ${data.at.toISOString().slice(0, 10)}. `;
  row(muted(statement
    ? `${made}The yellow cells come from eToro's account statement for ${statement.from} to ${statement.to}, imported on ${statement.imported.slice(0, 10)}; you can still change them. The orange ones are the results, and each formula shows how it is calculated. Check everything before using it: this is no tax advice.`
    : `${made}Import eToro's account statement for ${year} (More → Export → Import statement) or type the yellow cells from it; the orange ones are the results, and each formula shows how it is calculated. Check everything before using it: this is no tax advice.`));
  if (statement && !wholeYear(statement)) row(muted(`The imported statement doesn't cover the whole year: it runs from ${statement.from} to ${statement.to}.`));
  row();
  const head = row(header(`Account summary (USD), from eToro's account statement`), header(statement ? 'Statement (imported)' : 'Statement (type in)'), header('From the app'), header('Used'), header('Where from'));
  const at: Partial<Record<string, number>> = {};
  const fromStatement = new Map(statement?.lines);
  const names = statement ? statement.lines.map(([n]) => n) : STATEMENT;
  for (const name of names) {
    const [app, where] = LINES[name] ?? [];
    const r = rows.length + 1;
    const value = app ? known[app] : undefined;
    row(name, input(fromStatement.get(name) ?? null), { value: value !== undefined && Number.isFinite(value) ? Math.round(value * 100) / 100 : undefined, style: { format: USD } },
      f(`IF(B${r}="",IF(C${r}="","",C${r}),B${r})`, { format: USD }), muted(where ?? ''));
    at[name] = r;
  }
  /** The used figure of a line; 0 for one that this statement doesn't have */
  const used$ = (name: string) => (at[name] ? `D${at[name]}` : '0');
  row(muted('"Used" is the statement\'s figure where there is one, otherwise the app\'s.'));
  row();
  const divHead = row(header('Dividends, from the statement\'s Dividends sheet'), header(dividends.length ? 'Imported' : 'Type in'), null, header('Used'), header('Where from'));
  const round4 = (n: number) => Math.round(n * 10_000) / 10_000;
  const withheld = row('Total Withholding Tax Amount', input(dividends.length ? round4(dividends.reduce((s, d) => s + d.withheld, 0)) : null, '#,##0.0000'), null,
    f(`IF(B${divHead + 1}="",0,B${divHead + 1})`, { format: '#,##0.0000' }),
    muted(dividends.length ? `The sum of "Withholding Tax Amount" of the statement's ${dividends.length} dividends (sheet "${DIVIDENDS}").` : 'The sum of the column "Withholding Tax Amount" of the Dividends sheet.'));
  const netDiv = row('Net Dividend Received', input(dividends.length ? round4(dividends.reduce((s, d) => s + d.net, 0)) : null), null,
    f(`IF(B${divHead + 2}="",${used$('Dividends')},B${divHead + 2})`, { format: USD }),
    muted('The sum of "Net Dividend Received (USD)" of the Dividends sheet; empty = the summary\'s Dividends line. (Its CFD dividends are in the line Dividend CFD, net of those paid on short positions.)'));
  const country = row('Country where the income was earned', input('Cyprus', '@'), null, f(`B${divHead + 3}`), muted('eToro (Europe) Ltd is in Cyprus.'));
  row();

  // Total P/L
  const plHead = row(header('Total P/L'), header('USD'), header('PLN'), null, header('How it is calculated'));
  const closedPl = row('P/L of the positions closed in the year', f(`SUM(${pos('G')})`, { format: USD }), f(`SUM(${pos('N')})`, { format: PLN }), null,
    muted('Sheet "Closed positions": each position\'s revenue (invested + P/L) at the NBP rate of the business day before it closed, minus its cost (invested) at that before it opened.'));
  const avgRow = row('Average NBP rate of the year', null, f(average, { format: RATE }), null, muted(`The mean of every NBP table of ${year} (sheet "NBP USD rates").`));
  const restRow = rows.length + 1;
  const total = restRow + 1;
  const rest = row('Rest: dividends, fees and adjustments outside positions', f(`IF(B${total}="","",B${total}-B${closedPl})`, { format: USD }), f(`IF(B${restRow}="","",B${restRow}*C${avgRow})`, { format: PLN }), null,
    muted('Total P/L (USD) minus the positions\' P/L. Their days aren\'t known here, so they are converted at the year\'s average rate (an approximation).'));
  row(orange('Total P/L, method 1'), orange({ formula: `IF(OR(${used$('Beginning Realized Equity')}="",${used$('Ending Realized Equity')}=""),"",${used$('Ending Realized Equity')}-(N(${used$('Deposits')})+N(${used$('Withdrawals')}))-${used$('Beginning Realized Equity')})` }, USD),
    orange({ formula: `IF(B${total}="","",C${closedPl}+C${rest})` }, PLN), null,
    muted('USD: Ending Realized Equity − (Deposits + Withdrawals) − Beginning Realized Equity (Withdrawals are negative). PLN: the positions\' P/L in złoty + the rest at the average rate. Empty until both equities are typed in.'));
  // Method 2 as a check: the lines between the equities, without the two that the plain sum counts twice
  const inner = names.slice(1, -1).filter((n) => at[n]);
  const others = inner.filter((n) => n !== 'Deposits' && n !== 'Withdrawals' && n !== REFUNDS && n !== FX_FEE);
  const method2 = row('Total P/L, method 2 (a check)',
    f(others.length ? `SUM(${others.map((n) => `N(${used$(n)})`).join(',')})` : '""', { format: USD }), null, null,
    muted(`The sum of the lines between the equities except Deposits and Withdrawals, and without ${REFUNDS} (already in Overnight Fees) and ${FX_FEE} (already taken off deposits and transfers): adding those two too is why a plain sum stopped matching method 1.`));
  row('Difference, method 2 − method 1', f(`IF(OR(B${total}="",B${method2}=""),"",ROUND(B${method2}-B${total},2))`, { format: USD }), null, null,
    muted('0 when the statement adds up. Transfers to and from eToro Money count as P/L in both methods (their difference is the currency conversion).'));
  row();

  // The figures for the tax return, in the order of the user's sheet
  const taxHead = row(header('For the tax return'), header('USD'), header('PLN'), null, header('How it is calculated'));
  const [revenue, expenses, countryRow, divRate, income, taxAbroad] = [1, 2, 3, 4, 5, 6].map((n) => taxHead + n);
  row(orange('Revenue'), orange({ formula: `IF(B${total}="","",B${total}-B${expenses}+B${taxAbroad})` }, USD), orange({ formula: `IF(C${total}="","",C${total}-C${expenses}+C${taxAbroad})` }, PLN), null,
    muted('Total P/L − tax deductible expenses + tax paid abroad.'));
  row(orange('Tax deductible expenses [-(Sum of amount invested in Closed Positions - Tax paid abroad)]'), orange({ formula: `-(SUM(${pos('F')})-B${taxAbroad})` }, USD), orange({ formula: `-(SUM(${pos('J')})-C${taxAbroad})` }, PLN), null,
    muted('−(the invested amounts of the positions closed in the year − tax paid abroad). PLN: each invested amount at the NBP rate of the business day before it was opened, the tax at the year\'s average rate.'));
  row(orange('Indicate the country where you earned income'), null, orange({ formula: `D${country}` }), null, muted('As typed under Dividends.'));
  row(orange('Dividend tax rate'), orange({ formula: `IF(N(D${netDiv})=0,"",D${withheld}/D${netDiv})` }, PERCENT), null, null, muted('Total Withholding Tax Amount / Net Dividend Received.'));
  row(orange('Income earned abroad (zł)'), null, orange({ formula: `IF(C${revenue}="","",C${revenue}+C${expenses})` }, PLN), null,
    muted('Revenue + tax deductible expenses (which are negative).'));
  row(orange('Show tax on this income paid abroad (>0)'), orange({ formula: `D${withheld}` }, USD),
    orange({ formula: dividends.length ? `IF(B${withheld}="",D${withheld}*C${avgRow},SUM(${div('G')}))` : `D${withheld}*C${avgRow}` }, PLN), null,
    muted(dividends.length
      ? `The Total Withholding Tax Amount; in złoty each dividend's tax at the NBP rate of the business day before its payment (sheet "${DIVIDENDS}"), or at the year's average rate if you clear the imported amount.`
      : 'The Total Withholding Tax Amount; in złoty at the year\'s average rate, as the dividends\' days aren\'t known without an imported statement (an approximation).'));
  row();
  if (!positions.length) row(muted(`No position of this account was closed in ${year}.`));
  if (missingRates.length) row(muted(`${missingRates.length} dates of positions or dividends had no NBP rate before them; their złoty figures are empty.`));
  if (transfers.some((t) => t.currency !== 'USD' && !t.rate)) row(muted('Some transfers in other currencies have no rate to the dollar, so the app\'s deposits or withdrawals leave them out.'));
  row(muted('Closed in the year = by the day of closing in Poland. P/L of positions is eToro\'s, with its fees. Rates are NBP\'s for the last business day before the day of opening or closing.'));
  void plHead; void head; void countryRow; void divRate; void income;

  const summary: Sheet = { name: SUMMARY, widths: [62, 16, 18, 14, 100], heights: { [head]: 30 }, freeze: { rows: 0, columns: 1 }, rows };
  return workbook(dividends.length ? [summary, positionSheet, dividendSheet, rateSheet] : [summary, positionSheet, rateSheet]);
}
