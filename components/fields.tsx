'use client';

import { useState } from 'react';

/** Accepts both 1.25 and 1,25. Empty = undefined, nonsense = NaN. */
export const parseNumber = (s: string) => (s.trim() === '' ? undefined : Number(s.trim().replace(',', '.')));

/** A value that is taken over when the field is left or Enter is pressed. Escape, or something unusable, brings the old one back. */
function useDraft(shown: string, take: (text: string) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft !== null && draft !== shown) take(draft);
    setDraft(null);
  };
  return {
    value: draft ?? shown,
    onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
    onBlur: commit,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === 'Enter') commit();
      if (e.key === 'Escape') setDraft(null);
    },
  };
}

export function PriceField({ label, value, decimals, onChange }: { label: string; value: number; decimals: number; onChange: (price: number) => void }) {
  const field = useDraft(String(Number(value.toFixed(decimals))), (text) => {
    const n = parseNumber(text);
    if (n !== undefined && Number.isFinite(n) && n > 0) onChange(n);
  });
  return <input className="price" inputMode="decimal" autoComplete="off" aria-label={label} title={label} {...field} />;
}

/** time in UTC seconds. Daily and longer bars are named after their date in UTC, shorter ones show local time, as on the chart. */
export function TimeField({ label, value, daily, onChange }: { label: string; value: number; daily: boolean; onChange: (time: number) => void }) {
  const date = new Date(value * 1000);
  const shown = new Date(value * 1000 - (daily ? 0 : date.getTimezoneOffset() * 60_000)).toISOString().slice(0, daily ? 10 : 16);
  const field = useDraft(shown, (text) => {
    const time = Date.parse(daily ? `${text}T00:00Z` : text) / 1000;
    if (time > 0 && time < 7_258_118_400) onChange(Math.round(time));
  });
  return <input type={daily ? 'date' : 'datetime-local'} className="time" aria-label={label} title={label} {...field} />;
}
