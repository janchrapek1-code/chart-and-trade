'use client';

import { useEffect, useRef, useState } from 'react';
import { assetOf } from '@/shared/assets';
import { shownTicker } from '@/shared/names';
import { checkLevels } from '@/shared/order';
import { lossAt, marginForStop, openingAmount, stopForMargin } from '@/shared/positions';
import type { MarketQuote, Position } from '@/shared/types';
import { api } from './api';
import { decimalsOf as priceDecimals } from '@/shared/geometry';
import { parseNumber } from './fields';
import { dollars, formatPrice, signed } from './numbers';
import SessionTag from './SessionTag';

interface Props {
  position: Position;
  /** The asset's other open positions */
  others: Position[];
  /** Start with the change also chosen for the other positions */
  withOthers: boolean;
  readOnly: boolean;
  cash?: number;
  quotes: Record<string, MarketQuote>;
  onClose: () => void;
  onDone: (text: string, error?: boolean) => void;
}

/** Decimals a price is given with, at least 2 */
const decimalsOf = (...prices: (number | undefined)[]) => {
  const known = prices.filter((n): n is number => n !== undefined && Number.isFinite(n));
  const places = priceDecimals(known);
  // Tiny prices need them all
  return known.some((n) => n !== 0 && Math.abs(n) < 0.001) ? places : Math.min(6, places);
};
const opened = (p: Position) => (p.opened ? new Date(p.opened).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'Position');

interface Step { p: Position; from: number; to: number; stop: number | null; problem: string | null }

/**
 * Changes the margin added to a position. eToro's API has no request for that: eToro moves money from the cash into a position
 * when its stop loss goes past the limit (shared/positions.ts), so the margin is changed by moving the stop loss.
 */
export default function MarginDialog({ position, others, withOthers, readOnly, cash, quotes, onClose, onDone }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const current = position.addedMargin ?? 0;
  const [text, setText] = useState(current.toFixed(2));
  /** The change of the stop loss, typed instead of the margin (the user's wish, 2026-12-21): null = the margin is typed */
  const [move, setMove] = useState<string | null>(null);
  const [unit, setUnit] = useState<'price' | '%'>('%');
  const [also, setAlso] = useState(withOthers && others.length > 0);
  const [reviewing, setReviewing] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!dialog.current!.open) dialog.current!.showModal();
    input.current!.select();
  }, []);

  /** Where a change of the stop loss puts it, or null without one */
  const moved = (p: Position, by: number) => {
    if (p.stopLoss === undefined) return null;
    const f = 10 ** decimalsOf(p.openRate, p.stopLoss);
    return Math.round((unit === '%' ? p.stopLoss * (1 + by / 100) : p.stopLoss + by) * f) / f;
  };
  const cents = (n: number) => Math.round(n * 100) / 100;
  const by = move === null ? undefined : move.trim() === '' ? 0 : parseNumber(move.replace('−', '-').replace('+', ''));
  const byValid = by !== undefined && Number.isFinite(by);
  const movedTo = byValid ? moved(position, by) : null;
  const wanted = move === null ? parseNumber(text) : movedTo === null ? undefined : by === 0 ? current : cents(marginForStop(position, movedTo));
  const valid = wanted !== undefined && Number.isFinite(wanted) && wanted >= 0;
  const change = valid ? cents(wanted - current) : 0;
  const quote = quotes[position.symbol];
  const price = quote && (position.side === 'buy' ? quote.bid : quote.ask);

  const plan = (p: Position, to: number): Step => {
    const from = p.addedMargin ?? 0;
    if (Math.abs(to - from) < 0.005) return { p, from, to, stop: null, problem: null };
    const stop = stopForMargin(p, to, decimalsOf(p.openRate, p.stopLoss));
    const q = quotes[p.symbol];
    const now = q && (p.side === 'buy' ? q.bid : q.ask);
    const problem = stop <= 0 ? 'The stop loss would be below zero.' : now !== undefined ? checkLevels(p.side, now, stop, p.takeProfit) : null;
    return { p, from, to, stop, problem };
  };
  /** A stop loss moved by hand is sent as it is, also where no margin comes with it */
  const planMove = (p: Position): Step => {
    const from = p.addedMargin ?? 0;
    const stop = moved(p, by!);
    if (stop === null || stop === p.stopLoss) return { p, from, to: from, stop: null, problem: null };
    const q = quotes[p.symbol];
    const now = q && (p.side === 'buy' ? q.bid : q.ask);
    const problem = stop <= 0 ? 'The stop loss would be below zero.' : now !== undefined ? checkLevels(p.side, now, stop, p.takeProfit) : null;
    return { p, from, to: cents(marginForStop(p, stop)), stop, problem };
  };
  const steps: Step[] = !valid ? [] : move !== null ? [planMove(position), ...(also ? others.map(planMove) : [])] : [
    plan(position, wanted),
    ...(also ? others.map((o) => plan(o, Math.max(0, cents((o.addedMargin ?? 0) + change)))) : []),
  ];
  const changes = steps.filter((s) => s.stop !== null);
  const needed = changes.reduce((n, s) => n + Math.max(0, s.to - s.from), 0);
  /** What a smaller margin gives back to the cash */
  const freed = changes.reduce((n, s) => n + Math.max(0, s.from - s.to), 0);
  const problem = !valid ? (move !== null ? 'Type by how much to change the stop loss, such as -5.' : 'Type an amount of $0 or more.')
    : changes.find((s) => s.problem)?.problem
      ?? (cash !== undefined && needed > cash + 0.005 ? `This needs ${dollars(needed)} from the cash, and ${dollars(cash)} is available.` : null);

  const close = () => dialog.current?.close();
  const send = async () => {
    setSending(true);
    setError(null);
    let done = 0;
    try {
      for (const s of changes) {
        await api('PUT', `/positions/${encodeURIComponent(s.p.positionId)}`, { stopLoss: s.stop, takeProfit: s.p.takeProfit });
        done++;
      }
      const sum = (f: (s: Step) => number) => dollars(changes.reduce((n, s) => n + f(s), 0));
      const margin = needed || freed ? `: added margin ${sum((s) => s.from)} → ${sum((s) => s.to)}${done > 1 ? ' in all' : ''}` : '';
      onDone(`${done === 1 ? 'Stop loss' : `${done} stop losses`} sent${margin}. eToro shows it in a few seconds.`);
    } catch (e) {
      const message = (e as Error).message;
      if (done) onDone(`${done} of ${changes.length} stop losses were sent, then: ${message}`, true);
      else { setError(message); setSending(false); setReviewing(false); }
    }
  };

  /** The value now, and below it the new one */
  const changed = (now: string, next: string | null) => (next === null ? now : <><span className="was">{now}</span><b className="next">{next}</b></>);
  const row = (s: Step, main: boolean) => {
    const stake = openingAmount(s.p) + s.to;
    const at = s.stop ?? s.p.stopLoss;
    return (
      <tr key={s.p.positionId} className={main ? 'chosen' : undefined}>
        <td className="when">{opened(s.p)}<SessionTag symbol={s.p.symbol} /></td>
        <td className="num">{dollars(openingAmount(s.p))}</td>
        <td className="num">{changed(dollars(s.from), s.stop !== null ? dollars(s.to) : null)}</td>
        <td className="num">{changed(s.p.stopLoss === undefined ? '–' : formatPrice(s.p.stopLoss), s.stop !== null ? formatPrice(s.stop) : null)}</td>
        <td className="num" title="Loss if the stop loss is reached, without fees, and its share of what is at stake">
          {at === undefined ? '–' : `${dollars(-lossAt(s.p, at))} (${signed((-lossAt(s.p, at) / stake) * 100, '%', 0)})`}
        </td>
      </tr>
    );
  };

  const onEnter = (e: { key: string }) => { if (e.key === 'Enter' && !problem && changes.length && !readOnly) (reviewing ? send() : setReviewing(true)); };
  const edited = () => { setReviewing(false); setError(null); };
  /** While the margin is typed: how far it moves the stop loss */
  const shownMove = () => {
    const stop = changes.find((s) => s.p.positionId === position.positionId)?.stop;
    if (stop === null || stop === undefined || position.stopLoss === undefined) return '';
    return unit === '%' ? ((stop / position.stopLoss - 1) * 100).toFixed(2) : String(Number((stop - position.stopLoss).toFixed(decimalsOf(position.openRate, position.stopLoss))));
  };

  return (
    <dialog ref={dialog} className="tickers margin" aria-label={`Margin of ${shownTicker(assetOf(position.symbol))}`} onClose={onClose}
      onClick={(e) => { if (e.target === e.currentTarget && !sending) close(); }}>
      <div className="tickers-body">
        <div className="panel-head">
          <h2>Margin · {shownTicker(assetOf(position.symbol))}<SessionTag symbol={position.symbol} /> {position.side === 'buy' ? 'long' : 'short'}{position.leverage && position.leverage !== 1 ? ` ×${position.leverage}` : ''}</h2>
          <button className="plain" aria-label="Close" disabled={sending} onClick={close}>✕</button>
        </div>
        <div className="set">
          <label>Added margin $ <input ref={input} inputMode="decimal" value={move === null ? text : valid ? wanted.toFixed(2) : ''} disabled={sending}
            onChange={(e) => { setText(e.target.value); setMove(null); edited(); }} onKeyDown={onEnter} /></label>
          {valid && change !== 0 && <span className="muted">{signed(change, '$')}</span>}
          {price !== undefined && <span className="muted grow-right">Price now {formatPrice(price)}</span>}
        </div>
        <div className="set">
          <label title={'Change stop loss by: instead of the margin. A minus moves the stop loss down, otherwise it moves up.\n% is of the stop loss price.'}>
            Change stop loss by <input inputMode="decimal" value={move ?? shownMove()} placeholder="0" disabled={sending || position.stopLoss === undefined}
              onChange={(e) => { setMove(e.target.value); edited(); }} onKeyDown={onEnter} />
          </label>
          <select aria-label="Unit of the stop loss change" value={unit} disabled={sending || position.stopLoss === undefined}
            onChange={(e) => { if (move !== null) setText(valid ? wanted.toFixed(2) : current.toFixed(2)); setUnit(e.target.value as 'price' | '%'); setMove(null); edited(); }}>
            <option value="%">%</option>
            <option value="price">price</option>
          </select>
          {position.stopLoss === undefined ? <span className="muted">No stop loss</span>
            : movedTo !== null && move !== null && by !== 0 && <span className="muted">to {formatPrice(movedTo)}</span>}
        </div>
        {others.length > 0 && (
          <label className="set">
            <input type="checkbox" checked={also} disabled={sending} onChange={(e) => { setAlso(e.target.checked); setReviewing(false); }} />
            {move !== null ? `Change the stop loss by the same ${unit === '%' ? 'percentage' : 'amount'} on` : `${change < 0 ? 'Remove' : 'Add'} the same amount${change ? ` (${dollars(Math.abs(change))})` : ''} ${change < 0 ? 'from' : 'to'}`} the other {others.length} {shownTicker(assetOf(position.symbol))} position{others.length > 1 ? 's' : ''}
          </label>
        )}
        <div className="grow table-wrap">
          <table>
            <thead><tr><th>Position</th><th className="num">Invested</th><th className="num">Added</th><th className="num">Stop loss</th><th className="num">Loss there</th></tr></thead>
            <tbody>{steps.map((s, i) => row(s, i === 0))}</tbody>
          </table>
        </div>
        <p className="muted">
          eToro has no request for adding margin: it moves money from the cash into a position when its stop loss goes past the limit,
          which is {position.side === 'buy' && (position.leverage ?? 1) === 1 ? 'the whole invested amount' : 'a loss of half the invested amount'}.
          So this moves the stop loss; the new one is rounded so no more is taken than shown. A smaller margin moves it closer, and eToro gives the money back.
        </p>
        {(error ?? problem) && <p className="problem" role="alert">{error ?? problem}</p>}
        {readOnly && <p className="problem">Your key has no write permission for the real account, so this only shows what would change.</p>}
        <div className="set margin-actions">
          {(needed > 0 || freed > 0) && (
            <span className="muted">
              {needed > 0 && `From the cash: ${dollars(needed)}${cash !== undefined ? ` of ${dollars(cash)}` : ''}`}
              {needed > 0 && freed > 0 && ' · '}
              {freed > 0 && `Back to the cash: ${dollars(freed)}${cash !== undefined ? `, then ${dollars(cash + freed - needed)} available` : ''}`}
            </span>
          )}
          <button disabled={sending} onClick={close}>Cancel</button>
          {reviewing
            ? <button className="primary" disabled={sending || !!problem} onClick={send}>{sending ? 'Sending…' : `Confirm ${changes.length} stop loss${changes.length > 1 ? 'es' : ''}`}</button>
            : <button className="primary" disabled={readOnly || !!problem || !changes.length} onClick={() => setReviewing(true)}>Review</button>}
        </div>
      </div>
    </dialog>
  );
}
