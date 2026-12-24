'use client';

import { useEffect, useRef, useState } from 'react';
import type { BackupEvery, BackupView } from '@/shared/types';
import { api, download } from './api';

const PREFIX = 'etoro-trading-';
const NAMES: Record<BackupEvery, string> = { off: 'Off', daily: 'Every day', weekly: 'Every week' };
/** What is counted in the question before an import */
const COUNTED: [string, string][] = [['notes', 'notes'], ['drawings', 'drawings'], ['lists', 'watchlists'], ['flags', 'flags'], ['alarms', 'alarms'], ['closed_positions', 'closed positions']];

const browserSettings = () => Object.fromEntries(Object.entries(localStorage).filter(([k]) => k.startsWith(PREFIX)));

/** Tells the service what is kept in this browser, for the backups: only after it changed here, as another browser may be in use too */
export function useBrowserSettings() {
  const sent = useRef<string | null>(null);
  useEffect(() => {
    const send = () => {
      const now = JSON.stringify(browserSettings());
      if (sent.current !== null && sent.current !== now) api('PUT', '/browser-settings', JSON.parse(now)).catch(() => { sent.current = ''; });
      sent.current = now;
    };
    send();
    const timer = setInterval(send, 30_000);
    return () => clearInterval(timer);
  }, []);
}

/** Export, import and regular backups of everything the app has saved */
export default function Backup({ onMessage }: { onMessage: (text: string, error?: boolean) => void }) {
  const [view, setView] = useState<BackupView | null>(null);
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const fail = (e: unknown) => onMessage((e as Error).message, true);
  useEffect(() => { api<BackupView>('GET', '/backup').then(setView, () => { /* no folder for backups, or no service: the rest of the page says so */ }); }, []);

  const exportAll = async () => {
    setBusy(true);
    try {
      await api('PUT', '/browser-settings', browserSettings());
      await download('/backup/file', 'chart-and-trade.json');
    } catch (e) { fail(e); }
    setBusy(false);
  };
  const importAll = async (chosen: File) => {
    setBusy(true);
    try {
      let data: any;
      try { data = JSON.parse(await chosen.text()); } catch { throw new Error('This is not a backup of this app, or it is damaged.'); }
      const count = (table: string) => Object.values<any>(data?.databases ?? {}).reduce((n, d) => n + (d?.tables?.[table]?.rows?.length ?? 0), 0);
      const made = new Date(data?.created ?? NaN);
      if (Number.isNaN(made.getTime())) throw new Error('This is not a backup of this app, or it is damaged.');
      const question = `Import the backup of ${made.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}?\n\nIt has ${COUNTED.map(([t, name]) => `${count(t).toLocaleString('en-US')} ${name}`).join(', ')}.\n\nIt replaces everything the app has saved now. A backup of that is made first. Nothing changes on eToro.`;
      if (window.confirm(question)) {
        const { browser } = await api<{ browser: Record<string, string> | null }>('POST', '/backup/import', data);
        if (browser) {
          for (const k of Object.keys(browserSettings())) localStorage.removeItem(k);
          for (const [k, v] of Object.entries(browser)) localStorage.setItem(k, v);
        }
        window.location.reload();
        return;
      }
    } catch (e) { fail(e); }
    setBusy(false);
  };

  return (
    <div className="group" role="group" aria-label="Database">
      <b>Database</b>
      <button disabled={busy} title="Saves everything the app knows as a text file: notes, drawings, watchlists, flags, alarms, waiting orders, closed positions and settings. The keys are not in it." onClick={exportAll}>Export to a text file</button>
      <button disabled={busy} title="Replaces everything the app has saved with an exported file or a backup" onClick={() => file.current!.click()}>Import from a text file…</button>
      <input ref={file} type="file" accept=".json,.txt,application/json,text/plain" hidden aria-label="Backup file"
        onChange={(e) => { const chosen = e.target.files?.[0]; e.target.value = ''; if (chosen) void importAll(chosen); }} />
      {view && <>
        <label>Backup{' '}
          <select aria-label="Regular backup" title={`Written to ${view.folder} while the app runs. The newest ${view.kept} are kept.`} value={view.every}
            onChange={(e) => { api<BackupView>('PUT', '/backup', { every: e.target.value }).then(setView, fail); }}>
            {(Object.keys(NAMES) as BackupEvery[]).map((k) => <option key={k} value={k}>{NAMES[k]}</option>)}
          </select>
        </label>
        <span className="muted">{view.last ? `Last: ${new Date(view.last).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}` : 'None yet'}</span>
        <button title={view.folder} onClick={() => { api('POST', '/backup/folder').catch(fail); }}>Open the folder with backups</button>
      </>}
    </div>
  );
}
