// Filters of the watchlist's columns, set in their headers (the user's wish, 2026-12-19): chosen icons or values for columns that
// show icons (several at once), a range for those that show numbers. Kept in this browser with named presets.
import { useSyncExternalStore } from 'react';
import type { ColumnKey } from '@/shared/columns';

/** The last kind is of the O column, which has both a colour and a number */
export type ColumnFilter = { values: string[] } | { min: number | null; max: number | null } | { values: string[]; min: number | null; max: number | null };
export type Filters = Partial<Record<ColumnKey, ColumnFilter>>;
export interface FilterPreset { name: string; filters: Filters }
interface Kept { active: Filters; presets: FilterPreset[] }

const KEY = 'etoro-trading-watch-filters';
const EMPTY: Kept = { active: {}, presets: [] };
let kept: Kept | null = null;
const listeners = new Set<() => void>();

function read(): Kept {
  if (kept) return kept;
  if (typeof localStorage === 'undefined') return EMPTY;
  try {
    const k = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Kept | null;
    kept = { active: k?.active ?? {}, presets: Array.isArray(k?.presets) ? k!.presets : [] };
  } catch { kept = EMPTY; }
  return kept;
}
function write(next: Kept) {
  kept = next;
  localStorage.setItem(KEY, JSON.stringify(next));
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => { listeners.add(l); return () => listeners.delete(l); };

/** A filter that lets everything through is none */
export const isSet = (f: ColumnFilter | undefined): f is ColumnFilter => !!f && (('values' in f && f.values.length > 0) || ('min' in f && (f.min !== null || f.max !== null)));
const cleaned = (filters: Filters): Filters => Object.fromEntries(Object.entries(filters).filter(([, f]) => isSet(f)));

export function useWatchFilters() {
  const state = useSyncExternalStore(subscribe, read, () => EMPTY);
  return {
    active: state.active,
    presets: state.presets,
    setFilter: (k: ColumnKey, f: ColumnFilter | null) => write({ ...read(), active: cleaned({ ...read().active, [k]: f ?? undefined }) }),
    clear: () => write({ ...read(), active: {} }),
    apply: (p: FilterPreset) => write({ ...read(), active: cleaned(p.filters) }),
    save: (name: string) => write({ ...read(), presets: [...read().presets.filter((p) => p.name !== name), { name, filters: read().active }] }),
    rename: (from: string, to: string) => write({ ...read(), presets: read().presets.filter((p) => p.name !== to).map((p) => (p.name === from ? { ...p, name: to } : p)) }),
    remove: (name: string) => write({ ...read(), presets: read().presets.filter((p) => p.name !== name) }),
  };
}

/** A column's value of a row: an icon's key, a number, several numbers (streaks, signed), a number with a colour (O), or null where it has none */
export type ColumnValue = string | number | number[] | { n: number; v: string } | null;

export function passes(f: ColumnFilter, value: ColumnValue): boolean {
  if (value === null) return false;
  const within = (n: number) => !('min' in f) || ((f.min === null || n >= f.min) && (f.max === null || n <= f.max));
  if (typeof value === 'object' && !Array.isArray(value)) return (!('values' in f) || !f.values.length || f.values.includes(value.v)) && within(value.n);
  if ('values' in f) return typeof value === 'string' && f.values.includes(value);
  return Array.isArray(value) ? value.some(within) : typeof value === 'number' && within(value);
}

/** Whether a preset holds the filters that are set now */
const canonical = (filters: Filters) => JSON.stringify(Object.entries(cleaned(filters)).sort(([x], [y]) => (x < y ? -1 : 1))
  .map(([k, f]) => [k, { ...('values' in f! ? { values: [...f.values].sort() } : {}), ...('min' in f! ? { min: f.min, max: f.max } : {}) }]));
export const sameFilters = (a: Filters, b: Filters) => canonical(a) === canonical(b);
