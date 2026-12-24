'use client';

import { RequestLogLink } from './RequestLogLink';
import { useEffect, useState } from 'react';
import { assetOf, sessionHint, sessionLabel } from '@/shared/assets';
import { shownTicker } from '@/shared/names';
import { checkLevels, checkOrder, defaultStopLoss, defaultTakeProfit, LARGE_ORDER, needsStop } from '@/shared/order';
import type { Leverages, Mode, OrderRequest, Quote, Side } from '@/shared/types';
import { api, ApiError } from './api';
import { parseNumber } from './fields';
import { dollars, places } from './numbers';
import { Fold } from './Layout';
import { priceText } from '@/shared/decimals';

type Field = 'trigger' | 'amount' | 'leverage' | 'stopLoss' | 'takeProfit' | 'alarm';
export interface Ticket extends Record<Field, string> {
  /** Stays the same as long as this ticket is open */
  key: string;
  requestId: string;
  symbol: string;
  side: Side;
  /** Where its lines start on the chart, in UTC seconds */
  start: number;
  /** What is being modified, with the values it had. Missing = a new order. */
  target?: { kind: 'order' | 'position' | 'waiting'; id: string; before: Record<Field, string>; auto: boolean };
  /** In the waiting list: filled by the app once the price is reached */
  auto: boolean;
  /** The take profit follows the trigger price and leverage (eToro's default) until it is changed by hand */
  autoTp?: boolean;
  /** The stop loss does so too, where eToro requires one: as far away as it can be without added margin */
  autoSl?: boolean;
}
/** Shown if eToro can't be asked which it allows */
const USUAL_LEVERAGES = [1, 2, 5, 10, 20];

/** The leverage of the last order placed or put in the waiting list */
export const LEVERAGE_KEY = 'etoro-trading-leverage';
export const lastLeverage = () => (typeof localStorage === 'undefined' ? '1' : localStorage.getItem(LEVERAGE_KEY) ?? '1');

interface Props {
  ticket: Ticket;
  mode: Mode;
  maxOrderUsd: number;
  /** Of the ticker's prices, for the default take profit */
  decimals: number;
  cash?: number;
  quote?: Quote;
  onChange: (t: Ticket) => void;
  onSending: (sending: boolean) => void;
  onClose: () => void;
  onDone: (tab: 'orders' | 'positions' | 'waiting', text: string, error?: boolean) => void;
}

export default function OrderTicket({ ticket, mode, maxOrderUsd, decimals, cash, quote, onChange, onSending, onClose, onDone }: Props) {
  // Reviewing holds the exact ticket that was reviewed, so any later change (typing or dragging) cancels the review
  const [reviewed, setReviewed] = useState<Ticket | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reviewing = reviewed === ticket;
  const [folded, setFolded] = useState(false);

  const { symbol, target } = ticket;
  const kind = target?.kind;
  const buy = ticket.side === 'buy';
  // Empty = no leverage
  const lever = parseNumber(ticket.leverage) ?? 1;
  // The default take profit moves with the trigger price and leverage, wherever they are changed (also by dragging the line)
  const autoTp = ticket.autoTp && !target ? defaultTakeProfit(ticket.side, parseNumber(ticket.trigger) ?? NaN, lever, decimals) : undefined;
  const autoText = autoTp === undefined ? undefined : autoTp.toFixed(decimals);
  const [allowed, setAllowed] = useState<{ key: string; options: Leverages['options'] | null } | null>(null);
  const allowedKey = `${symbol}|${ticket.side}`;
  useEffect(() => {
    if (kind === 'position') return;
    let current = true;
    api<Leverages>('GET', `/leverages?symbol=${encodeURIComponent(symbol)}&side=${ticket.side}`)
      .then((r) => { if (current) setAllowed({ key: allowedKey, options: r.options.length ? r.options : null }); }, () => { if (current) setAllowed({ key: allowedKey, options: null }); });
    return () => { current = false; };
  }, [allowedKey, kind, symbol, ticket.side]);
  const options = allowed?.key === allowedKey ? allowed.options : null;
  const asset = assetOf(symbol);
  /** Other listings of the asset, which a new order can be for */
  const [listings, setListings] = useState<{ asset: string; list: { symbol: string; label: string }[] } | null>(null);
  useEffect(() => {
    if (target) return;
    let current = true;
    api<{ symbol: string; label: string }[]>('GET', `/variants?symbol=${encodeURIComponent(asset)}`).then((list) => { if (current) setListings({ asset, list }); }, () => { /* only the 24/5 one */ });
    return () => { current = false; };
  }, [asset, target]);
  const variants = listings?.asset === asset ? listings.list : [];
  const option = options?.find((o) => o.leverage === lever);
  // The leverage of the last order may not be allowed here: the nearest lower one
  const nearest = options && !option && !target ? [...options].sort((a, b) => a.leverage - b.leverage).reduce((best, o) => (o.leverage <= lever ? o : best), options[0]).leverage : null;
  const autoSl = ticket.autoSl && !target ? defaultStopLoss(ticket.side, parseNumber(ticket.trigger) ?? NaN, lever, decimals, option?.maxLoss) : undefined;
  const autoStop = ticket.autoSl && !target ? (autoSl === undefined ? '' : autoSl.toFixed(decimals)) : undefined;
  useEffect(() => {
    const change = {
      ...(autoText !== undefined && autoText !== ticket.takeProfit ? { takeProfit: autoText } : {}), ...(autoStop !== undefined && autoStop !== ticket.stopLoss ? { stopLoss: autoStop } : {}),
      ...(nearest !== null ? { leverage: String(nearest) } : {}),
    };
    if (Object.keys(change).length) onChange({ ...ticket, ...change });
  }, [autoText, autoStop, nearest, ticket, onChange]);
  const order: OrderRequest = {
    requestId: ticket.requestId, symbol, side: ticket.side,
    triggerRate: parseNumber(ticket.trigger) ?? NaN, amount: parseNumber(ticket.amount) ?? NaN,
    ...(lever !== 1 ? { leverage: lever } : {}),
    stopLoss: parseNumber(ticket.stopLoss), takeProfit: parseNumber(ticket.takeProfit),
    ...(ticket.alarm.trim() && kind !== 'position' ? { alarm: parseNumber(ticket.alarm) } : {}),
  };
  // A position is compared with the price at which it would be closed, an order with the one at which it would open
  const current = quote && (buy === (kind === 'position') ? quote.bid : quote.ask);
  const changed = target ? (Object.keys(target.before) as Field[]).filter((f) => parseNumber(ticket[f]) !== parseNumber(target.before[f])) : [];
  const unchanged = target && !changed.length && ticket.auto === target.auto;
  /** The broker doesn't know alarms, so its order can stay */
  const onlyAlarm = kind === 'order' && changed.length === 1 && changed[0] === 'alarm';
  const problem = unchanged ? 'Change a value to continue.'
    : kind !== 'position' ? checkOrder(order, maxOrderUsd)
    : current ? checkLevels(ticket.side, current, order.stopLoss, order.takeProfit)
    : [order.stopLoss, order.takeProfit].some((n) => n !== undefined && !(n > 0)) ? 'Prices must be above zero.' : null;
  const distance = current ? ((order.triggerRate - current) / current) * 100 : NaN;
  const where = mode === 'sim' ? 'simulated' : mode === 'real' ? 'eToro real' : 'eToro demo';
  const word = buy ? 'Buy' : 'Short';
  // Changing an order frees the money it holds
  const available = cash === undefined ? undefined : cash + (kind === 'order' ? parseNumber(target!.before.amount) ?? 0 : 0);
  const tooMuch = kind !== 'position' && available !== undefined && order.amount > available;

  const field = (label: string, name: Field, placeholder = '') => (
    <label>
      {label}
      <input inputMode="decimal" value={ticket[name]} placeholder={placeholder} disabled={sending}
        onChange={(e) => { setError(null); onChange({ ...ticket, [name]: e.target.value, ...(name === 'takeProfit' ? { autoTp: false } : name === 'stopLoss' ? { autoSl: false } : {}) }); }} />
    </label>
  );

  const run = async (task: () => Promise<void>) => {
    setSending(true);
    onSending(true);
    setError(null);
    try {
      await task();
      onSending(false);
    } catch (e) {
      onSending(false);
      setError((e as Error).message);
      setReviewed(null);
      // A definite refusal may be corrected and sent as a new order. If the outcome is unknown, keep the id so it can't be doubled.
      if (e instanceof ApiError && !e.outcomeUnknown) onChange({ ...ticket, requestId: crypto.randomUUID() });
      setSending(false);
    }
  };
  const send = () => run(async () => {
    if (kind === 'position') {
      await api('PUT', `/positions/${encodeURIComponent(target!.id)}`, { stopLoss: order.stopLoss, takeProfit: order.takeProfit });
      onDone('positions', 'Change sent.');
    } else if (onlyAlarm) {
      await api('PUT', `/orders/${encodeURIComponent(target!.id)}/alarm`, { alarm: order.alarm });
      onDone('orders', order.alarm ? `The alarm at ${order.alarm} is set once the order is filled.` : 'The order has no alarm now.');
    } else if (kind === 'order') {
      const { problem: refused } = await api<{ problem?: string }>('PUT', `/orders/${encodeURIComponent(target!.id)}`, order);
      if (refused) onDone('waiting', refused, true);
      else onDone('orders', 'The old order was cancelled and the changed one was sent.');
    } else {
      await api('POST', '/orders', order);
      localStorage.setItem(LEVERAGE_KEY, String(lever));
      onDone('orders', 'Order sent. Once confirmed, it waits until the price touches the line.');
    }
  });
  const keep = () => run(async () => {
    const body = { ...order, ...(ticket.auto ? { auto: true } : {}) };
    if (kind === 'waiting') await api('PUT', `/waiting/${target!.id}`, body);
    else await api('POST', '/waiting', body);
    if (!target) localStorage.setItem(LEVERAGE_KEY, String(lever));
    onDone('waiting', kind === 'waiting' ? 'Changes saved.' : ticket.auto ? 'Added to your waiting list. The app places it once the price is reached and there is enough money, while it is running.' : 'Added to your waiting list. It is not sent to the broker until you place it.');
  });

  const what = kind === 'position' ? 'position' : kind === 'waiting' ? 'waiting order' : 'order';
  return (
    <section className={`panel ticket ${folded ? 'folded' : ''}`} aria-label="Order ticket">
      <div className="panel-head">
        <h2><Fold folded={folded} onFold={() => setFolded(!folded)} name="Order ticket">{target ? `Modify ${word.toLowerCase()} ${what}: ${shownTicker(symbol)}` : `${word} ${shownTicker(symbol)}`}</Fold></h2>
        <button className="plain" onClick={onClose} disabled={sending} aria-label="Close order ticket">✕</button>
      </div>
      <div hidden={folded}>
      {!target && variants.length > 0 && (
        <div className="levers" role="group" aria-label="Which of eToro's listings to trade">
          {[{ symbol: asset, label: '24/5' }, ...variants].map((v) => (
            <button key={v.symbol} type="button" aria-pressed={v.symbol === symbol} disabled={sending} title={`${v.symbol}${v.symbol === asset ? ': the usual one' : `: ${sessionHint(v.label).toLowerCase()}`}`}
              onClick={() => { setError(null); onChange({ ...ticket, symbol: v.symbol }); }}>{v.label}</button>
          ))}
        </div>
      )}
      {sessionLabel(symbol) === 'RTH' && kind !== 'position' && <p className="muted">RTH: it can only be filled in regular trading hours.</p>}
      {kind !== 'position' && field('Trigger price', 'trigger')}
      {kind !== 'position' && field('Amount (USD)', 'amount')}
      {mode === 'real' && <p className="warn">Real account: this uses real money.</p>}
      {kind !== 'position' && order.amount > LARGE_ORDER && <p className="warn" role="alert">This is more than ${LARGE_ORDER}.</p>}
      {kind !== 'position' && (
        <div className="levers" role="group" aria-label="Leverage" title={options ? undefined : 'eToro could not be asked which leverages it allows here, so these are the usual ones'}>
          {[...new Set([...(options?.map((o) => o.leverage) ?? USUAL_LEVERAGES), ...(target ? [lever] : [])])].sort((a, b) => a - b).map((n) => (
            <button key={n} type="button" aria-pressed={lever === n} disabled={sending} onClick={() => { setError(null); onChange({ ...ticket, leverage: String(n) }); }}>×{n}</button>
          ))}
        </div>
      )}
      {kind !== 'position' && option && order.amount < option.minAmount && <p className="warn">eToro&apos;s lowest amount here is ${option.minAmount}.</p>}
      {kind !== 'position' && lever > 1 && Number.isFinite(order.amount) && <p className="muted">Position worth {dollars(order.amount * lever)}; a move of {(100 / lever).toFixed(1)}% against it loses the whole amount.</p>}
      {field('Stop loss', 'stopLoss', needsStop(ticket.side, kind === 'position' ? 1 : lever) ? 'required' : kind === 'position' ? 'none' : 'optional')}
      {autoSl !== undefined && <p className="muted">Stop loss: the largest loss without added margin, {((option?.maxLoss ?? 0.5) * 100).toFixed(0)}% of the amount.</p>}
      {field('Take profit', 'takeProfit', kind === 'position' ? 'none' : 'optional')}
      {ticket.autoTp && !target && autoTp !== undefined && <p className="muted">Take profit: {ticket.side === 'buy' || autoTp > 1 / 10 ** decimals ? 'a profit of 10× the amount, as on eToro' : 'the lowest price, as eToro does for shorts that can’t make 10× the amount'}.</p>}
      {kind !== 'position' && field('Alarm, once filled', 'alarm', 'none')}
      {kind === 'position' && current && <p className="muted">Price now {priceText(current)}.</p>}
      {kind !== 'position' && Number.isFinite(distance) && (
        <p className="muted">Price now {current === undefined ? '' : priceText(current)}; the line is {Math.abs(distance).toFixed(places(distance))}% {distance >= 0 ? 'above' : 'below'} it.</p>
      )}
      {tooMuch && kind !== 'waiting' && <p className="warn">This is more than your available {dollars(available!)}.{target ? '' : ' You can keep it in the waiting list.'}</p>}
      {error && <p className="problem" role="alert">{error}<RequestLogLink text={error} /></p>}
      {reviewing ? (
        <>
          {kind === 'position' ? (
            <p>Set the stop loss to <b>{order.stopLoss ?? 'none'}</b> and the take profit to <b>{order.takeProfit ?? 'none'}</b>.</p>
          ) : (
            <p>
              {word} <b>${order.amount}</b> of <b>{shownTicker(symbol)}</b> at market once the price touches <b>{priceText(order.triggerRate)}</b>.
              {' '}{lever > 1 ? <>Leverage <b>×{lever}</b>, so the position is worth {dollars(order.amount * lever)}.</> : 'No leverage.'} Stop loss {order.stopLoss ?? 'none'}, take profit {order.takeProfit ?? 'none'}{order.alarm ? `, then an alarm at ${order.alarm}` : ''}. The fill price can differ from the line.
            </p>
          )}
          {kind === 'order' && !onlyAlarm && <p className="muted">The old order is cancelled first, then the changed one is placed. This can take up to half a minute, with no order active in between.</p>}
          <div className="actions">
            {/* a double-click on Review must not send anything */}
            <button className={buy ? 'buy' : 'sell'} onClick={(e) => { if (e.detail < 2) send(); }} disabled={sending}>
              {sending ? 'Sending…' : target ? `Change ${where} ${what}` : `Place ${where} order`}
            </button>
            <button onClick={() => setReviewed(null)} disabled={sending}>Back</button>
          </div>
        </>
      ) : (
        <>
          {problem && <p className="muted">{problem}</p>}
          {(!target || kind === 'waiting') && (
            <label className="check" title="While the app is running. It opens the position at the market price.">
              <input type="checkbox" checked={ticket.auto} disabled={sending} onChange={(e) => onChange({ ...ticket, auto: e.target.checked })} /> In the waiting list: fill automatically when the price is reached
            </label>
          )}
          <div className="actions">
            {kind === 'waiting'
              ? <button disabled={!!problem || sending} onClick={keep}>Save changes</button>
              : <button className={buy ? 'buy' : 'sell'} disabled={!!problem || sending} onClick={() => setReviewed(ticket)}>Review {target ? 'change' : 'order'}</button>}
            {!target && <button disabled={!!problem || sending} onClick={keep}>Add to waiting list</button>}
          </div>
        </>
      )}
      </div>
    </section>
  );
}
