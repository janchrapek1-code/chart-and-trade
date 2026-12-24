import { sessionHint, sessionLabel } from '@/shared/assets';

/** RTH, EXT or 24/7 beside a trade in one of those. Nothing for the normal one. The spaces are text, so copied and unstyled it isn't MSTRRTH. */
export default function SessionTag({ symbol }: { symbol: string }) {
  const label = sessionLabel(symbol);
  return label ? <>{' '}<span className="session-tag" title={`${symbol}: ${sessionHint(label).toLowerCase()}`}>{label}</span>{' '}</> : null;
}
