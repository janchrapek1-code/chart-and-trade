'use client';

import { useEffect, useRef, useState } from 'react';
import type { ListItem, Watchlist } from '@/shared/types';
import { api } from './api';

interface Props {
  lists: Watchlist[];
  /** The list that they are in */
  listId: string;
  items: ListItem[];
  copy: boolean;
  count: number;
  /** section = its index in the target's items, -1 = above the first one. Resolves to whether it was done. */
  onChoose: (target: { id: string; items: ListItem[] }, section: number) => Promise<boolean>;
  onClose: () => void;
}

/** Where the selected tickers go: a watchlist, then one of its sections by its name */
export default function MoveDialog({ lists, listId, items, copy, count, onChoose, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [id, setId] = useState(listId);
  const [other, setOther] = useState<{ id: string; items: ListItem[] } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (!dialog.current!.open) dialog.current!.showModal(); }, []);
  useEffect(() => {
    setProblem(null);
    if (id === listId) return;
    let current = true;
    api<ListItem[]>('GET', `/lists/${id}`).then((found) => { if (current) setOther({ id, items: found }); }, (e) => { if (current) setProblem((e as Error).message); });
    return () => { current = false; };
  }, [id, listId]);

  const target = id === listId ? items : other?.id === id ? other.items : null;
  const choose = async (section: number) => {
    if (busy || !target) return;
    setBusy(true);
    const done = await onChoose({ id, items: target }, section);
    setBusy(false);
    if (done) dialog.current?.close();
  };
  const sections = target?.flatMap((item, at) => (item.section === undefined ? [] : [{ at, name: item.section }])) ?? [];
  const title = `${copy ? 'Copy' : 'Move'} ${count} ticker${count === 1 ? '' : 's'} to`;
  return (
    <dialog ref={dialog} className="tickers move" aria-label={title} onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) dialog.current!.close(); }}>
      <div className="tickers-body">
        <div className="panel-head">
          <h2>{title}</h2>
          <button className="plain" aria-label="Close" onClick={() => dialog.current!.close()}>✕</button>
        </div>
        <select aria-label="Watchlist" value={id} onChange={(e) => setId(e.target.value)}>
          {lists.map((l) => <option key={l.id} value={l.id}>{l.name}{l.id === listId ? ' (this list)' : ''}</option>)}
        </select>
        {problem && <p className="problem" role="alert">{problem}</p>}
        {!target && !problem && <p className="muted">Loading…</p>}
        {target && (
          <div className="move-to" role="group" aria-label="Section">
            {sections.map((s) => <button key={s.at} className="plain" disabled={busy} onClick={() => choose(s.at)}>{s.name || '(no name)'}</button>)}
            <button className="plain muted" disabled={busy} onClick={() => choose(-1)}>{sections.length ? 'Above the first section' : 'The end of the list'}</button>
          </div>
        )}
      </div>
    </dialog>
  );
}
