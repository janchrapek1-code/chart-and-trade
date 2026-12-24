'use client';

import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { linkParts } from '@/shared/links';
import { assetOf } from '@/shared/assets';
import { shownTicker, typedTicker } from '@/shared/names';
import { withoutExchange } from '@/shared/tradingview';
import type { Note } from '@/shared/types';
import { api } from './api';

/** fresh = just added: typing begins in it */
interface ItemProps { note: Note; fresh?: boolean; heading?: boolean; onDeleted: (id: string) => void; onOpen?: (note: Note) => void; onError: (e: unknown) => void; /** It is saved or deleted */ onSaved?: () => void;
  /** Makes a typed ticker known, so that a note can be moved to it */
  known: (symbol: string) => Promise<unknown>;
  /** It became a favourite or stopped being one, or went to another ticker */
  onChanged: () => void }

/** Saves on their way: lists wait for them, so they never show an older text */
const saving = new Set<Promise<unknown>>();
const load = async <T,>(path: string) => {
  await Promise.allSettled(saving);
  return api<T>('GET', path);
};

/** tv = of a ticker without prices, which the app only knows by its name on TradingView */
const emptyNote = (symbol: string, tv?: string | null): Note => ({ id: crypto.randomUUID(), ...(tv ? { tvSymbol: tv } : { symbol }), title: '', text: '', created: Date.now(), modified: Date.now() });

/** How many characters of the shown text are before the place that was clicked */
function clickedAt(box: HTMLElement, e: ReactMouseEvent): number | null {
  const at = document.caretPositionFromPoint?.(e.clientX, e.clientY);
  if (!at || !box.contains(at.offsetNode)) return null;
  const before = document.createRange();
  before.setStart(box, 0);
  before.setEnd(at.offsetNode, at.offset);
  return before.toString().length;
}

/** One note. Typing is saved shortly after it stops, and at once when the note is left. */
function NoteItem({ note, fresh, heading, onDeleted, onOpen, onError, onSaved, known, onChanged }: ItemProps) {
  const [favorite, setFavorite] = useState(!!note.favorite);
  /** The ticker typed to move it to, while asked */
  const [moveTo, setMoveTo] = useState<string | null>(null);
  const saved = useRef(onSaved);
  saved.current = onSaved;
  const [text, setText] = useState(note.text);
  const [state, setState] = useState<'saved' | 'typing' | 'failed'>('saved');
  const [asking, setAsking] = useState(false);
  /** Otherwise the text is shown with links, which a text field can't have. caret = where typing begins, height = so that nothing moves */
  const [editing, setEditing] = useState<{ caret: number | null; height: number } | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!editing?.height) return;
    const el = field.current!;
    el.focus({ preventScroll: true });
    const caret = editing.caret ?? el.value.length;
    el.setSelectionRange(caret, caret);
  }, [editing]);
  useEffect(() => {
    if (!fresh) return;
    // Focus alone doesn't tell the note if the window hasn't the focus
    setEditing({ caret: null, height: 0 });
    field.current?.focus();
  }, [fresh]);
  const pending = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stored = useRef(note.text !== '' || note.title !== '');

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    const value = pending.current;
    if (value === null) return;
    pending.current = null;
    const request = api('PUT', '/notes', { ...note, text: value });
    saving.add(request);
    try {
      await request;
      stored.current = true;
      saved.current?.();
      if (pending.current === null) setState('saved');
    } catch (e) {
      pending.current ??= value;
      setState('failed');
      onError(e);
    } finally { saving.delete(request); }
  }, [note, onError]);
  const latest = useRef(flush);
  latest.current = flush;
  useEffect(() => () => { latest.current(); }, []);

  const remove = async () => {
    clearTimeout(timer.current);
    pending.current = null;
    try {
      if (stored.current) await api('DELETE', `/notes/${encodeURIComponent(note.id)}`);
      onDeleted(note.id);
      saved.current?.();
    } catch (e) { onError(e); }
  };

  const change = async (path: string, body: unknown) => {
    await flush();
    const request = api('PUT', `/notes/${encodeURIComponent(note.id)}/${path}`, body);
    saving.add(request);
    try { await request; onChanged(); saved.current?.(); } finally { saving.delete(request); }
  };
  const star = () => { setFavorite(!favorite); change('favorite', { favorite: !favorite }).catch((e) => { setFavorite(favorite); onError(e); }); };
  const move = async () => {
    const symbol = assetOf(typedTicker(moveTo!.trim().toUpperCase()));
    if (!symbol) return;
    try {
      await known(symbol);
      await change('ticker', { symbol });
      setMoveTo(null);
    } catch (e) { onError(e); }
  };

  return (
    <div className="note">
      <div className="note-head">
        {heading && <b>{note.tvSymbol ?? (shownTicker(note.symbol) || 'No ticker')}</b>}
        {note.title && <b>{note.title}</b>}
        <span className="muted">{new Date(note.modified).toLocaleDateString('en-GB', { dateStyle: 'medium' })}{state === 'typing' ? ', saving…' : state === 'failed' ? ', not saved' : ''}</span>
        <span className="actions">
          {onOpen && (note.symbol || note.tvSymbol) && <button className="plain" onClick={() => onOpen(note)}>Open chart</button>}
          {asking ? (
            <>
              <button className="sell" onClick={(e) => { if (e.detail < 2) remove(); }}>Delete</button>
              <button onClick={() => setAsking(false)}>Keep</button>
            </>
          ) : <>
            {(text || note.title) && <>
              <button className={`plain star ${favorite ? 'on' : ''}`} aria-label="Favourite note" aria-pressed={favorite} title={favorite ? 'Take it off Favourites' : 'Add to Favourites'} onClick={star}>{favorite ? '★' : '☆'}</button>
              <button className="plain" aria-label="Move note" aria-expanded={moveTo !== null} title="Move to another ticker" onClick={() => setMoveTo((m) => (m === null ? '' : null))}>⇄</button>
            </>}
            <button className="plain" aria-label="Delete note" title="Delete note" onClick={() => (text || note.title ? setAsking(true) : remove())}>✕</button>
          </>}
        </span>
      </div>
      {moveTo !== null && (
        <form className="note-move" onSubmit={(e) => { e.preventDefault(); move(); }}>
          <input aria-label="Ticker to move it to" placeholder="Ticker" maxLength={40} autoComplete="off" autoFocus value={moveTo} onChange={(e) => setMoveTo(e.target.value.toUpperCase())}
            onKeyDown={(e) => { if (e.key === 'Escape') setMoveTo(null); }} />
          <button disabled={!moveTo.trim()}>Move</button>
          <button type="button" onClick={() => setMoveTo(null)}>Cancel</button>
        </form>
      )}
      {text && !editing ? (
        <div className="note-text" role="button" tabIndex={0} aria-label={`Edit note: ${text}`} title="Click to edit"
          onClick={(e) => {
            // A click on a link opens it, and text can be selected to copy it
            if ((e.target as HTMLElement).closest('a') || !(window.getSelection()?.isCollapsed ?? true)) return;
            setEditing({ caret: clickedAt(e.currentTarget, e), height: e.currentTarget.offsetHeight });
          }}
          onKeyDown={(e) => {
            if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
            e.preventDefault();
            setEditing({ caret: null, height: e.currentTarget.offsetHeight });
          }}>
          {linkParts(text).map((p, i) => (p.url ? <a key={i} href={p.url} target="_blank" rel="noopener noreferrer" title={p.url}>{p.text}</a> : p.text))}
        </div>
      ) : <textarea ref={field} aria-label="Note" value={text} maxLength={20000} style={editing?.height ? { height: editing.height } : undefined} onFocus={() => setEditing((e) => e ?? { caret: null, height: 0 })}
        rows={Math.min(12, Math.max(2, text.split('\n').length + Math.floor(text.length / 45)))}
        onChange={(e) => {
          setText(e.target.value);
          setState('typing');
          pending.current = e.target.value;
          clearTimeout(timer.current);
          timer.current = setTimeout(flush, 600);
        }} onBlur={(e) => {
          flush();
          // Not when only the window is left
          if (document.activeElement !== e.currentTarget) setEditing(null);
        }} />}
    </div>
  );
}

/** Notes of one ticker in the side panel, with every ticker's favourites on top and a search of all */
export function NotesPanel({ symbol, tv, adding, onAdded, onSearch, onError, onSaved, onBack, known, onOpen }: {
  symbol: string; onSearch: () => void; onError: (e: unknown) => void; onSaved: () => void;
  known: (symbol: string) => Promise<unknown>;
  /** Opens the ticker of another note; resolves to a problem */
  onOpen: (note: Note) => Promise<string | null>;
  /** Shown instead of the open ticker's: a ticker without prices */
  tv: string | null; onBack: () => void;
  /** A new note is wanted: it waits until the notes are loaded */
  adding: boolean; onAdded: () => void;
}) {
  const [notes, setNotes] = useState<Note[] | null>(null);
  const [favorites, setFavorites] = useState<Note[]>([]);
  const [fresh, setFresh] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ notes: Note[]; total: number } | null>(null);
  const [changes, setChanges] = useState(0);
  const changed = useCallback(() => setChanges((n) => n + 1), []);
  const query = text.trim();
  const add = useCallback(() => {
    const note = emptyNote(symbol, tv);
    setText('');
    setNotes((all) => [note, ...all!]);
    setFresh(note.id);
  }, [symbol, tv]);
  useEffect(() => {
    if (!adding || !notes) return;
    add();
    onAdded();
  }, [adding, notes, add, onAdded]);
  useEffect(() => {
    let current = true;
    const of = tv ? `tv=${encodeURIComponent(tv)}` : `symbol=${encodeURIComponent(symbol)}`;
    Promise.all([load<Note[]>(`/notes?${of}`), load<Note[]>('/notes/favorites')]).then(([n, f]) => {
      if (!current) return;
      setNotes(n);
      setFavorites(f);
    }, onError);
    return () => { current = false; };
  }, [symbol, tv, onError, changes]);
  useEffect(() => {
    setFound(null);
    if (!query) return;
    let current = true;
    const timer = setTimeout(() => { load<{ notes: Note[]; total: number }>(`/notes/search?q=${encodeURIComponent(query)}`).then((r) => { if (current) setFound(r); }, onError); }, 250);
    return () => { current = false; clearTimeout(timer); };
  }, [query, onError, changes]);

  const item = (n: Note, heading?: boolean) => (
    <NoteItem key={n.id} note={n} heading={heading} fresh={n.id === fresh} known={known} onChanged={changed} onError={onError} onSaved={onSaved}
      onOpen={heading ? async (x) => { const problem = await onOpen(x); if (problem) onError(new Error(problem)); } : undefined}
      onDeleted={(id) => {
        setNotes((all) => all && all.filter((x) => x.id !== id));
        setFavorites((all) => all.filter((x) => x.id !== id));
        setFound((f) => f && { total: f.total - (f.notes.some((x) => x.id === id) ? 1 : 0), notes: f.notes.filter((x) => x.id !== id) });
      }} />
  );
  // The open ticker's favourites show on top only
  const own = notes?.filter((n) => !favorites.some((f) => f.id === n.id));
  return (
    <section className="panel" aria-label="Notes">
      <div className="panel-head">
        <h2>Notes: {tv ? withoutExchange(tv) : shownTicker(symbol)}{notes?.length ? ` (${notes.length})` : ''}</h2>
        {tv && <button className="plain back" title={`Back to the notes of ${shownTicker(symbol)}, which is open`} onClick={onBack}>‹ {shownTicker(symbol)}</button>}
        <button onClick={onSearch}>All notes…</button>
      </div>
      <input className="note-search" type="search" aria-label="Search notes" placeholder="Search all notes" maxLength={100} autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />
      <div className="notes">
        {query ? <>
          {found && <p className="muted">{found.total === 0 ? 'No notes found.' : found.total > found.notes.length ? `${found.total} notes, the newest ${found.notes.length} are shown.` : `${found.total} note${found.total === 1 ? '' : 's'}`}</p>}
          {found?.notes.map((n) => item(n, true))}
        </> : <>
          {favorites.length > 0 && <>
            <h3>Favourites</h3>
            {favorites.map((n) => item(n, true))}
            {!!own?.length && <h3>{tv ? withoutExchange(tv) : shownTicker(symbol)}</h3>}
          </>}
          {own?.map((n) => item(n))}
        </>}
      </div>
      <div className="add"><button className="grow" disabled={!notes} title="Add a note (Alt+N)" onClick={add}>Add a note</button></div>
    </section>
  );
}

/** Searches the notes of every ticker */
export function NotesDialog({ onOpen, onClose, onError, known }: { onOpen: (note: Note) => Promise<string | null>; onClose: () => void; onError: (e: unknown) => void; known: (symbol: string) => Promise<unknown> }) {
  const [changes, setChanges] = useState(0);
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [found, setFound] = useState<{ notes: Note[]; total: number } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!dialog.current!.open) dialog.current!.showModal();
    input.current!.focus();
  }, []);
  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      load<{ notes: Note[]; total: number }>(`/notes/search?q=${encodeURIComponent(text.trim())}`)
        .then((r) => { if (current) setFound(r); }, (e) => { if (current) setProblem((e as Error).message); });
    }, text ? 250 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [text, changes]);

  return (
    <dialog ref={dialog} className="tickers" aria-label="All notes" onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) dialog.current!.close(); }}>
      <div className="tickers-body">
        <div className="panel-head">
          <h2>All notes</h2>
          <button className="plain" aria-label="Close" onClick={() => dialog.current!.close()}>✕</button>
        </div>
        <input ref={input} type="text" aria-label="Search notes" placeholder="Ticker or words in the note" maxLength={100} autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />
        {problem && <p className="problem" role="alert">{problem}</p>}
        {found && <p className="muted">{found.total === 0 ? 'No notes found.' : found.total > found.notes.length ? `${found.total} notes, the newest ${found.notes.length} are shown.` : `${found.total} note${found.total === 1 ? '' : 's'}`}</p>}
        <div className="notes grow">
          {found?.notes.map((n) => (
            <NoteItem key={n.id} note={n} heading known={known} onChanged={() => setChanges((c) => c + 1)} onError={onError} onOpen={async (x) => setProblem(await onOpen(x))}
              onDeleted={(id) => setFound((f) => f && { total: f.total - 1, notes: f.notes.filter((x) => x.id !== id) })} />
          ))}
        </div>
      </div>
    </dialog>
  );
}
