'use client';

import { useEffect, useRef } from 'react';
import { ALWAYS_SHOWN, isListed, NOTICE_TYPES, popsUp, type NoticeSettings, type NoticeType } from '@/shared/noticeSettings';

interface Props {
  settings: NoticeSettings;
  onChange: (next: NoticeSettings) => void;
  /** Puts the popup back in the middle; none = it is there */
  onResetPlace?: () => void;
  onClose: () => void;
}

/** What is told and how. Every change counts at once. */
export default function NoticeSettingsDialog({ settings, onChange, onResetPlace, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!dialog.current!.open) dialog.current!.showModal(); }, []);
  const set = (list: 'hidden' | 'quiet', type: NoticeType, on: boolean) =>
    onChange({ ...settings, [list]: on ? settings[list].filter((t) => t !== type) : [...settings[list], type] });
  return (
    <dialog ref={dialog} className="tickers margin notice-settings" aria-label="Notification settings" onClose={onClose} onClick={(e) => { if (e.target === e.currentTarget) dialog.current!.close(); }}>
      <div className="tickers-body">
        <div className="panel-head">
          <h2>Notification settings</h2>
          <button type="button" className="plain" aria-label="Close" onClick={() => dialog.current!.close()}>✕</button>
        </div>
        <table>
          <thead><tr><th>Notification</th><th title="In the notifications list and counted on its badge">Show</th><th title="New ones also pop up on the page">Popup</th></tr></thead>
          <tbody>
            {(Object.keys(NOTICE_TYPES) as NoticeType[]).map((t) => (
              <tr key={t}>
                <td>{NOTICE_TYPES[t]}</td>
                <td><input type="checkbox" aria-label={`Show: ${NOTICE_TYPES[t]}`} checked={isListed(settings, t)} disabled={ALWAYS_SHOWN.includes(t)}
                  title={ALWAYS_SHOWN.includes(t) ? 'Always shown: reading it confirms it' : undefined} onChange={(e) => set('hidden', t, e.target.checked)} /></td>
                <td><input type="checkbox" aria-label={`Popup: ${NOTICE_TYPES[t]}`} checked={popsUp(settings, t)} disabled={!isListed(settings, t)} onChange={(e) => set('quiet', t, e.target.checked)} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        <label className="check"><input type="checkbox" checked={settings.sound} onChange={(e) => onChange({ ...settings, sound: e.target.checked })} /> Sound when an alarm or price alert is reached</label>
        <div className="set margin-actions">
          <button type="button" disabled={!onResetPlace} onClick={onResetPlace}>Popup back to the middle</button>
          <button type="button" className="primary" onClick={() => dialog.current!.close()}>Done</button>
        </div>
      </div>
    </dialog>
  );
}
