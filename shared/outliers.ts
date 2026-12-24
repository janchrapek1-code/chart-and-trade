/** A high or low that the price axis leaves out of its automatic scale. It is found again in the bars of every interval: from, to = the bar it was chosen in. */
export interface Outlier { from: number; to: number; side: 'high' | 'low'; price: number }
interface Bar { time: number; high: number; low: number }

export const isOutlier = (bar: Bar, seconds: number, list: Outlier[]) => list.some((o) => (
  bar.time < o.to && bar.time + seconds > o.from && (o.side === 'high' ? bar.high >= o.price : bar.low <= o.price)
));

/** The highest and lowest price of the bars without the outliers */
export function rangeWithout(bars: Bar[], seconds: number, list: Outlier[]): { low: number; high: number } | null {
  const rest = bars.filter((b) => !isOutlier(b, seconds, list));
  return rest.length ? { low: Math.min(...rest.map((b) => b.low)), high: Math.max(...rest.map((b) => b.high)) } : null;
}

/** The bar as an outlier, if it is the highest or lowest of those that count. If it is both, the side that sticks out more. */
export function outlierOf(bar: Bar, bars: Bar[], seconds: number, list: Outlier[]): Outlier | null {
  if (isOutlier(bar, seconds, list)) return null;
  const all = rangeWithout(bars, seconds, list);
  const rest = rangeWithout(bars.filter((b) => b.time !== bar.time), seconds, list);
  if (!all || !rest) return null;
  const [above, below] = [bar.high - rest.high, rest.low - bar.low];
  if (above <= 0 && below <= 0) return null;
  const side = above > below ? 'high' : 'low';
  return { from: bar.time, to: bar.time + seconds, side, price: bar[side] };
}
