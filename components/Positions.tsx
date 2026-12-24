'use client';

import { Fragment, useEffect, useState, type ReactNode } from 'react';
import { assetOf } from '@/shared/assets';
import { shownTicker } from '@/shared/names';
import { figures, netProfit } from '@/shared/positions';
import type { AccountView, Alarm, ClosedPosition, LevelChance, MarketQuote, Position } from '@/shared/types';
import Logo from './Logo';
import { useTickerTip } from './WatchColumns';
import LevelCell from './LevelCell';
import { asKind, chanceOf, nearOf, type Frames, type Near } from './nearLevels';
import PriceAndChange from './PriceAndChange';
import SessionTag from './SessionTag';
import { dollars, quantity, signed, tablePrice, tone, trimmed } from './numbers';
import { bold } from '@/shared/hints';
import { rowClick, type Picked } from './AccountPanel';
import { cells, compare, useColumns, type Col, type Sort } from './tableColumns';

interface Props {
  positions: Position[];
  /** All tickers are shown, not only the chart's: with the Alarm column, and TP and SL sorted by their chances */
  all: boolean;
  alarms: Alarm[];
  near: AccountView['near'];
  chances: AccountView['chances'];
  /** The week's frames and chances, as the chart shows weeks */
  week: boolean;
  /** Closed positions, for the realized P/L; null = not loaded yet */
  closed: ClosedPosition[] | null;
  quotes: Record<string, MarketQuote>;
  /** The most decimals that a ticker's prices are shown with */
  priceDecimals: (symbol: string) => number;
  frames: Frames;
  /** A click on a row or its ticker: the first opens it on the chart, the next ones say so */
  onPick: (symbol: string) => Picked;
  /** The last cell of a row */
  actions: (p: Position) => ReactNode;
  /** Double-clicking the amount: edit the margin of this position; others = also offer the asset's other positions */
  onMargin?: (p: Position, others: boolean) => void;
  /** A position to show, framed for a moment: its group opens */
  flash?: string | null;
}

/** The nearest stop loss, take profit or alarm of a row. of = how many there are to choose from. */
interface Level { price: number; near: Near[]; chance?: LevelChance; of: number }

/** What one row shows: a position, or all positions of one asset together */
interface Line {
  key: string; symbol: string; name?: string; count: number;
  price: number | null; change: number | null; changePercent: number | null;
  units: number; side: 'buy' | 'sellShort' | 'both'; leverage?: number;
  /** null = long and short together, which have no common open price */
  openRate: number | null;
  /** amount = all that is at stake; added = margin added after opening, which is part of it */
  amount: number; added: number; profit: number | null; profitPercent: number | null; value: number | null; daily: number | null;
  /** undefined = not known */
  fees?: number;
  /** Of the asset's closed positions; undefined = not shown on this row, null = none */
  realized?: number | null; realizedFees?: number; realizedGross?: number;
  /** When the position, or the first of them, was opened */
  opened?: string;
  stopLoss?: Level; takeProfit?: Level; alarm?: Level;
}
/** A line with what its row does */
interface Row extends Line {
  /** A position inside an opened group */
  child: boolean;
  /** The one whose margin a double click changes: of a group its first */
  p: Position;
  expander?: ReactNode;
  pick: () => void;
}

const sumOf = (values: (number | null | undefined)[]) => (values.some((v) => v === null || v === undefined) ? null : values.reduce<number>((n, v) => n + v!, 0));

/** The one closest to the price; without a price the first */
function nearest<T>(list: T[], level: (x: T) => number, price: (x: T) => number | null | undefined): T | undefined {
  const away = (x: T) => { const now = price(x); return now ? Math.abs(level(x) / now - 1) : Infinity; };
  return list.reduce<T | undefined>((best, x) => (best === undefined || away(x) < away(best) ? x : best), undefined);
}

type Levels = Pick<Props, 'near' | 'chances' | 'week' | 'quotes' | 'alarms'>;

function levelOfPositions(name: 'stopLoss' | 'takeProfit', list: Position[], { near, chances, week, quotes }: Levels): Level | undefined {
  const own = list.filter((p) => p[name] !== undefined);
  const found = nearest(own, (p) => p[name]!, (p) => figures(p, quotes[p.symbol]).price);
  if (!found) return undefined;
  const price = found[name]!;
  return {
    price, of: own.length, chance: chanceOf(chances, found.positionId, name, price),
    near: own.filter((p) => p[name] === price).flatMap((p) => { const level = nearOf(near, p.positionId, { [name]: price }, week)[name]; return level ? [{ [name]: level }] : []; }),
  };
}

function alarmLevel(asset: string, { near, chances, week, quotes, alarms }: Levels): Level | undefined {
  const own = alarms.filter((a) => !a.triggered && assetOf(a.symbol) === asset);
  const found = nearest(own, (a) => a.price, (a) => quotes[a.symbol]?.bid);
  if (!found) return undefined;
  const id = `alarm:${found.id}`;
  const level = asKind(nearOf(near, id, { trigger: found.price }, week, !!found.line), 'alarm');
  if (found.line && level.alarm) level.alarm = { ...level.alarm, key: id };
  return { price: found.price, of: own.length, chance: chanceOf(chances, id, 'trigger', found.price, !!found.line), near: level.alarm ? [level] : [] };
}

function positionLine(p: Position, levels: Levels): Line {
  const f = figures(p, levels.quotes[p.symbol]);
  return {
    key: p.positionId, symbol: p.symbol, name: p.name, count: 1, price: f.price, change: f.change, changePercent: f.changePercent,
    units: p.units, side: p.side, leverage: p.leverage, openRate: p.openRate, amount: p.amount, added: p.addedMargin ?? 0,
    profit: f.profit, profitPercent: f.profitPercent, value: f.value, daily: f.daily, fees: p.fees, opened: p.opened,
    stopLoss: levelOfPositions('stopLoss', [p], levels), takeProfit: levelOfPositions('takeProfit', [p], levels),
  };
}

/** The positions of one asset together, as eToro shows them */
function groupLine(asset: string, lines: Line[], positions: Position[], closed: ClosedPosition[] | null, levels: Levels): Line {
  // Its price is the 24/5 one's, if there is one
  const first = lines.find((l) => l.symbol === asset) ?? lines[0];
  // A group only has a label if all of it is in the same listing
  const symbol = lines.every((l) => l.symbol === first.symbol) ? first.symbol : asset;
  const sides = new Set(lines.map((l) => l.side));
  const side = sides.size > 1 ? 'both' : first.side;
  const units = lines.reduce((n, l) => n + l.units, 0);
  const amount = lines.reduce((n, l) => n + l.amount, 0);
  const profit = sumOf(lines.map((l) => l.profit));
  const done = closed?.filter((c) => assetOf(c.symbol) === asset);
  const known = lines.filter((l) => l.fees !== undefined);
  return {
    key: `asset:${asset}`, symbol, name: first.name, count: lines.length,
    price: first.price, change: first.change, changePercent: first.changePercent, units, side,
    leverage: lines.length === 1 ? first.leverage : undefined,
    openRate: side === 'both' ? null : lines.reduce((n, l) => n + l.openRate! * l.units, 0) / units,
    amount, added: lines.reduce((n, l) => n + l.added, 0), profit, profitPercent: profit === null || !amount ? null : (profit / amount) * 100,
    value: sumOf(lines.map((l) => l.value)), daily: sumOf(lines.map((l) => l.daily)),
    fees: known.length ? known.reduce((n, l) => n + l.fees!, 0) : undefined,
    realized: done ? (done.length ? done.reduce((n, c) => n + netProfit(c), 0) : null) : undefined,
    realizedGross: done?.reduce((n, c) => n + c.profit, 0),
    realizedFees: done?.reduce((n, c) => n + (c.fees ?? 0), 0),
    opened: lines.flatMap((l) => l.opened ?? []).sort((a, b) => Date.parse(a) - Date.parse(b))[0],
    stopLoss: levelOfPositions('stopLoss', positions, levels), takeProfit: levelOfPositions('takeProfit', positions, levels),
    alarm: alarmLevel(asset, levels),
  };
}

const CHANCE = 'Below: the chance of reaching it today or on the next trading day, on a 1W chart this week or next. Framed from 25 %, dashed if only for the weeks.';
const openedText = (opened: string, time: boolean) => new Date(opened).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', ...(time ? { hour: '2-digit', minute: '2-digit' } : {}) });

/** Open positions grouped by asset, as on eToro. A group with several positions opens with its triangle. */
export default function Positions({ positions, all, alarms, near, chances, week, frames, closed, quotes, priceDecimals, onPick, actions, onMargin, flash }: Props) {
  const [sort, setSort] = useState<Sort>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const tip = useTickerTip('above');
  const flashed = flash ? positions.find((p) => p.positionId === flash) : undefined;
  useEffect(() => {
    if (!flashed) return;
    const asset = assetOf(flashed.symbol);
    setOpen((o) => (o.has(asset) ? o : new Set(o).add(asset)));
  }, [flashed]);

  const levels: Levels = { near, chances, week, quotes, alarms };
  const bySymbol = new Map<string, Position[]>();
  for (const p of positions) {
    const asset = assetOf(p.symbol);
    bySymbol.set(asset, [...(bySymbol.get(asset) ?? []), p]);
  }

  const price = (l: Line, n: number | null | undefined) => (n === null || n === undefined ? '–' : tablePrice(n, priceDecimals(l.symbol)));
  const money = (n: number | null | undefined) => <td className={`num ${tone(n)}`}>{signed(n, '$')}</td>;
  const edit = (l: Row) => (onMargin ? { onDoubleClick: () => onMargin(l.p, l.count > 1), title: `Double-click to change the added margin${l.count > 1 ? ` of the ${l.count} ${shownTicker(assetOf(l.symbol))} positions` : ''}`, className: 'num editable' } : { className: 'num' });
  const levelCell = (l: Row, level: Level | undefined) => (level
    ? <LevelCell num price={price(l, level.price)} asset={assetOf(l.symbol)} frames={frames} near={level.near} week={week} of={level.of > 1 ? level.of : undefined} chance={level.chance} />
    : <td className="num">–</td>);
  /** In all tickers by the chance shown below the level, in one ticker's by the level (the user's wish, 2026-12-21) */
  const levelValue = (name: 'stopLoss' | 'takeProfit' | 'alarm') => (l: Line) => {
    const level = l[name];
    if (!level) return null;
    return all ? (level.chance ? (week ? level.chance.week : level.chance.day) : null) : level.price;
  };
  const levelColumn = (key: 'stopLoss' | 'takeProfit' | 'alarm', name: string, title: string): Col<Row> => ({
    key, name, num: true, hidden: key === 'alarm' && !all, value: levelValue(key), cell: (l) => levelCell(l, l[key]),
    hint: `${title}. ${CHANCE} Of several the nearest to the price. ${all ? 'Sorted by that chance.' : 'Sorted by price.'}`,
  });

  const columns: Col<Row>[] = [
    {
      key: 'asset', name: `Asset (${bySymbol.size})`, fixed: true, ascFirst: true, value: (l) => shownTicker(assetOf(l.symbol)),
      cell: (l) => (
        <td>
          <span className={`asset-cell ${l.child ? 'child' : ''}`}>
            {l.expander ?? <span className="expander" />}
            {l.child ? <span className="muted"><SessionTag symbol={l.symbol} />Position</span> : (
              <button className="plain asset" onClick={() => { tip.hide(); l.pick(); }} {...tip.props(l.symbol, '', l.name)}>
                <Logo symbol={assetOf(l.symbol)} size={22} />
                <span><b>{shownTicker(assetOf(l.symbol))}</b><SessionTag symbol={l.symbol} />{l.count > 1 && <span className="muted"> ×{l.count}</span>}<small className="muted">{trimmed(l.name)}</small></span>
              </button>
            )}
          </span>
        </td>
      ),
    },
    {
      key: 'opened', name: 'Opened', hint: 'Opened: when the position, or the first of several, was opened', value: (l) => (l.opened ? Date.parse(l.opened) : null),
      cell: (l) => (l.opened ? <td title={`Opened ${bold(openedText(l.opened, true))}`}>{openedText(l.opened, false)}</td> : <td>–</td>),
    },
    {
      key: 'price', name: 'Price', hint: 'Price. Below: change since the last daily close', num: true, value: (l) => l.price,
      cell: (l) => <td className="num"><PriceAndChange price={price(l, l.price)} value={l.price} change={l.child ? null : l.change} percent={l.child ? null : l.changePercent} /></td>,
    },
    {
      key: 'units', name: 'Units', num: true, value: (l) => l.units,
      cell: (l) => (
        <td className="num">{quantity(l.units)}
          <small className={l.side === 'both' ? 'muted' : `side-${l.side}`}>{l.side === 'both' ? 'Long and short' : l.side === 'buy' ? 'Long' : 'Short'}{l.leverage && l.leverage !== 1 ? ` ×${l.leverage}` : ''}</small></td>
      ),
    },
    { key: 'openRate', name: 'Open price', hint: 'Open price. Of several positions: the average, by units', num: true, value: (l) => l.openRate, cell: (l) => <td className="num">{price(l, l.openRate)}</td> },
    {
      key: 'invested', name: 'Invested', hint: 'Invested: what was put in when opening. Double-click to change the added margin.', num: true, value: (l) => l.amount - l.added,
      cell: (l) => <td {...edit(l)}>{dollars(l.amount - l.added)}</td>,
    },
    {
      key: 'added', name: 'Added', hint: 'Added margin: added after opening, which lets the stop loss go further. Double-click to change it.', num: true, value: (l) => l.added,
      cell: (l) => <td {...edit(l)} className={`${edit(l).className}${l.added ? '' : ' muted'}`}>{l.added ? dollars(l.added) : '–'}</td>,
    },
    { key: 'profit', name: 'P/L', hint: 'P/L: in dollars, without the fees', num: true, value: (l) => l.profit, cell: (l) => money(l.profit) },
    { key: 'fees', name: 'Fees', hint: 'Fees: paid so far', num: true, value: (l) => l.fees ?? null, cell: (l) => <td className="num">{l.fees === undefined ? '–' : l.fees ? signed(-l.fees, '$') : '$0.00'}</td> },
    { key: 'profitPercent', name: 'P/L(%)', hint: 'P/L(%): of the amount at stake, invested plus added', num: true, value: (l) => l.profitPercent, cell: (l) => <td className={`num ${tone(l.profitPercent)}`}>{signed(l.profitPercent, '%')}</td> },
    { key: 'value', name: 'Net value', hint: 'Net value: invested plus added plus P/L', num: true, value: (l) => l.value, cell: (l) => <td className="num">{l.value === null ? '–' : dollars(l.value)}</td> },
    { key: 'daily', name: 'Daily P/L', hint: 'Daily P/L: since the last daily close, or since the position was opened if that was later', num: true, value: (l) => l.daily, cell: (l) => money(l.daily) },
    {
      key: 'realized', name: 'Realized P/L', hint: 'Realized P/L: what the closed positions of this asset made in the chosen period, after fees', num: true, value: (l) => l.realized,
      cell: (l) => (l.child ? <td /> : l.realized === undefined ? <td className="num muted">…</td> : (
        <td className={`num ${tone(l.realized)}`} title={l.realized === null ? 'No closed positions of this asset in this period' : l.realizedFees ? `${bold(signed(l.realizedGross, '$'))} before fees, ${bold(signed(-l.realizedFees, '$'))} fees (as far as known)` : undefined}>
          {l.realized === null ? '–' : signed(l.realized, '$')}
        </td>
      )),
    },
    levelColumn('stopLoss', 'SL', 'Stop loss'),
    levelColumn('takeProfit', 'TP', 'Take profit'),
    // Alarms are the asset's, not a position's
    { ...levelColumn('alarm', 'Alarm', 'Alarm'), cell: (l) => (l.child ? <td /> : levelCell(l, l.alarm)) },
    { key: 'actions', name: '', fixed: true, cell: (l) => (l.count > 1 ? <td /> : actions(l.p)) },
  ];
  const { shown, head } = useColumns('positions', columns);
  const order = compare(columns, sort);

  const toggle = (asset: string, to?: boolean) => setOpen((o) => {
    const next = new Set(o);
    if (to ?? !next.has(asset)) next.add(asset);
    else next.delete(asset);
    return next;
  });

  const groups = [...bySymbol].map(([asset, own]) => {
    const rows = own.map((p) => ({ p, line: positionLine(p, levels) }));
    const line = groupLine(asset, rows.map((r) => r.line), own, closed, levels);
    // A second click shows only this ticker and opens its group, further ones fold and unfold it, as in the watchlist
    const pick = () => {
      const picked = onPick(line.symbol);
      if (own.length > 1 && picked !== 'opened') toggle(asset, picked === 'only' ? true : undefined);
    };
    return { asset, line: { ...line, child: false, p: own[0], pick } as Row, rows: rows.map((r): Row => ({ ...r.line, child: true, p: r.p, pick: () => { onPick(r.p.symbol); } })) };
  });
  groups.sort((a, b) => order(a.line, b.line));

  const row = (l: Row, className: string) => <tr key={l.key} className={`clickable ${className}`} onClick={rowClick(() => { tip.hide(); l.pick(); })}>{cells(shown, l)}</tr>;

  return (
    <table className="positions">
      <thead>{head(sort, setSort)}</thead>
      <tbody>
        {tip.box}
        {groups.map(({ asset, line, rows }) => {
          // A single position is its group: one row, with its own buttons
          if (rows.length === 1) return row(line, flash === line.p.positionId ? 'focused' : '');
          const isOpen = open.has(asset);
          const expander = (
            <button className="plain expander" aria-expanded={isOpen} aria-label={`${isOpen ? 'Hide' : 'Show'} the ${rows.length} positions in ${shownTicker(asset)}`} onClick={() => toggle(asset)}>
              {isOpen ? '▾' : '▸'}
            </button>
          );
          return (
            <Fragment key={line.key}>
              {row({ ...line, expander }, 'group')}
              {isOpen && [...rows].sort(order).map((l) => row(l, `child ${flash === l.p.positionId ? 'focused' : ''}`))}
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}
