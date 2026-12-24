import { BrokerError } from './broker';
import { newYork } from './closings';

/** The broker's days began with the session until some time in 2025 */
const FROM = Date.UTC(2025, 0, 1) / 1000;

/** Opening prices of the finished days since 2025, by date, from the feed behind the charts of Yahoo Finance. It is undocumented, so it may change or stop. */
export async function yahooOpens(symbol: string, fetcher: typeof fetch = fetch, now = Date.now()): Promise<[string, number][]> {
  let data: any;
  try {
    // Share classes are written BRK-B there
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol.replace('.', '-'))}?period1=${FROM}&period2=${Math.floor(now / 1000)}&interval=1d`;
    const res = await fetcher(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(10_000) });
    data = await res.json();
  } catch { throw new BrokerError('Yahoo Finance could not be read.', 502); }
  if (data?.chart?.error?.code === 'Not Found') throw new BrokerError(`Yahoo Finance has no prices for ${symbol}.`, 404);
  const found = data?.chart?.result?.[0];
  const opens = found?.indicators?.quote?.[0]?.open;
  if (!Array.isArray(found?.timestamp) || !Array.isArray(opens)) throw new BrokerError('Yahoo Finance could not be read.', 502);
  const today = newYork(now).day;
  return found.timestamp.flatMap((t: number, i: number): [string, number][] => {
    const { day } = newYork(t * 1000);
    return opens[i] > 0 && day !== today ? [[day, Number(opens[i].toPrecision(7))]] : [];
  });
}
