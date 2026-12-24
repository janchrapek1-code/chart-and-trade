'use client';

import { useEffect, useState } from 'react';
import { dayOf, TRANSFERS_EVENT, transferTotals, type ShownTransfer, type TransferKind, type TransfersView } from '@/shared/transfers';
import type { Mode } from '@/shared/types';
import { api } from './api';
import { dollars } from './numbers';
import StatementImport from './StatementImport';

/** What the form holds while a transfer is entered or changed: text, as typed */
interface Draft { id?: string; time: string; kind: TransferKind; amount: string; currency: string; rate: string; note: string }

const today = () => new Date().toISOString().slice(0, 10);
const blank = (): Draft => ({ time: today(), kind: 'deposit', amount: '', currency: 'USD', rate: '', note: '' });
const amountText = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const rateText = new Intl.NumberFormat('en-US', { minimumFractionDigits: 4, maximumFractionDigits: 6 });
/** Decimal commas are typed too */
const number = (text: string) => (text.trim() === '' ? null : Number(text.replace(/\s/g, '').replace(',', '.')));

const ETORO_MONEY = 'Read from eToro Money, the only transfers eToro\'s API reports. They can\'t be changed here. Their dollars are eToro\'s close of the currency on that day, or the exact amount of an imported account statement.';

/**
 * Deposits and withdrawals of the shown account. eToro's API has no list of card or bank deposits, so they are entered here
 * by hand; eToro Money's transfers are listed beside them. The Excel export counts all of them.
 */
export default function Transfers({ mode, onMessage }: { mode: Mode; onMessage: (text: string, error?: boolean) => void }) {
  const [view, setView] = useState<TransfersView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  /** A transfer whose ✕ was clicked once: the second click deletes it */
  const [asking, setAsking] = useState<string | null>(null);

  useEffect(() => {
    let current = true;
    setView(null);
    setDraft(null);
    api<TransfersView>('GET', '/transfers').then((v) => { if (current) { setView(v); setProblem(null); } }, (e) => current && setProblem((e as Error).message));
    return () => { current = false; };
  }, [mode]);
  useEffect(() => {
    const heard = (e: Event) => setView((e as CustomEvent<TransfersView>).detail);
    window.addEventListener(TRANSFERS_EVENT, heard);
    return () => window.removeEventListener(TRANSFERS_EVENT, heard);
  }, []);
  useEffect(() => {
    if (!asking) return;
    const timer = setTimeout(() => setAsking(null), 4000);
    return () => clearTimeout(timer);
  }, [asking]);

  const save = async () => {
    if (!draft) return;
    const amount = number(draft.amount);
    const rate = number(draft.rate);
    const currency = draft.currency.trim().toUpperCase() || 'USD';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.time)) return onMessage('Enter the day of the transfer.', true);
    if (amount === null || !(amount > 0)) return onMessage('Enter the amount, more than 0.', true);
    if (!/^[A-Z]{3}$/.test(currency)) return onMessage('The currency is three letters, such as USD, EUR or PLN.', true);
    if (rate !== null && !(rate > 0)) return onMessage('The rate is dollars for one unit of the currency, more than 0, or empty.', true);
    setSaving(true);
    try {
      setView(await api<TransfersView>('PUT', '/transfers', { id: draft.id, time: draft.time, kind: draft.kind, amount, currency, rate: currency === 'USD' ? null : rate, note: draft.note }));
      setDraft(null);
    } catch (e) {
      onMessage((e as Error).message, true);
    } finally {
      setSaving(false);
    }
  };
  const remove = async (t: ShownTransfer) => {
    if (asking !== t.id) return setAsking(t.id);
    setAsking(null);
    try {
      setView(await api<TransfersView>('DELETE', `/transfers/${encodeURIComponent(t.id)}`));
    } catch (e) {
      onMessage((e as Error).message, true);
    }
  };
  const edit = (t: ShownTransfer) => setDraft({ id: t.id, time: dayOf(t), kind: t.kind, amount: String(t.amount), currency: t.currency, rate: t.rate ? String(t.rate) : '', note: t.note ?? '' });

  const editor = (d: Draft) => {
    const set = (part: Partial<Draft>) => setDraft({ ...d, ...part });
    const keys = (e: React.KeyboardEvent) => { if (e.key === 'Enter') save(); else if (e.key === 'Escape') setDraft(null); };
    return (
      <tr key={d.id ?? 'new'} className="transfer-edit" onKeyDown={keys}>
        <td><input type="date" value={d.time} max={today()} onChange={(e) => set({ time: e.target.value })} aria-label="Day" /></td>
        <td>
          <select value={d.kind} onChange={(e) => set({ kind: e.target.value as TransferKind })} aria-label="Type">
            <option value="deposit">Deposit</option><option value="withdrawal">Withdrawal</option>
          </select>
        </td>
        <td className="num"><input className="amount" inputMode="decimal" value={d.amount} placeholder="0.00" autoFocus onChange={(e) => set({ amount: e.target.value })} aria-label="Amount" /></td>
        <td><input className="currency" value={d.currency} maxLength={3} onChange={(e) => set({ currency: e.target.value.toUpperCase() })} aria-label="Currency" /></td>
        <td className="num">
          {d.currency.toUpperCase() !== 'USD' && (
            <input className="rate" inputMode="decimal" value={d.rate} placeholder="eToro's" onChange={(e) => set({ rate: e.target.value })} aria-label="Rate to $"
              title="Dollars for one unit of the currency, as on your statement. Empty: eToro's close of the currency on that day." />
          )}
        </td>
        <td />
        <td><input className="note" value={d.note} maxLength={500} placeholder="Note, e.g. card or bank" onChange={(e) => set({ note: e.target.value })} aria-label="Note" /></td>
        <td>
          <button onClick={save} disabled={saving}>{saving ? 'Saving…' : 'Save'}</button>
          <button className="plain" onClick={() => setDraft(null)}>Cancel</button>
        </td>
      </tr>
    );
  };

  if (problem) return <p className="muted">{`The transfers can't be read: ${problem}`}</p>;
  if (!view) return <span className="muted">Loading…</span>;
  const sums = transferTotals(view.list);
  const adding = draft && !draft.id;
  return (
    <>
      <div className="history-head">
        <div className="sums" role="group" aria-label="Transfers">
          <span>Deposited <b>{dollars(sums.deposited)}</b></span>
          <span>Withdrawn <b>{dollars(sums.withdrawn)}</b></span>
          <span title="Deposited − withdrawn">Net <b>{dollars(sums.net)}</b></span>
        </div>
        {!adding && <button onClick={() => setDraft(blank())}>+ Add</button>}
        <StatementImport mode={mode} onMessage={onMessage} />
        {sums.unknown > 0 && <span className="muted">{`${sums.unknown} without a rate to $ ${sums.unknown === 1 ? 'isn\'t' : 'aren\'t'} counted`}</span>}
        {view.problem && <span className="muted" title={view.problem}>eToro Money&apos;s transfers can&apos;t be read at the moment</span>}
      </div>
      {!view.list.length && !adding && (
        <p className="muted">No deposits or withdrawals yet. eToro&apos;s API doesn&apos;t report deposits by card or bank, so add them here with + Add or Import statement (eToro's account statement, from its website): the Excel export counts them for the gain since the first deposit.</p>
      )}
      {(view.list.length > 0 || adding) && (
        <table className="transfers">
          <thead><tr>
            <th>Day</th><th>Type</th><th className="num">Amount</th><th>Currency</th>
            <th className="num" title="Dollars for one unit of the currency: as entered, else eToro's close of the currency on that day">Rate to $</th>
            <th className="num">Amount ($)</th><th>Note</th><th />
          </tr></thead>
          <tbody>
            {adding && editor(draft)}
            {view.list.map((t) => (draft?.id === t.id ? editor(draft) : (
              <tr key={t.id} onDoubleClick={(e) => t.source === 'manual' && !(e.target as Element).closest('button') && edit(t)}>
                <td>{dayOf(t)}</td>
                <td className={t.kind === 'deposit' ? 'up' : 'down'}>{t.kind === 'deposit' ? 'Deposit' : 'Withdrawal'}</td>
                <td className="num">{amountText.format(t.amount)}</td>
                <td>{t.currency}</td>
                <td className="num" title={t.currency === 'USD' ? undefined : t.rate ? 'Entered by you' : t.usedRate ? 'eToro\'s close of the currency on that day' : 'No rate known: double-click to enter it'}>
                  {t.currency === 'USD' ? '' : t.usedRate ? rateText.format(t.usedRate) : '–'}
                </td>
                <td className="num">{t.usd === null ? '–' : `${t.kind === 'withdrawal' ? '−' : ''}${dollars(t.usd)}`}</td>
                <td className="note" title={t.source === 'etoro-money' ? ETORO_MONEY : t.note}>{t.source === 'etoro-money' ? <span className="muted">eToro Money</span> : t.note}</td>
                <td>
                  {t.source === 'manual' && (
                    <>
                      <button className="plain" title="Change it. Double-click on the row does the same." onClick={() => edit(t)}>✎</button>
                      <button className="plain" title={asking === t.id ? 'Click again to delete it' : 'Delete it'} onClick={() => remove(t)}>{asking === t.id ? 'Delete?' : '✕'}</button>
                    </>
                  )}
                </td>
              </tr>
            )))}
          </tbody>
        </table>
      )}
    </>
  );
}
