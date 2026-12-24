'use client';

import { RequestLogLink } from './RequestLogLink';
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { asAssets } from '@/shared/assets';
import { parseFormula } from '@/shared/formula';
import { shownTicker, typedTicker } from '@/shared/names';
import { named, typedAt } from '@/shared/tickerText';
import { withoutExchange } from '@/shared/tradingview';
import type { Instrument, SearchResult } from '@/shared/types';
import { api } from './api';
import Logo from './Logo';

interface Props {
  title: string;
  current: string | null;
  /** Typed already, before this window was open */
  initial?: string;
  /** What the list that is open contains already */
  listed: Set<string>;
  /** Opened last, the newest first: they come first in the results, and are shown while there is nothing to search for */
  recent: Instrument[];
  /** Resolves to a problem to show, or null when the instrument was opened */
  onChoose: (symbol: string) => Promise<string | null>;
  /** Adds to the list that is open, without closing this window */
  onAdd?: (symbol: string) => Promise<string | null>;
  onClose: () => void;
}
/** whole = it takes the place of everything typed, not only of the ticker at the cursor */
type Found = SearchResult & { whole: boolean };

const MAX_RECENT = 30;
const OPERATOR = /[-+*/()]/;

export default function TickerDialog({ title, current, initial = '', listed, recent, onChoose, onAdd, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  /** What was typed, and where the cursor was. The search follows this, not what the arrow keys put into the box. */
  // Capitals only (the user's wish, 2026-12-16): the searches don't mind the case
  const [typed, setTyped] = useState({ text: initial.toUpperCase(), cursor: initial.length });
  const [found, setFound] = useState<{ key: string; results: Found[] } | null>(null);
  const [type, setType] = useState('');
  /** -1 = nothing chosen with the arrow keys: the box shows what was typed */
  const [active, setActive] = useState(-1);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const at = typedAt(typed.text, typed.cursor);
  /** With eToro's names, as the results have them, and assets in place of their variants */
  const asTyped = typedTicker(typed.text.trim());
  const whole = asAssets(asTyped);
  const calculating = OPERATOR.test(whole);
  // TSLA.24-7 typed in full is one ticker, not a subtraction
  const { before, word, after } = whole !== asTyped && !calculating ? { before: '', word: whole, after: '' } : at;
  const key = `${word}|${whole}`;

  useEffect(() => {
    if (!dialog.current!.open) dialog.current!.showModal();
    input.current!.focus(); // showModal would focus the close button
  }, []);

  useEffect(() => {
    if (!word) return;
    let wanted = true;
    const search = (q: string) => api<SearchResult[]>('GET', `/search?q=${encodeURIComponent(q)}`);
    const timer = setTimeout(async () => {
      try {
        const [part, all] = await Promise.all([search(word), calculating && typed.text.trim() !== word ? search(whole) : []]);
        if (!wanted) return;
        const names = named(all, whole).map((r) => ({ ...r, whole: true }));
        setFound({ key, results: [...names, ...part.filter((r) => !names.some((n) => n.symbol === r.symbol)).map((r) => ({ ...r, whole: false }))] });
        setProblem(null);
      } catch (e) { if (wanted) setProblem((e as Error).message); }
    }, 250);
    return () => { wanted = false; clearTimeout(timer); };
  }, [key, word, whole, calculating]);

  /** What was typed exactly and its share in .US, in the service's order (of T and T.US the one with prices is first), then what was opened last, then the rest as eToro sorts it */
  const rank = (r: Found) => {
    const exact = typedTicker(word).toUpperCase();
    if (r.whole || [exact, `${exact}.US`].includes(r.symbol.toUpperCase())) return -1;
    const at = recent.findIndex((x) => x.symbol === r.symbol);
    return at < 0 ? recent.length : at;
  };
  const all: Found[] = word ? [...found?.results ?? []].sort((a, b) => rank(a) - rank(b)) : recent.slice(0, MAX_RECENT).map((r) => ({ type: '', ...r, whole: false }));
  const types = [...new Set(all.map((r) => r.type).filter(Boolean))];
  const filter = types.includes(type) ? type : '';
  // eToro lists some shares twice
  const shown = all.filter((r, i) => (!filter || r.type === filter) && all.findIndex((x) => x.symbol === r.symbol) === i);
  // While a newer search is on its way, the keys must not use a result of the previous one
  const ready = !word || found?.key === key;
  const picked = shown[active];
  const withResult = (r: Found) => {
    const name = shownTicker(r.symbol);
    return r.whole ? { text: name.toUpperCase(), cursor: name.length } : { text: (before + name + after).toUpperCase(), cursor: (before + name).length };
  };
  const box = picked ? withResult(picked) : typed;
  const formula = parseFormula(typedTicker(withoutExchange(box.text)));

  useEffect(() => { document.getElementById(`ticker-${active}`)?.scrollIntoView({ block: 'nearest' }); }, [active]);
  // The cursor goes behind the inserted ticker
  useLayoutEffect(() => { if (document.activeElement === input.current) input.current!.setSelectionRange(box.cursor, box.cursor); }, [box.text, box.cursor]);

  const run = async (task: (symbol: string) => Promise<string | null>, symbol: string) => {
    if (busy || !symbol) return;
    setBusy(true);
    setProblem(await task(symbol));
    setBusy(false);
  };
  const edit = (text: string, cursor: number) => { setTyped({ text: text.toUpperCase(), cursor }); setActive(-1); setEntered(false); };
  /** In a calculation a click puts the ticker in, so that it can be continued */
  const click = (r: Found) => {
    if (r.whole || !calculating) { run(onChoose, r.symbol); return; }
    const next = withResult(r);
    edit(next.text, next.cursor);
    input.current!.focus();
  };
  /** Enter was pressed while the search was still running */
  const [entered, setEntered] = useState(false);
  const open = () => {
    if (!picked && !ready) { setEntered(true); return; }
    const same = (x: string) => x.toUpperCase().replace(/\s+/g, '') === whole.toUpperCase().replace(/\s+/g, '');
    const chosen = calculating ? (picked ? (picked.whole ? picked : null) : shown.find((r) => r.whole && (same(r.symbol) || same(r.name)))) : picked ?? shown[0];
    if (chosen) run(onChoose, chosen.symbol);
    else if (calculating && formula) run(onChoose, formula.text);
    else if (calculating) setProblem('This calculation is not complete.');
  };
  useEffect(() => {
    if (!entered || !(ready || problem)) return;
    setEntered(false);
    if (ready) open();
  });
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (ready) setActive((a) => Math.max(-1, Math.min(shown.length - 1, a + (e.key === 'ArrowDown' ? 1 : -1))));
    }
    if (e.key === 'Enter') { e.preventDefault(); open(); }
  };

  return (
    <dialog ref={dialog} className="tickers" aria-label={title} onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget) dialog.current!.close(); }}>
      <div className="tickers-body">
        <div className="panel-head">
          <h2>{title}</h2>
          <button className="plain" aria-label="Close" onClick={() => dialog.current!.close()}>✕</button>
        </div>
        <div className="set">
          <input ref={input} className="grow" type="text" role="combobox" aria-label="Search by symbol or name" aria-expanded="true" aria-controls="ticker-list"
            aria-activedescendant={picked ? `ticker-${active}` : undefined}
            placeholder="Symbol, name or formula, e.g. TSLA, Tesla or AAPL/SPY" autoComplete="off" spellCheck={false} maxLength={200}
            value={box.text} onChange={(e) => edit(e.target.value, e.target.selectionStart ?? e.target.value.length)} onKeyDown={onKeyDown} />
          {calculating && <button disabled={busy || !formula} onClick={() => run(onChoose, formula!.text)}>Open formula</button>}
        </div>
        {types.length > 1 && (
          <div className="set" role="group" aria-label="Type">
            {['', ...types].map((t) => (
              <button key={t} aria-pressed={filter === t} onClick={() => { setType(t); setActive(-1); }}>{t || 'All'}</button>
            ))}
          </div>
        )}
        {problem && <p className="problem" role="alert">{problem}<RequestLogLink text={problem} /></p>}
        {!word && shown.length > 0 && <p className="muted">Opened recently</p>}
        <ul id="ticker-list" role="listbox" aria-label="Instruments">
          {shown.map((r, i) => (
            <li key={r.symbol} id={`ticker-${i}`} role="option" aria-selected={i === active} onClick={() => click(r)}>
              <Logo symbol={r.symbol} size={20} />
              <b>{shownTicker(r.symbol)}</b>
              <span className="grow">{r.name}</span>
              <span className="muted">{r.type}</span>
              <span className="muted state">
                {listed.has(r.symbol) ? 'In list' : onAdd && !calculating
                  ? <button tabIndex={-1} disabled={busy} title="Add to the watchlist that is open" onClick={(e) => { e.stopPropagation(); run(onAdd, r.symbol); }}>+ List</button>
                  : r.symbol === current ? 'Open now' : ''}
              </span>
            </li>
          ))}
        </ul>
        {!shown.length && !problem && (
          <p className="muted">{!ready ? 'Searching…' : word ? `Nothing found for “${word}”.` : 'Type a symbol, a company name, or a formula such as AAPL/SPY.'}</p>
        )}
      </div>
    </dialog>
  );
}
