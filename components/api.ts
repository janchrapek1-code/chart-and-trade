import { shownTicker } from '@/shared/names';
import { useEffect, useRef } from 'react';

export const BASE = 'http://127.0.0.1:4100/api';

export class ApiError extends Error {
  /** outcomeUnknown: the request may have been carried out even though it looks failed */
  constructor(message: string, public outcomeUnknown: boolean) { super(message); }
}

/** The account that the page shows. The service refuses orders and changes if it shows the other one. */
let account = '';
export const setShownAccount = (mode: string) => { account = mode; };

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  let data: any;
  try {
    res = await fetch(BASE + path, {
      method,
      headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(method !== 'GET' && account ? { 'x-account': account } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    data = await res.json();
  } catch {
    throw new ApiError('The local trading service is not responding. Is it running?', true);
  }
  if (!res.ok) throw new ApiError(shownTicker(data?.error) || `Error ${res.status}`, data?.outcomeUnknown === true);
  return data as T;
}

/** Saves what the service sends at `path` as a file, under the name the service gives it */
export async function download(path: string, fallbackName: string) {
  let res: Response;
  let file: Blob;
  try {
    res = await fetch(BASE + path);
    file = await res.blob();
  } catch {
    throw new ApiError('The local trading service is not responding. Is it running?', false);
  }
  if (!res.ok) throw new ApiError(JSON.parse(await file.text().catch(() => '{}') || '{}')?.error ?? `Error ${res.status}`, false);
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? fallbackName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Runs `task` now and then again `ms` after each run finishes. Restarts when `key` changes. */
export function usePoll(task: (isCurrent: () => boolean) => Promise<unknown>, ms: number, key: string) {
  const latest = useRef(task);
  latest.current = task;
  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout>;
    const run = async () => {
      await latest.current(() => current);
      if (current) timer = setTimeout(run, ms);
    };
    run();
    return () => { current = false; clearTimeout(timer); };
  }, [ms, key]);
}
