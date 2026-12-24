// Small charts of a watchlist's tickers in place of the chart, as StockCharts' CandleGlance (the user's wish, 2026-12-21)

/** What can be on them besides the indicators over the bars. Those that are on until the user chooses come first. */
export const MINI_PARTS = [
  { key: 'alarms', name: 'Alarms', on: true },
  { key: 'drawings', name: 'Drawings', on: true },
  { key: 'positions', name: 'Positions', on: false },
  { key: 'stopLoss', name: 'Stop loss', on: false },
  { key: 'takeProfit', name: 'Take profit', on: false },
  { key: 'orders', name: 'Orders', on: false },
  { key: 'waiting', name: 'Waiting list', on: false },
] as const;
export type MiniPart = (typeof MINI_PARTS)[number]['key'];

export interface MiniSettings {
  on: boolean;
  /** By watchlist: what the user switched on or off. An indicator's key or a part's. */
  choices: Record<string, Record<string, boolean>>;
}

/** What can be used of the saved settings */
export function readMini(saved: unknown): MiniSettings {
  const given = (typeof saved === 'object' && saved ? saved : {}) as { on?: unknown; choices?: unknown };
  const choices: MiniSettings['choices'] = {};
  if (typeof given.choices === 'object' && given.choices) {
    for (const [list, chosen] of Object.entries(given.choices)) {
      if (typeof chosen !== 'object' || !chosen) continue;
      choices[list] = Object.fromEntries(Object.entries(chosen).filter((e): e is [string, boolean] => typeof e[1] === 'boolean'));
    }
  }
  return { on: given.on === true, choices };
}

/** Indicators are on unless switched off; the parts as MINI_PARTS says */
export const miniShows = (chosen: Record<string, boolean> | undefined, key: string): boolean =>
  chosen?.[key] ?? MINI_PARTS.find((p) => p.key === key)?.on ?? true;
