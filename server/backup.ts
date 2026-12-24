import { mkdirSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { BackupEvery, BackupView } from '../shared/types';
import { BrokerError } from './broker';
import type { Store } from './store';

const FORMAT = 'etoro-trading-backup';
const EVERY = 'backup-every';
const BROWSER = 'browser-settings';
const HOURS: Record<BackupEvery, number> = { off: Infinity, daily: 24, weekly: 168 };
/** How many of each kind of file stay */
const KEPT = 10;
/** Regular ones; those made before an import or a change by the app have their own names */
const REGULAR = 'backup';

const value = z.union([z.string(), z.number(), z.null()]);
const table = z.object({ columns: z.array(z.string()).min(1), rows: z.array(z.array(value)) }).refine((t) => t.rows.every((r) => r.length === t.columns.length));
const backup = z.object({
  format: z.literal(FORMAT), version: z.literal(1), created: z.string(),
  databases: z.record(z.string(), z.object({ userVersion: z.number().int().min(0), tables: z.record(z.string(), table) })),
});
export type Dump = z.infer<typeof backup>['databases'][string];

const stamp = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', '-').replaceAll(':', '');

/** One row per line, so that the file can be read and compared in a text editor */
function write(created: string, databases: Record<string, Dump>) {
  const part = (d: Dump) => `{"userVersion":${d.userVersion},"tables":{\n${Object.entries(d.tables)
    .map(([name, t]) => `${JSON.stringify(name)}:{"columns":${JSON.stringify(t.columns)},"rows":[\n${t.rows.map((r) => JSON.stringify(r)).join(',\n')}]}`).join(',\n')}}}`;
  return `{"format":"${FORMAT}","version":1,"created":"${created}","databases":{\n${Object.entries(databases).map(([name, d]) => `${JSON.stringify(name)}:${part(d)}`).join(',\n')}}}\n`;
}

/** Everything the app has saved, as a text file: written regularly to a folder, or exported and imported by the user. The keys in config.env are not in it. */
export class Backups {
  private timer?: NodeJS.Timeout;

  /** stores = by account (demo, real, sim); the first one also keeps the settings of the backups */
  constructor(private stores: Record<string, Store>, readonly folder: string, private now = () => Date.now()) {}

  private get main() { return Object.values(this.stores)[0]; }

  text() { return write(new Date(this.now()).toISOString(), Object.fromEntries(Object.entries(this.stores).map(([name, s]) => [name, s.dump()]))); }
  fileName() { return `chart-and-trade-${stamp(this.now())}.json`; }

  private files(kind: string) {
    try { return readdirSync(this.folder).filter((f) => f.startsWith(`${kind}-2`) && f.endsWith('.json')).sort(); } catch { return []; }
  }
  /** Writes a file and deletes the oldest of its kind */
  save(kind = REGULAR) {
    mkdirSync(this.folder, { recursive: true });
    const name = `${kind}-${stamp(this.now())}.json`;
    // Beside it first, so a crash can't leave half a file
    writeFileSync(join(this.folder, `${name}.tmp`), this.text());
    renameSync(join(this.folder, `${name}.tmp`), join(this.folder, name));
    for (const old of this.files(kind).slice(0, -KEPT)) unlinkSync(join(this.folder, old));
    return name;
  }

  view(): BackupView {
    const newest = this.files(REGULAR).at(-1);
    const every = this.main.setting(EVERY) as BackupEvery | undefined;
    return { every: every && every in HOURS ? every : 'daily', last: newest ? statSync(join(this.folder, newest)).mtimeMs : null, kept: KEPT, folder: this.folder };
  }
  setEvery(every: BackupEvery) { this.main.saveSetting(EVERY, every); this.check(); }

  /** Writes one if it is time */
  check() {
    const { every, last } = this.view();
    if (this.now() - (last ?? -Infinity) >= HOURS[every] * 3_600_000) this.save();
  }
  start(ms: number) {
    const run = () => { try { this.check(); } catch (e) { console.error(`The backup could not be written: ${(e as Error).message}`); } };
    this.timer = setInterval(run, ms);
  }
  stop() { clearInterval(this.timer); }

  saveBrowser(settings: Record<string, string>) { this.main.saveSetting(BROWSER, JSON.stringify(settings)); }

  /** Replaces what is saved. A backup of it is written first; if anything goes wrong, it stays as it was. */
  import(data: unknown): { saved: string; browser: Record<string, string> | null } {
    const parsed = backup.safeParse(data);
    if (!parsed.success) throw new BrokerError('This is not a backup of this app, or it is damaged.', 400);
    const names = Object.keys(this.stores).filter((n) => Object.hasOwn(parsed.data.databases, n));
    if (!names.includes(Object.keys(this.stores)[0])) throw new BrokerError(`This backup has no data for this mode, only for: ${Object.keys(parsed.data.databases).join(', ')}.`, 400);
    const saved = this.save('before-import');
    const before = names.map((n) => this.stores[n].dump());
    const done: number[] = [];
    try {
      names.forEach((n, i) => { this.stores[n].restore(parsed.data.databases[n]); done.push(i); });
    } catch (e) {
      for (const i of done) this.stores[names[i]].restore(before[i]);
      throw new BrokerError(`The backup could not be imported, so nothing was changed: ${(e as Error).message}`, 400);
    }
    const browser = this.main.setting(BROWSER);
    return { saved, browser: browser ? JSON.parse(browser) : null };
  }
}
