/** The chart on which gamma and the JPM collar are shown */
export const SPX_SYMBOL = 'SPX500';

/**
 * Strikes of the options of the JPMorgan Hedged Equity Fund (JHEQX), which are renewed on the last day of each quarter and are so
 * many that prices often stop or speed up there. Those of this quarter are as published at
 * https://www.tradingview.com/script/IwGynP3T-JPM-Collar-Levels-SPX/; the fund's own report comes later. https://finviro.com gives
 * 8040, 7250 and 6110 as estimates.
 */
export interface SpxLevels {
  gamma?: number;
  /** When gamma was entered, in UTC seconds */
  gammaAt?: number;
  /** YYYY-MM-DD: the day they were set, and the day they end */
  from: string; until: string;
  call?: number; put?: number; lowerPut?: number;
}
export const COLLAR: SpxLevels = { from: '2026-09-30', until: '2026-12-31', call: 8105, put: 7290, lowerPut: 6150 };

/** What is drawn now. The collar ends with its options. */
export function spxLines(l: SpxLevels, now = Date.now()): { key: 'gamma' | 'collar'; name: string; price: number; time: number }[] {
  const out: ReturnType<typeof spxLines> = [];
  if (l.gamma) out.push({ key: 'gamma', name: 'gamma', price: l.gamma, time: l.gammaAt ?? now / 1000 });
  const time = Date.parse(`${l.from}T00:00Z`) / 1000;
  if (now <= Date.parse(`${l.until}T23:59Z`)) {
    for (const [name, price] of [['JPM collar: call', l.call], ['JPM collar: put', l.put], ['JPM collar: lower put', l.lowerPut]] as const) {
      if (price) out.push({ key: 'collar', name, price, time });
    }
  }
  return out;
}
/** The collar in force has ended or can't be told */
export const collarEnded = (l: SpxLevels, now = Date.now()) => !(now <= Date.parse(`${l.until}T23:59Z`));
