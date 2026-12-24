import { BASE } from './api';

/** Beside eToro's "too many requests": what was asked of it lately, and by which feature (the user's wish, 2026-12-21) */
export function RequestLogLink({ text }: { text: string }) {
  if (!/etoro.*too many requests/i.test(text)) return null;
  return <> <a className="log-link" href={`${BASE}/logs/rate-limit`} target="_blank" rel="noopener noreferrer">Show the log of requests</a></>;
}
