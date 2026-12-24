'use client';

import { useRef, useState } from 'react';
import { parseStatement, wholeYear } from '@/shared/statement';
import { TRANSFERS_EVENT, type TransfersView } from '@/shared/transfers';
import type { Mode } from '@/shared/types';
import { api } from './api';

const ACCOUNT: Record<Mode, string> = { real: 'real', demo: 'demo', sim: 'simulator' };

interface Imported { added: number; corrected: number; already: number; exact: number; unmatched: number; view: TransfersView }

/**
 * Import statement…: eToro's account statement (Excel, in USD) is read in the page; its account summary and dividends go to
 * Tax information of its year, its deposits and withdrawals to the Transfers tab (which hears of it by TRANSFERS_EVENT).
 */
export default function StatementImport({ mode, onMessage, onYear }: { mode: Mode; onMessage: (text: string, error?: boolean) => void; onYear?: (year: number) => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const read = async (chosen: File | undefined) => {
    if (!chosen) return;
    setBusy(true);
    try {
      const statement = await parseStatement(new Uint8Array(await chosen.arrayBuffer()));
      const said = [`Account statement ${statement.from} to ${statement.to} imported.`];
      if (statement.year !== null) {
        const { transfers, ...summary } = statement;
        void transfers;
        const kept = await api<{ year: number; lines: number; dividends: number }>('PUT', '/tax/statement', summary);
        onYear?.(kept.year);
        said.push(`Tax information for ${kept.year} fills in its account summary (${kept.lines} lines) and ${kept.dividends} dividends${wholeYear(statement) ? '' : ', though it doesn\'t cover the whole year'}.`);
      } else {
        said.push('It covers several years, so only its transfers were taken: Tax information needs a statement of one calendar year.');
      }
      if (statement.transfers.length) {
        const r = await api<Imported>('PUT', '/transfers/import', { transfers: statement.transfers });
        window.dispatchEvent(new CustomEvent(TRANSFERS_EVENT, { detail: r.view }));
        const parts = [`${r.added} added`];
        if (r.corrected) parts.push(`${r.corrected} typed by hand corrected to the statement's figures`);
        if (r.already) parts.push(`${r.already} already there`);
        if (r.exact) parts.push(`the exact dollars of ${r.exact} eToro Money transfer${r.exact === 1 ? '' : 's'}`);
        said.push(`Transfers tab: ${parts.join(', ')}.${r.unmatched ? ` ${r.unmatched} eToro Money transfer${r.unmatched === 1 ? ' wasn\'t' : 's weren\'t'} found in eToro's list and ${r.unmatched === 1 ? 'was' : 'were'} left out.` : ''}`);
      } else {
        said.push('It has no deposits or withdrawals.');
      }
      onMessage(said.join(' '));
    } catch (e) {
      onMessage((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button disabled={busy} onClick={() => file.current?.click()}
        title={`Import statement: reads eToro's account statement (website: Portfolio → History → Account statement, downloaded as Excel in USD) for the ${ACCOUNT[mode]} account. Its deposits and withdrawals are added to the Transfers tab, and for a statement of one calendar year Tax information fills in its account summary and dividends.`}>
        {busy ? 'Reading…' : 'Import statement…'}
      </button>
      <input ref={file} type="file" accept=".xlsx" hidden onChange={(e) => { void read(e.target.files?.[0]); e.target.value = ''; }} />
    </>
  );
}
