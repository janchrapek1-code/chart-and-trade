'use client';

import { NOTICE_SETTINGS_KEY, parseNoticeSettings } from '@/shared/noticeSettings';
import { shownTicker } from '@/shared/names';
import { useEffect, useRef } from 'react';
import { priceText } from '@/shared/decimals';

/** An alarm of this app or an alert set on eToro */
export interface Reached { id: string; symbol: string; price?: number; triggered: number; missed?: number; etoro?: boolean }
const says = (a: Reached) => `${a.etoro ? 'eToro alert: ' : ''}${shownTicker(a.symbol)} reached ${a.price === undefined ? 'its price' : priceText(a.price)}`;

const clock = (ms: number) => {
  const d = new Date(ms);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
};
export const alarmTime = clock;
/** When it was reached, and that the app found it out only later */
export const reachedWhen = (a: { triggered: number; missed?: number }) => (a.missed ? `About ${clock(a.missed)}, while the app wasn't watching` : clock(a.triggered));

let audio: AudioContext | null = null;
function beep() {
  try {
    audio ??= new AudioContext();
    void audio.resume();
    for (let i = 0; i < 4; i++) {
      const [tone, volume, at] = [audio.createOscillator(), audio.createGain(), audio.currentTime + i * 0.3];
      tone.frequency.value = i % 2 ? 1175 : 880;
      volume.gain.setValueAtTime(0.25, at);
      volume.gain.exponentialRampToValueAtTime(0.001, at + 0.25);
      tone.connect(volume).connect(audio.destination);
      tone.start(at);
      tone.stop(at + 0.26);
    }
  } catch { /* no sound available */ }
}

/**
 * Rings for alarms that were reached and shows the first in the page's title until it is confirmed. They are told in the
 * notifications' popup (the user's wish, 2026-12-19: no popup of their own).
 */
export function useAlarmSignals(alarms: Reached[]) {
  const told = useRef(new Set<string>());
  useEffect(() => {
    const fresh = alarms.filter((a) => !told.current.has(`${a.id}|${a.triggered}`));
    if (!fresh.length) return;
    fresh.forEach((a) => told.current.add(`${a.id}|${a.triggered}`));
    if (parseNoticeSettings(localStorage.getItem(NOTICE_SETTINGS_KEY)).sound) beep();
    if ('Notification' in window && Notification.permission === 'granted') {
      for (const a of fresh) new Notification(says(a), { body: a.missed ? reachedWhen(a) : `At ${clock(a.triggered)}`, tag: a.id });
    }
  }, [alarms]);
  const first = alarms[0];
  useEffect(() => {
    if (!first) return;
    const title = document.title;
    document.title = `⏰ ${shownTicker(first.symbol)} ${first.price === undefined ? '' : priceText(first.price)}`;
    return () => { document.title = title; };
  }, [first?.symbol, first?.price]);
}
