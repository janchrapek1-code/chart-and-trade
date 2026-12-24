import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * What was asked of eToro lately and by which feature, so that hitting its request limit can be looked into (the user's wish,
 * 2026-12-21). Kept in memory; a file is written when eToro answers "too many requests". No keys and no request bodies.
 */
const feature = new AsyncLocalStorage<string>();
/** Requests made while `fn` runs, also after its awaits, are noted as `name`'s */
export const asFeature = <T>(name: string, fn: () => T): T => feature.run(name, fn);

export interface Sent {
  at: number; env: string; method: string; path: string; status: number; feature: string; via: string;
  /** eToro's headers of the answer: of the group of endpoints that the path is in */
  limit: string | null; remaining: string | null; reset: string | null;
}
/** Some minutes' worth at the busiest */
const KEPT = 1000;
/** Log files kept */
const FILES = 20;
const sent: Sent[] = [];
let folder: string | null = null;
let writtenAt = 0;

export const setLogFolder = (path: string) => { folder = path; };

/** The feature, and the app's functions that led to the request, the nearest first */
export function caller(): { feature: string; via: string } {
  const before = Error.stackTraceLimit;
  Error.stackTraceLimit = 40;
  const stack = new Error().stack ?? '';
  Error.stackTraceLimit = before;
  const via = stack.split('\n').flatMap((line) => {
    const m = /at (?:async )?(.*?) \(?(?:file:\/+)?.*[\\/]((?:server|shared)[\\/][\w.-]+):(\d+):\d+\)?$/.exec(line.trim());
    return m && !/requestLog|EtoroBroker\.request/.test(line) ? [`${/[\\/]/.test(m[1]) ? '' : `${m[1]} `}${m[2].replace('\\', '/')}:${m[3]}`] : [];
  });
  return { feature: feature.getStore() ?? 'not known', via: via.join(' < ') };
}

const clock = (t: number) => new Date(t).toLocaleTimeString('en-GB', { hour12: false }) + `.${String(t % 1000).padStart(3, '0')}`;
/** Endpoints share a limit by group: market data, trading info, the key's own */
const groupOf = (path: string) => (path.includes('/market-data/') ? 'market data' : path.includes('/trading/') ? 'trading' : path.split('?')[0].split('/')[3] ?? 'other');

export function report(now: number): string {
  const refused = sent.at(-1)!;
  const minute = sent.filter((s) => s.at > now - 60_000);
  const counts = new Map<string, number>();
  for (const s of minute) counts.set(`${groupOf(s.path)} | ${s.feature}`, (counts.get(`${groupOf(s.path)} | ${s.feature}`) ?? 0) + 1);
  return [
    `eToro answered "too many requests" on ${new Date(now).toString()}`,
    `Refused: ${refused.method} ${refused.path} (${refused.env}, ${refused.feature})`,
    `Its headers: limit ${refused.limit ?? '?'}, remaining ${refused.remaining ?? '?'}, reset in ${refused.reset ?? '?'} s`,
    '',
    `Requests of the 60 seconds before (${minute.length}), by group of endpoints and feature:`,
    ...[...counts].sort((a, b) => b[1] - a[1]).map(([what, n]) => `${String(n).padStart(5)}  ${what}`),
    '',
    `The last ${sent.length} requests, the newest first (time, status, remaining, account, feature, request, through):`,
    ...[...sent].reverse().map((s) => `${clock(s.at)}  ${s.status || 'none'}  ${s.remaining ?? '-'}  ${s.env}  [${s.feature}]  ${s.method} ${s.path}\n      ${s.via}`),
    '',
  ].join('\n');
}

export function noteRequest(request: Sent) {
  sent.push(request);
  if (sent.length > KEPT) sent.shift();
  // One file for a burst of refusals
  if (request.status !== 429 || !folder || request.at - writtenAt < 60_000) return;
  writtenAt = request.at;
  try {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, `rate-limit-${new Date(request.at).toISOString().slice(0, 19).replace(/:/g, '-')}.txt`), report(request.at));
    for (const old of files().slice(0, -FILES)) unlinkSync(join(folder, old));
  } catch (e) { console.error('The log of requests could not be written:', (e as Error).message); }
}

const files = () => { try { return readdirSync(folder!).filter((f) => /^rate-limit-[\dT-]+\.txt$/.test(f)).sort(); } catch { return []; } };
/** The newest log's text, null = none */
export function newestLog(): string | null {
  const name = folder ? files().at(-1) : undefined;
  return name ? readFileSync(join(folder!, name), 'utf8') : null;
}
