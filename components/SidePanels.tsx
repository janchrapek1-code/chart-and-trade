'use client';

import { useEffect, useState } from 'react';
import { assetOf } from '@/shared/assets';
import { shownName, shownTicker } from '@/shared/names';
import type { About, EtoroList, ZacksRank } from '@/shared/types';
import { api } from './api';
import Logo from './Logo';
import { useTickerTip } from './WatchColumns';
import { useZacks } from './zacksData';
import { ZACKS_MEANING, zacksTone } from './Zacks';

const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const onDay = (d: string) => day.format(new Date(`${d}T12:00:00`));

/** The rank in place of the word "ranks": filled on the day when it changed */
function ZacksMark({ zacks }: { zacks: ReturnType<typeof useZacks> }) {
  const { rank, changed } = rankNow(zacks);
  if (!rank) return <>ranks</>;
  return <span className={`zacks-mark ${zacksTone(rank)} ${changed ? 'changed' : ''}`}>#{rank}</span>;
}

function rankNow(zacks: ReturnType<typeof useZacks>) {
  if (!zacks || zacks === 'failed' || !zacks.rank) return { rank: null, changed: null };
  const [before, last] = [zacks.history?.at(-2), zacks.history?.at(-1)];
  return { rank: zacks.rank, changed: before && last && last.day === new Date().toLocaleDateString('sv-SE') ? { from: before.rank, day: last.day } : null };
}

/** The right panel's title of the Zacks view */
export function ZacksTab({ company, name, hint, pressed, onClick }: { company: string | null; name: string; hint: string; pressed: boolean; onClick: () => void }) {
  const zacks = useZacks(company);
  const { rank, changed } = rankNow(zacks);
  const title = !rank ? hint : `Zacks rank ${rank} ${ZACKS_MEANING[rank]}: ${hint[0].toLowerCase()}${hint.slice(1)}${changed
    ? `\nChanged from ${changed.from ? `${changed.from} ${ZACKS_MEANING[changed.from]}` : 'no rank'} today.` : ''}`;
  return (
    <button className="plain" aria-pressed={pressed} title={title} onClick={onClick}>
      {rank ? <>Zacks <ZacksMark zacks={zacks} /></> : name}
    </button>
  );
}

/** How the open ticker's Zacks rank changed: only the days of a change are kept */
export function ZacksPanel({ company, url, picked, onPick }: {
  company: string | null; url?: string;
  /** The day that is highlighted on the chart */
  picked: string | null; onPick: (day: string, rank: number | null) => void;
}) {
  // Mounted while another view shows too: the rank is read at every look at a ticker
  const zacks = useZacks(company);
  const history = zacks && zacks !== 'failed' ? [...(zacks.history ?? [])].reverse() : [];
  return (
    <section className="panel" aria-label="Zacks ranks">
      <div className="panel-head">
        <h2>Zacks <ZacksMark zacks={zacks} />{company ? `: ${company}` : ''}</h2>
        {company && url && <a href={url} target="_blank" rel="noopener noreferrer" title={`Open ${company} on Zacks in a new tab`}>Zacks ↗</a>}
      </div>
      {!company ? <p className="muted">Zacks ranks only US shares and funds.</p>
        : zacks === undefined ? <p className="muted">Reading…</p>
          : zacks === 'failed' ? <p className="muted">The Zacks rank could not be read.</p>
            : !history.length ? <p className="muted">Zacks has no rank for {company}.</p> : (
              <table className="zacks-history">
                <thead><tr><th>Since</th><th>Rank</th></tr></thead>
                <tbody>
                  {history.map((h) => (
                    <tr key={h.day} className={h.day === picked ? 'picked' : ''} onClick={() => onPick(h.day, h.rank)}>
                      <td><button className="plain" aria-pressed={h.day === picked} title={h.day === picked ? 'Click to take the highlight off the chart' : 'Click to highlight this day on the chart'}>{onDay(h.day)}</button></td><td>{h.rank === null ? 'No rank' : <b className={zacksTone(h.rank)}>{h.rank} {ZACKS_MEANING[h.rank]}</b>}</td></tr>
                  ))}
                </tbody>
              </table>
            )}
    </section>
  );
}

/** The user's watchlists at eToro, read when the view is opened */
export function EtoroListsPanel({ shown, onOpen }: { shown: boolean; onOpen: (symbol: string) => void }) {
  const [lists, setLists] = useState<EtoroList[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  const tip = useTickerTip('left');
  useEffect(() => {
    if (!shown) return;
    let current = true;
    setProblem(null);
    api<EtoroList[]>('GET', '/etoro/watchlists').then((l) => { if (current) setLists(l); }, (e) => { if (current) setProblem((e as Error).message); });
    return () => { current = false; };
  }, [shown, reads]);
  return (
    <section className="panel etoro-lists" aria-label="eToro watchlists">
      <div className="panel-head">
        <h2>eToro watchlists</h2>
        <button title="Read them from eToro again" onClick={() => setReads((n) => n + 1)}>Refresh</button>
      </div>
      {problem && <p className="problem" role="alert">{problem}</p>}
      {!lists ? !problem && <p className="muted">Reading…</p> : !lists.length ? <p className="muted">No watchlists.</p> : lists.map((l) => (
        <details key={l.id}>
          <summary>{l.name} <span className="muted">({l.total})</span></summary>
          {l.items.map((i) => (
            <button key={i.symbol} className="plain" onClick={() => { tip.hide(); onOpen(i.symbol); }} {...tip.props(assetOf(i.symbol), '', i.name)}>
              <Logo symbol={assetOf(i.symbol)} /><b>{shownTicker(assetOf(i.symbol))}</b> <span className="muted">{shownName(i.name)}</span>
            </button>
          ))}
          {l.total > l.items.length && <p className="muted">eToro gives only the first {l.items.length}.</p>}
        </details>
      ))}
      {tip.box}
    </section>
  );
}

/** What eToro says about the open company or coin */
const known = new Map<string, About | null>();
export function AboutPanel({ symbol, shown }: { symbol: string; shown: boolean }) {
  const [, setRead] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    setProblem(null);
    if (!shown || known.has(symbol)) return;
    let current = true;
    api<{ about: About | null }>('GET', `/about?symbol=${encodeURIComponent(symbol)}`).then((r) => {
      known.set(symbol, r.about);
      if (current) setRead((n) => n + 1);
    }, (e) => { if (current) setProblem((e as Error).message); });
    return () => { current = false; };
  }, [symbol, shown]);
  const about = known.get(symbol);
  return (
    <section className="panel about" aria-label="About the company">
      <div className="panel-head"><h2>About {shownTicker(symbol)}</h2></div>
      {problem ? <p className="problem" role="alert">{problem}</p> : about === undefined ? <p className="muted">Reading…</p> : !about ? <p className="muted">eToro has no description of {shownTicker(symbol)}.</p> : <>
        <ul>
          {about.industry && <li>{about.industry}</li>}
          {about.founded && <li>Founded: {about.founded.slice(0, 10)}</li>}
          {about.ceo && <li>CEO: {about.ceo}</li>}
          {about.employees && <li>Employees: {about.employees.toLocaleString('en-GB')}</li>}
          {about.website && <li><a href={about.website} target="_blank" rel="noopener noreferrer">{about.website.replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')} ↗</a></li>}
        </ul>
        <p className="about-text">{about.text}</p>
        <p className="muted">From eToro.</p>
      </>}
    </section>
  );
}
