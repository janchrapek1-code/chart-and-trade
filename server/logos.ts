import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Broker, LogoSource } from './broker';

export interface Logo { type: string; data: Buffer }

const TYPES = { svg: 'image/svg+xml', png: 'image/png' } as const;
const HOST = 'etoro-cdn.etorostatic.com';
/** How long to wait before asking again for one that didn't arrive, or that doesn't exist */
const RETRY = { failed: 60_000, none: 86_400_000 };

/** The broker's logos. Each is downloaded once and then kept in a folder. */
export class Logos {
  private waiting = new Map<string, Promise<Logo | null>>();
  private retryAt = new Map<string, number>();
  private asked = new Set<string>();
  private batch: Promise<Map<string, LogoSource>> | null = null;

  constructor(private broker: Broker, private dir: string, private fetcher: typeof fetch = fetch, private batchMs = 50) {
    mkdirSync(dir, { recursive: true });
  }

  /** The symbol must be a plain one, because it becomes part of a file name */
  async get(symbol: string): Promise<Logo | null> {
    // The underscore is for symbols like CON and PRN, which Windows doesn't allow as names
    const file = (kind: string) => join(this.dir, `_${symbol}.${kind}`);
    for (const [kind, type] of Object.entries(TYPES)) if (existsSync(file(kind))) return { type, data: readFileSync(file(kind)) };
    if (!this.broker.logos || Date.now() < (this.retryAt.get(symbol) ?? 0)) return null;
    let wanted = this.waiting.get(symbol);
    if (!wanted) {
      wanted = this.download(symbol, file)
        .then((logo) => { if (!logo) this.retryAt.set(symbol, Date.now() + RETRY.none); return logo; })
        .catch(() => { this.retryAt.set(symbol, Date.now() + RETRY.failed); return null; })
        .finally(() => this.waiting.delete(symbol));
      this.waiting.set(symbol, wanted);
    }
    return wanted;
  }

  private async download(symbol: string, file: (kind: string) => string): Promise<Logo | null> {
    const source = (await this.sources(symbol)).get(symbol);
    const url = source && URL.canParse(source.url) ? new URL(source.url) : null;
    if (url?.protocol !== 'https:' || url.host !== HOST) return null;
    const res = await this.fetcher(url, { signal: AbortSignal.timeout(10_000) });
    if (res.status === 404) return null;
    const kind = (Object.keys(TYPES) as (keyof typeof TYPES)[]).find((k) => res.headers.get('content-type')?.startsWith(TYPES[k]));
    if (!res.ok || !kind) throw new Error();
    let data = Buffer.from(await res.arrayBuffer());
    // The drawings are transparent, often white, and meant for this background
    if (kind === 'svg' && /^#[0-9a-f]{3,8}$/i.test(source!.background ?? '')) {
      data = Buffer.from(data.toString().replace(/<svg[^>]*>/, (tag) => `${tag}<rect width="100%" height="100%" fill="${source!.background}"/>`));
    }
    // Written beside it first, so a crash can't leave half a file
    writeFileSync(`${file(kind)}.tmp`, data);
    renameSync(`${file(kind)}.tmp`, file(kind));
    return { type: TYPES[kind], data };
  }

  /** The page asks for many at about the same time: one request to the broker finds them all */
  private sources(symbol: string) {
    this.asked.add(symbol);
    this.batch ??= new Promise((resolve, reject) => setTimeout(() => {
      const symbols = [...this.asked];
      this.asked.clear();
      this.batch = null;
      this.broker.logos!(symbols).then(resolve, reject);
    }, this.batchMs));
    return this.batch;
  }
}
