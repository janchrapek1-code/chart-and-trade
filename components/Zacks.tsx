'use client';

import { useState } from 'react';
import type { ZacksRank } from '@/shared/types';
import { api } from './api';

export const ZACKS_MEANING = ['', 'Strong Buy', 'Buy', 'Hold', 'Sell', 'Strong Sell'];

/** Shows the rank once clicked, or opens the page if it can't be read. Give it the company as key. */
/** The shade that zacks.com gives the rank (--zacks-1 to --zacks-5 in app/globals.css) */
export const zacksTone = (rank: number) => `zr zr${rank}`;

export default function Zacks({ company, url, onError }: { company: string; url: string; onError: (e: unknown) => void }) {
  const [found, setFound] = useState<ZacksRank | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    setBusy(true);
    try { setFound(await api<ZacksRank>('GET', `/zacks?symbol=${encodeURIComponent(company)}`)); } catch {
      const page = window.open('', '_blank');
      if (page) {
        page.opener = null;
        page.location.href = url;
      } else onError(new Error('The Zacks rank could not be read, and the browser did not let the app open the page. Click the arrow beside "Zacks rank".'));
    }
    setBusy(false);
  };
  const rank = found?.rank;
  return (
    <span className="zacks">
      {!found ? <button className="tab" disabled={busy} title={`Show the Zacks rank of ${company}`} onClick={load}>{busy ? 'Zacks rank…' : 'Zacks rank'}</button>
        : <span role="status" title="From 1 (Strong Buy) to 5 (Strong Sell)">{company}: {rank ? <>Zacks rank <b className={zacksTone(rank)}>{rank} {ZACKS_MEANING[rank]}</b></> : 'no Zacks rank'}</span>}
      <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`Open ${company} on Zacks in a new tab`} title={`Open ${company} on Zacks in a new tab`}>↗</a>
    </span>
  );
}
