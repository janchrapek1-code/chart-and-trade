import type { Transfer } from './transfers';
import { readSheets, type CellValue, type Rows } from './xlsxRead';

/**
 * eToro's account statement (website: Portfolio → History → Account statement, as Excel), as far as Tax information needs
 * it: the lines of its account summary in their order, and the dividends with their withholding tax.
 */
export interface StatementDividend {
  /** Day of payment, YYYY-MM-DD */
  day: string;
  instrument: string;
  /** Net Dividend Received (USD) */
  net: number;
  /** Withholding Tax Amount (USD) */
  withheld: number;
}

/** A deposit or withdrawal of the statement's Account Activity */
export interface StatementTransfer {
  /** ISO time (the statement's times are UTC) */
  time: string;
  kind: 'deposit' | 'withdrawal';
  /** Dollars credited to or taken from the trading account, positive (deposits net of eToro's conversion fee) */
  usd: number;
  /** As sent, from the Details column ("1970.00 PLN CreditCard"); the dollars where it says nothing */
  amount: number;
  currency: string;
  /** How: CreditCard, eToro Money… */
  method: string;
  /** eToro's conversion fee in dollars, if any */
  fee?: number;
  /** A transfer to or from eToro Money, which eToro's API reports too */
  money?: boolean;
}

export interface Statement {
  /** First and last day of the statement, YYYY-MM-DD */
  from: string;
  to: string;
  /** Its calendar year; null for a statement of several years, which only gives transfers */
  year: number | null;
  /** The account summary's lines from Beginning to Ending Realized Equity, in dollars */
  lines: [string, number][];
  dividends: StatementDividend[];
  transfers: StatementTransfer[];
  /** When it was imported (ISO time) */
  imported: string;
}

export const BEGINNING = 'Beginning Realized Equity';
export const ENDING = 'Ending Realized Equity';

/** "31/12/2025 23:59:59" or an Excel day number → YYYY-MM-DD */
export function statementDay(value: CellValue): string | null {
  if (typeof value === 'number' && value > 20_000 && value < 80_000) {
    return new Date(Math.round((value - 25_569) * 86_400_000)).toISOString().slice(0, 10);
  }
  const m = /^\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(String(value ?? ''));
  return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
}

/** A number as eToro writes it: 12.5, "-843.02", "1,234.56" or "(12.30)" for a negative one */
export function statementNumber(value: CellValue): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const s = String(value ?? '').trim().replace(/[,\s$]/g, '');
  const m = /^(\()?(-?\d+(?:\.\d+)?)\)?$/.exec(s);
  if (!m) return null;
  const n = Number(m[2]);
  return m[1] ? -Math.abs(n) : n;
}

const name = (v: CellValue) => String(v ?? '').trim();

function summaryOf(rows: Rows) {
  let from: string | null = null;
  let to: string | null = null;
  let currency: string | null = null;
  const lines: [string, number][] = [];
  let inLines = false;
  for (const row of rows) {
    const label = name(row[0]);
    if (label === 'Start Date') from = statementDay(row[1]);
    else if (label === 'End Date') to = statementDay(row[1]);
    else if (label === 'Currency') currency = name(row[1]);
    if (label === BEGINNING) inLines = true;
    if (!inLines || !label) continue;
    const value = statementNumber(row[1]);
    if (value !== null) lines.push([label, value]);
    if (label === ENDING) break;
  }
  return { from, to, currency, lines };
}

function dividendsOf(rows: Rows | undefined): StatementDividend[] {
  if (!rows?.length) return [];
  const head = rows[0].map(name);
  const col = (re: RegExp) => head.findIndex((h) => re.test(h));
  const [dayCol, instrumentCol, netCol, withheldCol] = [/^Date of Payment/i, /^Instrument Name/i, /^Net Dividend Received/i, /^Withholding Tax Amount/i].map(col);
  if (dayCol < 0 || netCol < 0) return [];
  const out: StatementDividend[] = [];
  for (const row of rows.slice(1)) {
    const day = statementDay(row[dayCol]);
    const net = statementNumber(row[netCol]);
    if (!day || net === null) continue;
    out.push({ day, instrument: instrumentCol < 0 ? '' : name(row[instrumentCol]), net, withheld: withheldCol < 0 ? 0 : statementNumber(row[withheldCol]) ?? 0 });
  }
  return out;
}

/** "04/04/2025 19:07:29" (UTC) → ISO time */
function statementTime(value: CellValue): string | null {
  const day = statementDay(value);
  if (!day) return null;
  if (typeof value === 'number') return new Date(Math.round((value - 25_569) * 86_400_000)).toISOString();
  const t = /(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/.exec(String(value));
  return `${day}T${t ? `${t[1].padStart(2, '0')}:${t[2]}:${t[3] ?? '00'}` : '00:00:00'}.000Z`;
}

/**
 * Deposits and withdrawals of the Account Activity. Its types (2025): "Deposit" with "1970.00 PLN CreditCard", "Deposit Conversion
 * Fee" and "Withdrawal Conversion Fee" at the same time (no change of equity: already taken off), "Transfer: EUR > USD" from eToro
 * Money and "Transfer: USD > EUR" to it. Withdrawals to a card or bank weren't in the example: any other type with "withdraw" that
 * isn't a fee counts, and one saying cancelled or reversed takes back the latest withdrawal of that amount.
 */
export function transfersOf(rows: Rows | undefined): StatementTransfer[] {
  if (!rows?.length) return [];
  const head = rows[0].map(name);
  const col = (h: string) => head.indexOf(h);
  const [timeCol, typeCol, detailsCol, amountCol] = [col('Date'), col('Type'), col('Details'), col('Amount')];
  if (timeCol < 0 || typeCol < 0 || amountCol < 0) return [];
  const out: StatementTransfer[] = [];
  for (const row of rows.slice(1)) {
    const type = name(row[typeCol]);
    const time = statementTime(row[timeCol]);
    const value = statementNumber(row[amountCol]);
    if (!time || value === null) continue;
    const details = detailsCol < 0 ? '' : name(row[detailsCol]);
    const usd = Math.abs(value);
    if (/conversion fee/i.test(type)) {
      const of = [...out].reverse().find((t) => t.time === time && t.fee === undefined && (t.kind === 'deposit') === /deposit/i.test(type));
      if (of) of.fee = usd;
      continue;
    }
    const money = /^Transfer: (\w{3}) > (\w{3})$/.exec(type);
    if (money) {
      const deposit = money[2] === 'USD';
      out.push({ time, kind: deposit ? 'deposit' : 'withdrawal', usd, amount: usd, currency: 'USD', method: 'eToro Money', money: true });
      continue;
    }
    if (/withdraw/i.test(type) && /cancel|revers/i.test(type)) {
      const i = out.map((t) => t.kind === 'withdrawal' && !t.money && Math.abs(t.usd - usd) < 0.005).lastIndexOf(true);
      if (i >= 0) out.splice(i, 1);
      continue;
    }
    const kind = type === 'Deposit' ? 'deposit' : /withdraw/i.test(type) && !/fee/i.test(type) ? 'withdrawal' : null;
    if (!kind) continue;
    const sent = /^\s*([\d,]+(?:\.\d+)?)\s+([A-Z]{3})\b\s*(.*)$/.exec(details);
    const amount = sent ? Number(sent[1].replace(/,/g, '')) : usd;
    out.push({ time, kind, usd, amount: amount > 0 ? amount : usd, currency: sent && amount > 0 ? sent[2] : 'USD', method: sent ? sent[3].trim() : details.replace(/^-$/, '') });
  }
  return out;
}

/** Reads the statement; throws an Error with a message for the user if the file isn't one in dollars */
export async function parseStatement(file: Uint8Array, now = new Date()): Promise<Statement> {
  const sheets = await readSheets(file, ['Account Summary', 'Dividends', 'Account Activity']);
  const summary = sheets['Account Summary'];
  if (!summary) throw new Error('This file has no "Account Summary" sheet, so it isn\'t eToro\'s account statement. Download it on eToro\'s website as Excel (Portfolio → History → Account statement).');
  const { from, to, currency, lines } = summaryOf(summary);
  if (!lines.some(([n]) => n === BEGINNING) || !lines.some(([n]) => n === ENDING)) throw new Error('The account summary of this statement lacks the beginning or ending realized equity.');
  if (currency && currency !== 'USD') throw new Error(`This statement is in ${currency}; Tax information works in dollars. Choose USD when downloading it.`);
  if (!from || !to) throw new Error('The statement\'s start or end date couldn\'t be read.');
  const year = from.slice(0, 4) === to.slice(0, 4) ? Number(from.slice(0, 4)) : null;
  return { from, to, year, lines, dividends: dividendsOf(sheets.Dividends), transfers: transfersOf(sheets['Account Activity']), imported: now.toISOString() };
}

/** Whether the statement covers the whole year */
export const wholeYear = (s: Statement) => s.from === `${s.year}-01-01` && s.to === `${s.year}-12-31`;

export interface TransferMerge {
  /** New entries for the Transfers tab */
  add: Transfer[];
  /** Entries typed by hand that the statement matched, with its figures (same id, the note kept) */
  corrected: Transfer[];
  /** Dollars per unit of eToro Money's transfers, by their id, from the dollars the statement says they brought */
  moneyRates: Record<string, number>;
  /** Already in the tab with the statement's figures (imported before, or typed exactly) */
  already: number;
  /** eToro Money transfers of the statement that eToro's API didn't list */
  unmatched: number;
}

const MINUTE = 60_000;
const dollars = (t: Transfer) => (t.currency === 'USD' ? t.amount : t.rate ? t.amount * t.rate : null);

/**
 * What the statement's transfers add to the Transfers tab: card and bank ones as entries of their own, once (by an id of time,
 * kind and dollars). Where one was typed by hand (same kind, within a day, the same amount and currency or dollars within 1 %),
 * the statement's figures replace it instead (the user's wish, 2026-12-19), its note kept; each typed entry matches one
 * transfer, the nearest in dollars. eToro Money's only give their exact dollars to the transfers that eToro's API lists, within 10 minutes.
 */
export function mergeTransfers(kept: Transfer[], money: Transfer[], incoming: StatementTransfer[]): TransferMerge {
  const out: TransferMerge = { add: [], corrected: [], moneyRates: {}, already: 0, unmatched: 0 };
  const ids = new Set(kept.map((t) => t.id));
  const matched = new Set<string>();
  for (const t of incoming) {
    if (t.money) {
      const at = Date.parse(t.time);
      const match = money.filter((m) => m.kind === t.kind && Math.abs(Date.parse(m.time) - at) <= 10 * MINUTE)
        .sort((a, b) => Math.abs(Date.parse(a.time) - at) - Math.abs(Date.parse(b.time) - at))[0];
      if (!match) out.unmatched++;
      else if (match.currency !== 'USD' && match.amount > 0) out.moneyRates[match.id] = t.usd / match.amount;
      continue;
    }
    const id = `statement:${t.time}:${t.kind}:${t.usd}`;
    const day = Date.parse(t.time.slice(0, 10));
    if (ids.has(id)) { out.already++; continue; }
    const off = (k: Transfer) => (k.currency === t.currency && Math.abs(k.amount - t.amount) < 0.005 ? 0 : Math.abs((dollars(k) ?? Infinity) - t.usd));
    const typed = kept.filter((k) => k.source !== 'etoro-money' && !k.id.startsWith('statement:') && !matched.has(k.id) && k.kind === t.kind
      && Math.abs(Date.parse(k.time.slice(0, 10)) - day) <= 86_400_000 && off(k) <= t.usd * 0.01).sort((a, b) => off(a) - off(b))[0];
    const how = [t.method, t.fee ? `conversion fee $${t.fee.toFixed(2)}` : ''].filter(Boolean).join(', ');
    const figures = { time: t.time, kind: t.kind, amount: t.amount, currency: t.currency, rate: t.currency === 'USD' ? null : t.usd / t.amount };
    if (typed) {
      matched.add(typed.id);
      const same = typed.time.slice(0, 10) === t.time.slice(0, 10) && typed.currency === t.currency && Math.abs(typed.amount - t.amount) < 0.005
        && (t.currency === 'USD' || Math.abs((dollars(typed) ?? Infinity) - t.usd) < 0.005);
      if (same) out.already++;
      else out.corrected.push({ ...typed, ...figures, note: typed.note || `From the account statement${how ? `: ${how}` : ''}` });
      continue;
    }
    ids.add(id);
    out.add.push({ id, ...figures, note: `From the account statement${how ? `: ${how}` : ''}`, source: 'manual' });
  }
  return out;
}
