'use client';

import { useEffect, useRef, useState } from 'react';
import { assetOf } from '@/shared/assets';
import { shownTicker } from '@/shared/names';
import { guessTvSymbol, sameTicker, withoutExchange } from '@/shared/tradingview';
import { DRAWINGS_FORMAT, NOTES_FORMAT } from '@/shared/tvImport';
import { WATCHLISTS_FORMAT } from '@/shared/tvWatchlist';
import type { AppState, ImportResult, WatchlistImport } from '@/shared/types';
import { api } from './api';

interface Props {
  state: AppState;
  /** Makes an instrument known to the app and opens it; resolves to a problem, or null */
  onAdd: (symbol: string) => Promise<string | null>;
  onDone: (text: string, symbol?: string, list?: string) => void;
  onClose: () => void;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

export default function ImportDialog({ state, onAdd, onDone, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const [data, setData] = useState<any>(null);
  const [symbol, setSymbol] = useState('');
  const [lists, setLists] = useState<WatchlistImport | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [result, setResult] = useState<ImportResult | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!dialog.current!.open) dialog.current!.showModal();
    box.current!.focus();
  }, []);

  const isDrawings = data?.format === DRAWINGS_FORMAT;
  const isLists = data?.format === WATCHLISTS_FORMAT;
  const source: string = isDrawings ? String(data.symbol) : '';
  const ticker = withoutExchange(source);
  const matches = (s: string) => sameTicker(state.tvSymbols[s] ?? guessTvSymbol(s), source);
  const match = source ? state.instruments.find((i) => assetOf(i.symbol) === i.symbol && matches(i.symbol))?.symbol ?? '' : '';
  useEffect(() => { setSymbol(match); }, [match, data]);

  // Show what would happen before anything is saved
  useEffect(() => {
    setResult(null);
    setLists(null);
    if (!data || (isDrawings && !symbol)) return;
    let current = true;
    if (isLists) {
      api<WatchlistImport>('POST', '/import/watchlists', { data }).then((r) => {
        if (!current) return;
        setLists(r);
        // The second time, only what was imported before
        setChosen(new Set((r.lists.some((l) => l.exists) ? r.lists.filter((l) => l.exists) : r.lists).map((l) => l.key)));
        setProblem(null);
      }, (e) => { if (current) setProblem((e as Error).message); });
      return () => { current = false; };
    }
    api<ImportResult>('POST', '/import', { symbol: symbol || undefined, data, preview: true })
      .then((r) => { if (current) { setResult(r); setProblem(null); } }, (e) => { if (current) setProblem((e as Error).message); });
    return () => { current = false; };
  }, [data, symbol, isDrawings, isLists]);

  const take = (text: string) => {
    setProblem(null);
    setData(null);
    if (!text.trim()) return;
    try {
      const parsed = JSON.parse(text);
      if (parsed?.format !== DRAWINGS_FORMAT && parsed?.format !== NOTES_FORMAT && parsed?.format !== WATCHLISTS_FORMAT) throw new Error();
      setData(parsed);
    } catch { setProblem('This was not copied with one of this app’s buttons on TradingView.'); }
  };
  const run = async () => {
    setBusy(true);
    try {
      if (isLists) {
        const r = await api<WatchlistImport>('POST', '/import/watchlists', { data, keys: [...chosen] });
        const done = r.lists.filter((l) => chosen.has(l.key));
        onDone(`Imported: ${plural(done.length, 'watchlist')}${r.flags ? ` and ${plural(r.flags, 'flag')}` : ''}.`, undefined, done[0]?.name);
        return;
      }
      const r = await api<ImportResult>('POST', '/import', { symbol: symbol || undefined, data });
      onDone(`Imported: ${plural(r.added, 'new ' + r.kind)}, ${r.updated} updated.`, symbol || undefined);
    } catch (e) { setProblem((e as Error).message); setBusy(false); }
  };

  const reasons = new Map<string, number>();
  for (const s of result?.skipped ?? []) {
    const line = `${s.name.replaceAll('_', ' ')}: ${s.reason}`;
    reasons.set(line, (reasons.get(line) ?? 0) + 1);
  }

  return (
    <dialog ref={dialog} className="tickers" aria-label="Import" onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) dialog.current!.close(); }}>
      <div className="tickers-body import">
        <div className="panel-head">
          <h2>Import</h2>
          <button className="plain" aria-label="Close" onClick={() => dialog.current!.close()}>✕</button>
        </div>
        <ol>
          <li>Once: <a href="/tradingview-copy-drawings.user.js" target="_blank" rel="noopener">install the copy script</a> in Violentmonkey.</li>
          <li>On a TradingView chart, click <b>Copy drawings</b> (this ticker), <b>Copy notes</b> (all tickers) or <b>Copy watchlists</b> (all lists and flags).</li>
          <li>Click the box below and press Ctrl+V.</li>
        </ol>
        {/* The pasted text can be very long, so it is taken without being displayed */}
        <textarea ref={box} aria-label="Paste here" rows={2} value="" placeholder={data ? `Pasted: ${isDrawings ? `drawings of ${source}` : isLists ? 'watchlists' : 'notes'}. Paste again to replace.` : 'Paste here'}
          onPaste={(e) => { e.preventDefault(); take(e.clipboardData.getData('text')); }} onChange={(e) => take(e.target.value)} />
        {problem && <p className="problem" role="alert">{problem}</p>}
        {isDrawings && (
          <label>Draw on{' '}
            <select value={symbol} onChange={(e) => setSymbol(e.target.value)}>
              <option value="" disabled>Choose a ticker…</option>
              {state.instruments.filter((i) => assetOf(i.symbol) === i.symbol).sort((a, b) => shownTicker(a.symbol).localeCompare(shownTicker(b.symbol))).map((i) => <option key={i.symbol} value={i.symbol}>{shownTicker(i.symbol)}</option>)}
            </select>
            {!match && <button disabled={busy} onClick={async () => { setBusy(true); setProblem(await onAdd(ticker)); setBusy(false); }}>Use {ticker}</button>}
          </label>
        )}
        {isDrawings && symbol && !matches(symbol) && <p className="warn">These were drawn on {source}, not on {shownTicker(symbol)}. The prices may not fit.</p>}
        {isLists && !lists && !problem && <p className="muted">Looking up the tickers on eToro…</p>}
        {lists && <>
          <div className="set">
            <span className="muted">Choose the lists to import.</span>
            <button onClick={() => setChosen(new Set(lists.lists.map((l) => l.key)))}>All</button>
            <button onClick={() => setChosen(new Set())}>None</button>
          </div>
          <div className="notes grow">
            {lists.lists.map((l) => (
              <label key={l.key}>
                <input type="checkbox" checked={chosen.has(l.key)} onChange={(e) => setChosen((old) => { const next = new Set(old); if (e.target.checked) next.add(l.key); else next.delete(l.key); return next; })} />
                {' '}<b>{l.name}</b> <span className="muted">{plural(l.items, 'ticker')}{l.sections ? `, ${plural(l.sections, 'section')}` : ''}{l.missing ? `, ${l.missing} without a price on eToro` : ''}{l.exists ? ' (update)' : ''}</span>
              </label>
            ))}
          </div>
          <p className="muted">{lists.flags ? `${plural(lists.flags, 'flag')} will be imported too. ` : ''}Tickers without a price on eToro stay in the list and open on TradingView.{lists.lists.some((l) => l.exists) ? ' Updating replaces what is in those lists in this app.' : ''}</p>
        </>}
        {result && (
          <div className="notes grow">
            <p><b>{plural(result.added, `new ${result.kind}`)}</b>, {result.updated} to update{result.kind === 'note' ? `, ${result.unchanged} already up to date` : ''}.</p>
            {result.kind === 'drawing' && result.updated > 0 && <p className="muted">Updating replaces changes you made to those drawings in this app.</p>}
            {result.remarks.map((r) => <p key={r} className="muted">{r}</p>)}
            {reasons.size > 0 && <p>Not imported:</p>}
            {reasons.size > 0 && <ul>{[...reasons].map(([line, n]) => <li key={line}>{n} × {line}</li>)}</ul>}
          </div>
        )}
        <div className="actions"><button className="buy" disabled={busy || (isLists ? !lists || !chosen.size : !result || result.added + result.updated === 0)} onClick={run}>{busy ? 'Working…' : 'Import'}</button></div>
      </div>
    </dialog>
  );
}
