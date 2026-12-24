import { useEffect, useState } from 'react';
import type { ZacksRank } from '@/shared/types';
import { api } from './api';

/** Today's answers, by day and ticker; the service reads a ticker once a day */
const read = new Map<string, ZacksRank | 'failed'>();
/** Requests under way, as the right panel's title and its view ask at the same time */
const asked = new Map<string, Promise<ZacksRank | 'failed'>>();
const keyOf = (ticker: string) => `${new Date().toLocaleDateString('sv-SE')} ${ticker}`;
export const US_TICKER = /^[A-Z]{1,6}(\.[A-Z])?$/;

/** The Zacks rank of a US share or fund (null = not one). wait: a mouse that only passes over asks for nothing. */
export function useZacks(ticker: string | null, wait = 0): ZacksRank | 'failed' | undefined {
  const [, setRead] = useState(0);
  const key = ticker && US_TICKER.test(ticker) ? keyOf(ticker) : null;
  useEffect(() => {
    if (!key || read.has(key)) return;
    let current = true;
    const ask = () => {
      let request = asked.get(key);
      if (!request) {
        request = api<ZacksRank>('GET', `/zacks?symbol=${encodeURIComponent(ticker!)}`).catch(() => 'failed' as const).then((r) => {
          read.set(key, r);
          asked.delete(key);
          // A problem may be over at the next look
          if (r === 'failed') setTimeout(() => read.delete(key), 60_000);
          return r;
        });
        asked.set(key, request);
      }
      void request.then(() => { if (current) setRead((n) => n + 1); });
    };
    const timer = setTimeout(ask, wait);
    return () => { current = false; clearTimeout(timer); };
  }, [key, ticker, wait]);
  return key ? read.get(key) : undefined;
}
