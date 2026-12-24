'use client';

import { RequestLogLink } from './RequestLogLink';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { assetOf } from '@/shared/assets';
import { parseFormula } from '@/shared/formula';
import { shownTicker } from '@/shared/names';
import { closedSummary, netProfit, openedIn, splitsSince, type Period } from '@/shared/positions';
import type { ClosedPosition, Split } from '@/shared/types';
import Logo from './Logo';
import { useTickerTip } from './WatchColumns';
import SessionTag from './SessionTag';
import { dollars, quantity, signed, tablePrice, tone, trimmed } from './numbers';
import { bold } from '@/shared/hints';
import { rowClick } from './AccountPanel';
import PeriodSelect from './PeriodSelect';
import { cells, compare, useColumns, type Col, type Sort } from './tableColumns';

const TIME = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
// Unlike toLocaleString, format() throws at a time that can't be read
const time = (s: string, format = TIME) => (Number.isNaN(Date.parse(s)) ? '–' : format.format(new Date(s)));
/** So many rows are drawn at a time, as there can be thousands */
const PART = 100;
/** Pixels before the end of the rows at which the next are drawn */
const AHEAD = 800;

const ESTIMATE = 'Estimate: twice what opening cost, because closing costs about the same. Without overnight fees. eToro leaves the fees out of its history.';
const UNKNOWN = 'eToro no longer says what this position cost';

export type Holding = 'open' | 'closed' | null;
const HOLDINGS = [
  ['open', 'Open only', 'Open only: of the tickers in which you have an open position now'],
  ['closed', 'Closed only', 'Closed only: of the tickers in which you have no open position now'],
] as const;

interface Props {
  /** The asset on the chart; a formula has several */
  symbol: string | null;
  /** false = only the closed positions of the asset on the chart */
  all: boolean;
  /** null = not loaded yet */
  loaded: ClosedPosition[] | null;
  problem: string | null;
  /** The search or a filter leaves some out */
  searching: boolean;
  /** Of the chart's ticker, for the units and prices from before a split */
  splits: Split[];
  /** Which opening dates are shown */
  period: Period;
  onPeriod: (period: Period) => void;
  /** The assets with an open position now; null = not known yet */
  held: Set<string> | null;
  /** Only the closed positions of tickers that are still held, or only of those that aren't; null = all */
  holding: Holding;
  onHolding: (holding: Holding) => void;
  /** The most decimals that a ticker's prices are shown with */
  priceDecimals: (symbol: string) => number;
  /** A click on a row: opens it on the chart */
  onPick: (symbol: string) => void;
}

/** The closed positions of one asset as if they were one: at today's units and prices */
function together(list: ClosedPosition[], splits: Split[]) {
  let [units, open, close] = [0, 0, 0];
  for (const p of list) {
    units += p.units * splitsSince(splits, Date.parse(p.closed) / 1000);
    // Price × units is the same before and after a split
    open += p.openRate * p.units;
    close += p.closeRate * p.units;
  }
  const inOrder = (of: (p: ClosedPosition) => string) => list.map(of).sort((a, b) => Date.parse(a) - Date.parse(b));
  const sides = new Set(list.map((p) => p.side));
  return {
    ...closedSummary(list), units, openRate: units ? open / units : 0, closeRate: units ? close / units : 0, count: list.length,
    side: sides.size > 1 ? 'both' as const : list[0].side, symbol: assetOf(list[0].symbol), opened: inOrder((p) => p.opened)[0], closed: inOrder((p) => p.closed).at(-1)!,
  };
}
type Totals = ReturnType<typeof together>;

/** total = its cell in the row that sums one asset's positions */
interface HistoryCol extends Col<ClosedPosition> {
  total: (t: Totals) => ReactNode;
}

/** Closed positions, of the asset on the chart or of all. The summary counts all of them, also those not drawn yet. */
export default function History({ symbol, all, loaded, problem, searching, splits, period, onPeriod, held, holding, onHolding, priceDecimals, onPick }: Props) {
  /** null = of all tickers, so another ticker on the chart changes nothing */
  const only = all ? null : symbol ?? '';
  const assets = useMemo(() => (only ? parseFormula(only)?.symbols ?? [only] : []), [only]);
  const list = useMemo(() => openedIn(loaded?.filter((p) => (only === null || assets.includes(assetOf(p.symbol))) && (!holding || !held || held.has(assetOf(p.symbol)) === (holding === 'open'))) ?? [], period), [loaded, only, assets, period, holding, held]);
  const s = useMemo(() => closedSummary(list), [list]);
  const total = useMemo(() => (assets.length === 1 && list.length ? together(list, splits) : null), [assets, list, splits]);
  // The page renders with every price update, so what the table gets must stay the same
  const pick = useRef(onPick);
  pick.current = onPick;
  const onRow = useCallback((ticker: string) => pick.current(ticker), []);
  const about = s.estimated ? '≈ ' : '';
  return (
    <>
      <div className="history-head">
        <PeriodSelect label="Opened" hint="Opened: only the positions that were opened in this period" value={period} onChange={onPeriod} />
        <div className="set" role="group" aria-label="Tickers by open positions">
          {HOLDINGS.map(([key, name, title]) => <button key={key} disabled={!held} aria-pressed={holding === key} title={title} onClick={() => onHolding(holding === key ? null : key)}>{name}</button>)}
        </div>
        {list.length > 0 && (
          <div className="sums" role="group" aria-label="Summary">
            <span>Invested <b>{dollars(s.invested)}</b></span>
            <span title={`After fees. Before fees, as on eToro: ${bold(signed(s.profit, '$'))}`}>Realized P/L <b className={tone(s.net)}>{signed(s.net, '$')} ({signed(s.percent, '%')})</b></span>
            <span title={[s.estimated ? ESTIMATE : '', s.unknown > 0 ? `Not known for ${bold(s.unknown)} of ${bold(list.length)} positions` : ''].filter(Boolean).join('\n') || undefined}>Total fees <b>{s.unknown === list.length ? '–' : s.fees ? `${about}${signed(-s.fees, '$')}` : '$0.00'}</b></span>
            <span>End value <b>{dollars(s.end)}</b></span>
          </div>
        )}
      </div>
      {problem && <p className="problem">{problem}<RequestLogLink text={problem} /></p>}
      {!loaded && !problem && <span className="muted">Loading…</span>}
      {loaded && !list.length && <span className="muted">{searching || period !== 'all' || holding ? 'No closed positions match.' : all ? 'No closed positions yet.' : `No closed positions in ${assets.join(', ')}.`}</span>}
      {list.length > 0 && <Table key={only ?? ' all'} list={list} total={total} priceDecimals={priceDecimals} onPick={onRow} />}
    </>
  );
}

interface TableProps {
  list: ClosedPosition[];
  total: Totals | null;
  priceDecimals: (symbol: string) => number;
  onPick: (symbol: string) => void;
}

/** Sorted by its headings; draws more rows as the panel is scrolled towards their end */
const Table = memo(function Table({ list, total, priceDecimals, onPick }: TableProps) {
  const [sort, setSort] = useState<Sort>(null);
  const columns = useMemo(() => historyColumns(priceDecimals, onPick), [priceDecimals, onPick]);
  const sorted = useMemo(() => (sort ? [...list].sort(compare(columns, sort)) : list), [list, columns, sort]);
  const { shown, head } = useColumns('history', columns);
  const [parts, setParts] = useState(1);
  const end = useRef<HTMLTableRowElement>(null);
  const left = list.length - parts * PART;
  useEffect(() => {
    if (!end.current) return;
    // Made anew after each part, as it only tells of changes: the end can still be near
    const watch = new IntersectionObserver((seen) => {
      if (!seen.at(-1)?.isIntersecting) return;
      watch.disconnect();
      setParts((n) => n + 1);
    }, { root: end.current.closest('.account'), rootMargin: `0px 0px ${AHEAD}px 0px` });
    watch.observe(end.current);
    return () => watch.disconnect();
  }, [parts, left > 0]);
  return (
    <table className="positions history">
      <thead>{head(sort, setSort)}</thead>
      {total && <tbody><tr className="total">{(shown as HistoryCol[]).map((c) => <td key={c.key} className={c.num ? 'num' : undefined}>{c.total(total)}</td>)}</tr></tbody>}
      {Array.from({ length: Math.min(parts, Math.ceil(sorted.length / PART)) }, (_, i) => (
        <Part key={i} from={i * PART} list={sorted} columns={shown} onPick={onPick} />
      ))}
      {left > 0 && (
        <tbody className="more">
          <tr ref={end}>
            <td colSpan={shown.length}><button className="plain muted" onClick={() => setParts((n) => n + 1)}>Show more ({left} left)</button></td>
          </tr>
        </tbody>
      )}
    </table>
  );
});

/** A part of the rows. Those drawn already stay as they are when the next one comes. */
const Part = memo(function Part({ list, from, columns, onPick }: { list: ClosedPosition[]; from: number; columns: Col<ClosedPosition>[]; onPick: (symbol: string) => void }) {
  return (
    <tbody>
      {list.slice(from, from + PART).map((p) => (
        <tr key={`${p.positionId}|${p.closed}`} className="clickable" onClick={rowClick(() => onPick(p.symbol))}>{cells(columns, p)}</tr>
      ))}
    </tbody>
  );
});

/** A row's ticker, with its hint: outside the cell, whose stacking would put it under the headings */
function Asset({ p, onPick }: { p: ClosedPosition; onPick: (symbol: string) => void }) {
  const tip = useTickerTip('above');
  return (
    <td>
      <button className="plain asset" onClick={() => { tip.hide(); onPick(p.symbol); }} {...tip.props(p.symbol, '', p.name)}><Logo symbol={assetOf(p.symbol)} size={22} /><span><b>{shownTicker(assetOf(p.symbol))}</b><SessionTag symbol={p.symbol} /><small className="muted">{trimmed(p.name)}</small></span></button>
      {tip.box && createPortal(tip.box, document.body)}
    </td>
  );
}

function historyColumns(priceDecimals: (symbol: string) => number, onPick: (symbol: string) => void): HistoryCol[] {
  const side = (s: 'buy' | 'sellShort' | 'both', leverage = 1) => (
    <small className={s === 'both' ? 'muted' : `side-${s}`}>{s === 'both' ? 'Long and short' : s === 'buy' ? 'Long' : 'Short'}{leverage !== 1 ? ` ×${leverage}` : ''}</small>
  );
  const price = (symbol: string, n: number) => tablePrice(n, priceDecimals(symbol));
  const percent = (p: ClosedPosition) => (p.amount ? (netProfit(p) / p.amount) * 100 : null);
  const td = (content: ReactNode, className = 'num', title?: string) => <td className={className} title={title}>{content}</td>;
  return [
    {
      key: 'asset', name: 'Asset', fixed: true, ascFirst: true, value: (p) => shownTicker(assetOf(p.symbol)),
      total: (t) => <><b>{shownTicker(t.symbol)}</b><small className="muted">{t.count} closed, as one</small></>,
      cell: (p) => <Asset p={p} onPick={onPick} />,
    },
    { key: 'closed', name: 'Closed', value: (p) => Date.parse(p.closed), total: (t) => <>{time(t.closed, DAY)}<small className="muted">last</small></>, cell: (p) => <td>{time(p.closed)}</td> },
    { key: 'opened', name: 'Opened', value: (p) => Date.parse(p.opened), total: (t) => <>{time(t.opened, DAY)}<small className="muted">first</small></>, cell: (p) => <td>{time(p.opened)}</td> },
    { key: 'units', name: 'Units', num: true, value: (p) => p.units, total: (t) => <>{quantity(t.units)}{side(t.side)}</>, cell: (p) => td(<>{quantity(p.units)}{side(p.side, p.leverage)}</>) },
    { key: 'openRate', name: 'Open price', num: true, value: (p) => p.openRate, total: (t) => price(t.symbol, t.openRate), cell: (p) => td(price(p.symbol, p.openRate)) },
    { key: 'closeRate', name: 'Close price', num: true, value: (p) => p.closeRate, total: (t) => price(t.symbol, t.closeRate), cell: (p) => td(price(p.symbol, p.closeRate)) },
    { key: 'invested', name: 'Invested', num: true, value: (p) => p.amount, total: (t) => dollars(t.invested), cell: (p) => td(dollars(p.amount)) },
    {
      key: 'profit', name: 'P/L', hint: 'P/L: after the fees (eToro shows it before them)', num: true, value: netProfit,
      total: (t) => <span className={tone(t.net)}>{signed(t.net, '$')}</span>,
      cell: (p) => td(signed(netProfit(p), '$'), `num ${tone(netProfit(p))}`, `Before fees, as on eToro: ${bold(signed(p.profit, '$'))}`),
    },
    {
      key: 'fees', name: 'Fees', num: true, value: (p) => p.fees,
      total: (t) => (t.unknown === t.count ? '–' : t.fees ? `${t.estimated ? '≈ ' : ''}${signed(-t.fees, '$')}` : '$0.00'),
      cell: (p) => td(p.fees === null ? '–' : p.fees ? `${p.feesEstimated ? '≈ ' : ''}${signed(-p.fees, '$')}` : '$0.00', 'num', p.fees === null ? UNKNOWN : p.feesEstimated ? ESTIMATE : undefined),
    },
    {
      key: 'percent', name: 'P/L(%)', num: true, value: percent, total: (t) => <span className={tone(t.percent)}>{signed(t.percent, '%')}</span>,
      cell: (p) => td(signed(percent(p), '%'), `num ${tone(netProfit(p))}`),
    },
    { key: 'end', name: 'End value', num: true, value: (p) => p.amount + netProfit(p), total: (t) => dollars(t.end), cell: (p) => td(dollars(p.amount + netProfit(p))) },
  ];
}
