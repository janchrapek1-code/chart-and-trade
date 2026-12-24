import type { ZacksRank } from '../shared/types';
import { BrokerError } from './broker';
import type { Store } from './store';

/** The day where the service runs, as yyyy-mm-dd */
const dayOf = (time: number) => new Date(time).toLocaleDateString('sv-SE');

/**
 * The rank and forward P/E of a US share or fund, from the feed behind the quotes on zacks.com. It is undocumented, so it may change or stop.
 * Read once a day for a ticker; the days on which it changed are kept.
 */
export async function zacksRank(ticker: string, store: Store, fetcher: typeof fetch = fetch, now = Date.now()): Promise<ZacksRank> {
  const day = dayOf(now);
  const seen = store.setting(`zacks-seen-${ticker}`);
  const answer = (rank: number | null, forwardPe: number | null) => ({ rank, forwardPe, history: store.zacksHistory(ticker) });
  if (seen) {
    const old = JSON.parse(seen) as { day: string; rank: number | null; forwardPe?: number | null };
    // One saved before the forward P/E was kept is read again
    if (old.day === day && old.forwardPe !== undefined) return answer(old.rank, old.forwardPe);
  }
  let rank: number | null;
  let forwardPe: number | null;
  try {
    // Short, because browsers let the page open a tab only within a few seconds of the click
    const res = await fetcher(`https://quote-feed.zacks.com/index?t=${encodeURIComponent(ticker)}`, { signal: AbortSignal.timeout(3500) });
    if (!res.ok) throw new Error();
    const found = (await res.json())[ticker];
    const value = found.error ? '' : String(found.zacks_rank).trim();
    // Anything else means that the feed has changed
    if (!/^[1-5]?$/.test(value)) throw new Error();
    rank = value ? Number(value) : null;
    const pe = found.error ? 0 : Number(found.pe_f1);
    forwardPe = pe > 0 ? pe : null;
    // A ticker that never had one gets no history
    if (rank !== null || store.zacksHistory(ticker).length) store.noteZacks(ticker, day, rank);
  } catch { throw new BrokerError('The Zacks rank could not be read.', 502); }
  store.saveSetting(`zacks-seen-${ticker}`, JSON.stringify({ day, rank, forwardPe }));
  return answer(rank, forwardPe);
}
