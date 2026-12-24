'use client';

import { PERIODS, type Period } from '@/shared/positions';

interface Props {
  label: string;
  hint: string;
  value: Period;
  onChange: (period: Period) => void;
}

/** The periods of Realized P/L and of History's opening dates, with a day of one's own */
export default function PeriodSelect({ label, hint, value, onChange }: Props) {
  const custom = value.startsWith('from:');
  return (
    <span className="period">
      <label title={hint}>
        {label}: <select value={custom ? 'custom' : value}
          onChange={(e) => onChange(e.target.value === 'custom' ? `from:${new Date().getFullYear()}-01-01` : e.target.value as Period)}>
          {Object.entries(PERIODS).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          <option value="custom">Custom date</option>
        </select>
      </label>
      {custom && <input type="date" aria-label={`${label}: start date`} title="Counts from the start of this day" value={value.slice(5)} onChange={(e) => onChange(`from:${e.target.value}`)} />}
    </span>
  );
}
