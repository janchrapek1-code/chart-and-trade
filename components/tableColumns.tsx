'use client';

import { Fragment, useMemo, useState, type ReactNode } from 'react';
import { useDragOrder } from './dragOrder';

/** A column of one of the lower panel's tables */
export interface Col<R> {
  key: string;
  name: ReactNode;
  hint?: string;
  num?: boolean;
  /** Sorted by; without it the column isn't sortable */
  value?: (row: R) => number | string | null | undefined;
  /** The first click sorts from the smallest (names from A), otherwise from the largest */
  ascFirst?: boolean;
  /** A whole <td> */
  cell: (row: R) => ReactNode;
  /** The first and the last column stay where they are */
  fixed?: boolean;
  hidden?: boolean;
}

export type Sort = { key: string; down: boolean } | null;

const COLUMNS_KEY = 'etoro-trading-columns';
const saved = (): Record<string, string[]> => {
  try { return JSON.parse(localStorage.getItem(COLUMNS_KEY) ?? '{}') ?? {}; } catch { return {}; }
};

/** The saved order, with columns it doesn't know behind the one that they follow by default */
export function arrange(order: readonly string[], keys: readonly string[]): string[] {
  const found = order.filter((k) => keys.includes(k));
  keys.forEach((k, i) => { if (!found.includes(k)) found.splice(found.indexOf(keys[i - 1]) + 1, 0, k); });
  return found;
}

/** The first click sorts one way, the second the other, the third not at all */
export function nextSort<R>(sort: Sort, column: Col<R>): Sort {
  const down = !column.ascFirst;
  if (sort?.key !== column.key) return { key: column.key, down };
  return sort.down === down ? { key: column.key, down: !down } : null;
}

/** What has no value comes last, whichever way it is sorted */
export function compare<R>(columns: Col<R>[], sort: Sort): (a: R, b: R) => number {
  const value = sort && columns.find((c) => c.key === sort.key && !c.hidden)?.value;
  if (!value) return () => 0;
  return (a, b) => {
    const [x, y] = [value(a), value(b)];
    const [none, other] = [x === null || x === undefined, y === null || y === undefined];
    if (none || other) return none === other ? 0 : none ? 1 : -1;
    return (typeof x === 'string' ? x.localeCompare(String(y)) : x! - Number(y)) * (sort!.down ? -1 : 1);
  };
}

/** A table's columns in the order the user dragged them into (kept in the browser), and its row of headings */
export function useColumns<R>(table: string, columns: Col<R>[]) {
  const [order, setOrder] = useState<string[]>(() => saved()[table] ?? []);
  const all = arrange(order, columns.map((c) => c.key));
  const places = all.join();
  const shown = useMemo(() => places.split(',').flatMap((k) => columns.find((c) => c.key === k && !c.hidden) ?? []), [places, columns]);
  const movable = shown.filter((c) => !c.fixed).map((c) => c.key);
  const drag = useDragOrder(movable, (next) => {
    // Hidden ones keep their places
    let i = 0;
    const whole = all.map((k) => (movable.includes(k) ? next[i++] : k));
    setOrder(whole);
    localStorage.setItem(COLUMNS_KEY, JSON.stringify({ ...saved(), [table]: whole }));
  });
  const head = (sort: Sort = null, onSort?: (sort: Sort) => void) => (
    <tr onClickCapture={drag.swallow}>
      {shown.map((c) => {
        const by = sort?.key === c.key ? sort : null;
        const sortable = !!c.value && !!onSort;
        const moving = c.fixed ? {} : { 'data-order': '', onPointerDown: drag.start(c.key) };
        return (
          <th key={c.key} className={`${c.num ? 'num' : ''} ${c.fixed ? '' : drag.classOf(c.key, movable.indexOf(c.key))}`} {...moving}
            aria-sort={by ? (by.down ? 'descending' : 'ascending') : undefined} title={sortable ? undefined : c.hint}>
            {sortable ? <button className="plain" title={c.hint} onClick={() => onSort(nextSort(sort, c))}>{c.name}{by ? (by.down ? ' ▼' : ' ▲') : ''}</button> : c.name}
          </th>
        );
      })}
    </tr>
  );
  return { shown, head };
}

export const cells = <R,>(columns: Col<R>[], row: R) => columns.map((c) => <Fragment key={c.key}>{c.cell(row)}</Fragment>);
