import { randomUUID } from 'node:crypto';
import type { DatabaseSync as Database } from 'node:sqlite';
import { defaultStyle } from '../shared/drawings';
import { parseFormula, replaceTickers } from '../shared/formula';
import {
  ALARMS_GROUP, CLOSED_GROUP, DEFAULT_GROUP, groupRank, LEVELS_GROUP, LINE_GROUPS, LONGEST, ORDERS_GROUP, POSITIONS_GROUP, PROFITS_GROUP, STOPS_GROUP, TRADINGVIEW_GROUP, WAITING_GROUP,
  type Alarm, type Candle, type ClosedPosition, type CorporateEvent, type Drawing, type DrawingType, type EtoroAlert, type Fill, type Flag, type Group, type Instrument, type Interval, type ListItem, type MarketKind, type Note, type OrderRequest, type Scaled, type Split, type Template, type WaitingOrder, type Watchlist,
  type SectionUses, type ZacksChange,
} from '../shared/types';
import type { Starts } from './periods';
import type { KeptBars } from './columns';
import { addedKeys, type View } from '../shared/columns';
import type { Dump } from './backup';
import type { KnownClosing } from './closings';
import type { Holding } from './indexcoop';
import type { Transfer } from '../shared/transfers';

// Loaded this way because bundlers don't all recognise this newer built-in module
const { DatabaseSync } = process.getBuiltinModule('node:sqlite');

/** Built-in groups first, then the user's own in the order they were made */

/** Settings that are only copies of what can be downloaded again, or belong to this computer */
const NOT_IN_DUMP = /^(fred-|cap-|older-prices$|vix-futures$|world-money$|spx-members$|shown$|alarms-looked$|near-told$|near-framed$|asset-check$|asset-types$|variant-listings$|backup-|earnings-|eps-|estimates-|about-|zacks-seen-|cbbi$|onchain$|fng-|etf-|nbp-usd$)/;

/** Tables that are only such copies */
const TABLES_NOT_IN_DUMP = new Set(['older_candles', 'bar_starts', 'column_bars']);

const SECTIONS_SINCE = 'sections-since';
const NOTED_SINCE = 'views-since';
/** From when the day a flag was set is kept */
const FLAGS_SINCE = 'flags-dated-since';


export type LogState = 'sending' | 'unknown' | 'pending' | 'filled' | 'rejected' | 'cancelled';
export interface LoggedOrder { created: string; request: OrderRequest; orderId: string | null; state: LogState; message: string | null }

export class Store {
  private db: Database;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA foreign_keys = ON;
      CREATE TABLE IF NOT EXISTS watchlist (symbol TEXT PRIMARY KEY, id INTEGER NOT NULL, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS groups (id TEXT PRIMARY KEY, name TEXT NOT NULL, visible INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE IF NOT EXISTS drawings (
        id TEXT PRIMARY KEY, symbol TEXT NOT NULL, group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        type TEXT NOT NULL, points TEXT NOT NULL, color TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tv_symbols (symbol TEXT PRIMARY KEY, tv_symbol TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tv_aliases (tv TEXT PRIMARY KEY, symbol TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS token_holdings (symbol TEXT NOT NULL, time INTEGER NOT NULL, coins REAL NOT NULL, debt REAL NOT NULL, PRIMARY KEY (symbol, time)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS order_log (
        request_id TEXT PRIMARY KEY, created TEXT NOT NULL, request TEXT NOT NULL,
        order_id TEXT, state TEXT NOT NULL, message TEXT);
      CREATE TABLE IF NOT EXISTS templates (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, style TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS waiting (id TEXT PRIMARY KEY, created TEXT NOT NULL, request TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS notes (
        id TEXT PRIMARY KEY, symbol TEXT, tv_symbol TEXT, title TEXT NOT NULL, text TEXT NOT NULL, created INTEGER NOT NULL, modified INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS alarms (
        id TEXT PRIMARY KEY, symbol TEXT NOT NULL, price REAL NOT NULL, above INTEGER NOT NULL, created INTEGER NOT NULL,
        triggered INTEGER, seen INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS etoro_alerts (id TEXT PRIMARY KEY, symbol TEXT NOT NULL, price REAL, reached INTEGER NOT NULL, seen INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS lists (id TEXT PRIMARY KEY, name TEXT NOT NULL, tv_key TEXT UNIQUE, items TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS zacks_ranks (symbol TEXT NOT NULL, day TEXT NOT NULL, rank INTEGER, PRIMARY KEY (symbol, day)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS flags (key TEXT PRIMARY KEY, color TEXT NOT NULL, tv INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS opening_fees (position_id TEXT PRIMARY KEY, per_unit REAL);
      CREATE TABLE IF NOT EXISTS closed_positions (position_id TEXT PRIMARY KEY, closed TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS day_opens (id INTEGER NOT NULL, day TEXT NOT NULL, open REAL NOT NULL, PRIMARY KEY (id, day)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS older_candles (
        id INTEGER NOT NULL, interval TEXT NOT NULL, time INTEGER NOT NULL, open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL, volume REAL,
        PRIMARY KEY (id, interval, time)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS fee_snapshots (position_id TEXT NOT NULL, day TEXT NOT NULL, fees REAL NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (position_id, day)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS notification_reads (id TEXT PRIMARY KEY, at INTEGER NOT NULL, read INTEGER NOT NULL DEFAULT 1);
      CREATE TABLE IF NOT EXISTS fills (position_id TEXT PRIMARY KEY, symbol TEXT NOT NULL, side TEXT NOT NULL, amount REAL NOT NULL, rate REAL NOT NULL, time INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS splits (symbol TEXT PRIMARY KEY, checked INTEGER NOT NULL, list TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS corporate_events (id TEXT PRIMARY KEY, symbol TEXT NOT NULL, time INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS list_sections (list_id TEXT NOT NULL, name TEXT NOT NULL, modified INTEGER, used INTEGER, PRIMARY KEY (list_id, name)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS bar_starts (symbol TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS column_bars (symbol TEXT PRIMARY KEY, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS views (asset TEXT PRIMARY KEY, last INTEGER, previous INTEGER, undone INTEGER);
      CREATE TABLE IF NOT EXISTS list_added (list_id TEXT NOT NULL, entry TEXT NOT NULL, time INTEGER NOT NULL, PRIMARY KEY (list_id, entry)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS drawing_changes (symbol TEXT PRIMARY KEY, time INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS transfers (id TEXT PRIMARY KEY, time TEXT NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS closings (id INTEGER PRIMARY KEY, official REAL NOT NULL, price REAL NOT NULL, date TEXT NOT NULL, before REAL);
    `);
    this.upgrade();
  }

  /** Brings what an older version saved up to date */
  private upgrade() {
    if (!this.db.prepare('PRAGMA table_info(templates)').all().some((c) => c.name === 'text')) this.db.exec('ALTER TABLE templates ADD COLUMN text TEXT');
    if (!this.db.prepare('PRAGMA table_info(alarms)').all().some((c) => c.name === 'missed')) this.db.exec('ALTER TABLE alarms ADD COLUMN missed INTEGER');
    if (!this.db.prepare('PRAGMA table_info(alarms)').all().some((c) => c.name === 'line')) this.db.exec('ALTER TABLE alarms ADD COLUMN line TEXT');
    // Drawings from before styles, text and interval visibility existed
    if (!this.db.prepare('PRAGMA table_info(drawings)').all().some((c) => c.name === 'props')) {
      this.db.exec("ALTER TABLE drawings ADD COLUMN props TEXT; UPDATE groups SET name = 'Orders' WHERE id = 'orders';");
    }
    // One week used to be the longest interval: imported drawings without a limit say so
    if (Number(this.db.prepare('PRAGMA user_version').get()!.user_version) < 1) {
      this.db.exec(`UPDATE drawings SET props = json_set(props, '$.upTo', '${LONGEST}') WHERE group_id = 'tradingview' AND json_extract(props, '$.upTo') = 'OneWeek';
        PRAGMA user_version = 1;`);
    }
    // The table "watchlist" used to be the only list. Now it holds every instrument the app knows.
    if (!this.db.prepare('PRAGMA table_info(watchlist)').all().some((c) => c.name === 'market')) this.db.exec('ALTER TABLE watchlist ADD COLUMN market TEXT');
    if (!this.db.prepare('PRAGMA table_info(notification_reads)').all().some((c) => c.name === 'read')) this.db.exec('ALTER TABLE notification_reads ADD COLUMN read INTEGER NOT NULL DEFAULT 1');
    if (!this.db.prepare('PRAGMA table_info(lists)').all().some((c) => c.name === 'favorite')) this.db.exec('ALTER TABLE lists ADD COLUMN favorite INTEGER');
    if (!this.db.prepare('SELECT 1 FROM lists').get()) this.addList('Watchlist', this.instruments().map(({ symbol }) => ({ symbol })));
    // The user's order of the drawings' groups in the list (2026-12-19)
    if (!this.db.prepare('PRAGMA table_info(groups)').all().some((c) => c.name === 'place')) this.db.exec('ALTER TABLE groups ADD COLUMN place INTEGER');
    if (!this.db.prepare('PRAGMA table_info(fills)').all().some((c) => c.name === 'limit_order')) this.db.exec('ALTER TABLE fills ADD COLUMN limit_order INTEGER');
    // Favourite notes (2026-12-21)
    if (!this.db.prepare('PRAGMA table_info(notes)').all().some((c) => c.name === 'favorite')) this.db.exec('ALTER TABLE notes ADD COLUMN favorite INTEGER');
    // When each flag was set (2026-12-21)
    if (!this.db.prepare('PRAGMA table_info(flags)').all().some((c) => c.name === 'set_at')) this.db.exec('ALTER TABLE flags ADD COLUMN set_at INTEGER');
    if (!this.setting(FLAGS_SINCE)) this.saveSetting(FLAGS_SINCE, String(Date.now()));
    // The ticker that a group of the user's is of (2026-12-21); splitGroups() gives the older ones theirs
    if (!this.db.prepare('PRAGMA table_info(groups)').all().some((c) => c.name === 'symbol')) this.db.exec('ALTER TABLE groups ADD COLUMN symbol TEXT');
    const add = this.db.prepare('INSERT OR IGNORE INTO groups (id, name) VALUES (?, ?)');
    add.run(ORDERS_GROUP, 'Orders');
    add.run(POSITIONS_GROUP, 'Positions');
    add.run(WAITING_GROUP, 'Waiting list');
    add.run(ALARMS_GROUP, 'Alarms');
    add.run(CLOSED_GROUP, 'Closed positions');
    add.run(LEVELS_GROUP, 'Support and resistance');
    add.run(STOPS_GROUP, 'Stop loss');
    add.run(PROFITS_GROUP, 'Take profit');
    add.run(DEFAULT_GROUP, 'General');
    // From when sections' changes and use are noted
    if (!this.setting(SECTIONS_SINCE)) this.saveSetting(SECTIONS_SINCE, String(Date.now()));
    // From when tickers' adding to sections, views and drawing changes are noted
    if (!this.setting(NOTED_SINCE)) this.saveSetting(NOTED_SINCE, String(Date.now()));
  }

  close() { this.db.close(); }

  private tables() {
    return this.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all().map((r) => {
      const name = String(r.name);
      return { name, columns: this.db.prepare(`PRAGMA table_info("${name}")`).all().map((c) => String(c.name)) };
    }).filter((t) => !TABLES_NOT_IN_DUMP.has(t.name));
  }
  /** Everything except what can be downloaded again */
  dump(): Dump {
    return {
      userVersion: Number(this.db.prepare('PRAGMA user_version').get()!.user_version),
      tables: Object.fromEntries(this.tables().map(({ name, columns }) => {
        const rows = this.db.prepare(`SELECT * FROM "${name}"`).all().map((r) => columns.map((c) => r[c] as string | number | null));
        return [name, { columns, rows: name === 'settings' ? rows.filter((r) => !NOT_IN_DUMP.test(String(r[0]))) : rows }];
      })),
    };
  }
  /** Replaces everything that is in the dump, or nothing. The order log only grows: it keeps orders from being sent twice. */
  restore(dump: Dump) {
    this.db.exec('PRAGMA foreign_keys = OFF');
    try {
      this.transaction(() => {
        for (const { name, columns } of this.tables()) {
          const from = Object.hasOwn(dump.tables, name) ? dump.tables[name] : null;
          if (!from) continue;
          const shared = columns.filter((c) => from.columns.includes(c));
          if (!shared.length) continue;
          if (name === 'settings') {
            for (const r of this.db.prepare('SELECT key FROM settings').all()) if (!NOT_IN_DUMP.test(String(r.key))) this.db.prepare('DELETE FROM settings WHERE key = ?').run(r.key);
          } else if (name !== 'order_log') this.db.exec(`DELETE FROM "${name}"`);
          const add = this.db.prepare(`INSERT OR ${name === 'order_log' ? 'IGNORE' : 'REPLACE'} INTO "${name}" (${shared.map((c) => `"${c}"`).join()}) VALUES (${shared.map(() => '?').join()})`);
          const at = shared.map((c) => from.columns.indexOf(c));
          for (const row of from.rows) if (name !== 'settings' || !NOT_IN_DUMP.test(String(row[from.columns.indexOf('key')]))) add.run(...at.map((i) => row[i]));
        }
        this.db.exec(`DELETE FROM drawings WHERE group_id NOT IN (SELECT id FROM groups); PRAGMA user_version = ${dump.userVersion}`);
        this.upgrade();
        this.splitGroups();
        // Whatever can't be read again is found here, before it is final
        for (const l of this.lists()) this.listItems(l.id);
        for (const r of this.db.prepare('SELECT DISTINCT symbol FROM drawings').all()) this.drawings(String(r.symbol));
        this.templates(); this.waiting(); this.closedPositions(); this.openOrders();
      });
    } finally { this.db.exec('PRAGMA foreign_keys = ON'); }
  }

  /** Saves everything or nothing */
  transaction(task: () => void) {
    this.db.exec('BEGIN');
    try {
      task();
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** Newest first */
  notes(): Note[] {
    return this.db.prepare('SELECT * FROM notes ORDER BY modified DESC').all().map((r) => ({
      id: String(r.id), title: String(r.title), text: String(r.text), created: Number(r.created), modified: Number(r.modified),
      ...(r.symbol === null ? {} : { symbol: String(r.symbol) }), ...(r.tv_symbol === null ? {} : { tvSymbol: String(r.tv_symbol) }), ...(r.favorite ? { favorite: true } : {}),
    }));
  }
  /** An existing note keeps its ticker and date of creation */
  saveNote(n: Note) {
    this.db.prepare(`INSERT INTO notes (id, symbol, tv_symbol, title, text, created, modified) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET title = excluded.title, text = excluded.text, modified = excluded.modified`)
      .run(n.id, n.symbol ?? null, n.tvSymbol ?? null, n.title, n.text, n.created, n.modified);
  }
  favoriteNote(id: string, favorite: boolean) { this.db.prepare('UPDATE notes SET favorite = ? WHERE id = ?').run(favorite ? 1 : null, id); }
  /** To another ticker; TradingView's name of the old one goes */
  moveNote(id: string, symbol: string) { this.db.prepare('UPDATE notes SET symbol = ?, tv_symbol = NULL WHERE id = ?').run(symbol, id); }
  deleteNote(id: string) { this.db.prepare('DELETE FROM notes WHERE id = ?').run(id); }

  instruments(): Instrument[] {
    return this.db.prepare('SELECT id, symbol, name, market FROM watchlist ORDER BY rowid').all()
      .map((r) => ({ id: Number(r.id), symbol: String(r.symbol), name: String(r.name), ...(r.market ? { market: r.market as MarketKind } : {}) }));
  }
  addInstrument(i: Instrument) {
    this.db.prepare('INSERT INTO watchlist (symbol, id, name, market) VALUES (?, ?, ?, ?) ON CONFLICT(symbol) DO UPDATE SET market = COALESCE(excluded.market, market)')
      .run(i.symbol, i.id, i.name, i.market ?? null);
  }

  lists(): (Watchlist & { tvKey: string | null })[] {
    return this.db.prepare('SELECT id, name, tv_key, favorite FROM lists ORDER BY rowid').all()
      .map((r) => ({ id: String(r.id), name: String(r.name), favorite: r.favorite === null ? null : Number(r.favorite), tvKey: r.tv_key === null ? null : String(r.tv_key) }));
  }
  /** null = there is no such list */
  listItems(id: string): ListItem[] | null {
    const row = this.db.prepare('SELECT items FROM lists WHERE id = ?').get(id);
    return row ? JSON.parse(String(row.items)) : null;
  }
  addList(name: string, items: ListItem[] = [], tvKey: string | null = null) {
    const id = randomUUID();
    this.db.prepare('INSERT INTO lists (id, name, tv_key, items) VALUES (?, ?, ?, ?)').run(id, name, tvKey, JSON.stringify(items));
    return id;
  }
  saveListItems(id: string, items: ListItem[], now = Date.now()) {
    const before = this.listItems(id);
    this.db.prepare('UPDATE lists SET items = ? WHERE id = ?').run(JSON.stringify(items), id);
    if (before) {
      this.noteModified(id, before, items, now);
      this.noteAdded(id, before, items, now);
    }
  }
  /** When each entry came into its section: only those that weren't there before */
  private noteAdded(id: string, before: ListItem[], after: ListItem[], now: number) {
    const was = new Set(addedKeys(before));
    const note = this.db.prepare('INSERT OR REPLACE INTO list_added (list_id, entry, time) VALUES (?, ?, ?)');
    for (const key of addedKeys(after)) if (!was.has(key)) note.run(id, key, now);
  }
  /** By addedKey(), and since when it is noted */
  added(id: string): { since: number; entries: Record<string, number> } {
    const rows = this.db.prepare('SELECT entry, time FROM list_added WHERE list_id = ?').all(id);
    return { since: Number(this.setting(NOTED_SINCE)), entries: Object.fromEntries(rows.map((r) => [String(r.entry), Number(r.time)])) };
  }
  /** A section was modified if its own entries or their order changed: not by folding, or by moving it as a whole */
  private noteModified(id: string, before: ListItem[], after: ListItem[], now: number) {
    const contents = (items: ListItem[]) => {
      const all = new Map<string, string[]>();
      let current: string[] | null = null;
      for (const i of items) {
        if (i.section === undefined) { current?.push(JSON.stringify([i.symbol, i.tv])); continue; }
        // Two of one name count as one
        current = all.get(i.section) ?? [];
        all.set(i.section, current);
      }
      return new Map([...all].map(([name, list]) => [name, list.join()]));
    };
    const was = contents(before);
    const fresh = contents(after);
    const note = this.db.prepare('INSERT INTO list_sections (list_id, name, modified) VALUES (?, ?, ?) ON CONFLICT(list_id, name) DO UPDATE SET modified = excluded.modified');
    // A renamed section keeps its dates: a name gone and a new one with the same entries
    const gone = [...was].filter(([name]) => !fresh.has(name));
    for (const [name, text] of fresh) {
      if (was.has(name)) { if (was.get(name) !== text) note.run(id, name, now); continue; }
      const old = gone.findIndex(([, t]) => t === text);
      if (old < 0) { note.run(id, name, now); continue; }
      this.db.prepare('DELETE FROM list_sections WHERE list_id = ? AND name = ?').run(id, name);
      this.db.prepare('UPDATE list_sections SET name = ? WHERE list_id = ? AND name = ?').run(name, id, gone[old][0]);
      gone.splice(old, 1);
    }
  }
  useSection(id: string, name: string, now = Date.now()) {
    this.db.prepare('INSERT INTO list_sections (list_id, name, used) VALUES (?, ?, ?) ON CONFLICT(list_id, name) DO UPDATE SET used = excluded.used').run(id, name, now);
  }
  sectionUses(id: string): SectionUses {
    const rows = this.db.prepare('SELECT name, modified, used FROM list_sections WHERE list_id = ?').all(id);
    return {
      since: Number(this.setting(SECTIONS_SINCE)),
      sections: Object.fromEntries(rows.map((r) => [String(r.name), { ...(r.modified === null ? {} : { modified: Number(r.modified) }), ...(r.used === null ? {} : { used: Number(r.used) }) }])),
    };
  }

  columnBars(symbol: string): KeptBars | null {
    const row = this.db.prepare('SELECT data FROM column_bars WHERE symbol = ?').get(symbol);
    return row ? JSON.parse(String(row.data)) : null;
  }
  saveColumnBars(symbol: string, kept: KeptBars | null) {
    if (kept) this.db.prepare('INSERT OR REPLACE INTO column_bars (symbol, data) VALUES (?, ?)').run(symbol, JSON.stringify(kept));
    else this.db.prepare('DELETE FROM column_bars WHERE symbol = ?').run(symbol);
  }

  /** When each asset was last looked at for 2 seconds or more. previous = the look before, undone = a look taken back. */
  views(): { since: number; assets: Record<string, View> } {
    const rows = this.db.prepare('SELECT * FROM views').all();
    const n = (v: unknown) => (v === null ? undefined : Number(v));
    return { since: Number(this.setting(NOTED_SINCE)), assets: Object.fromEntries(rows.map((r) => [String(r.asset), { last: n(r.last), previous: n(r.previous), undone: n(r.undone) }])) };
  }
  view(asset: string, now = Date.now()) {
    this.db.prepare(`INSERT INTO views (asset, last) VALUES (?, ?)
      ON CONFLICT(asset) DO UPDATE SET previous = last, last = excluded.last, undone = NULL`).run(asset, now);
  }
  /** Takes the last look back, or gives it back if it was taken back. false = there is nothing to take back. */
  toggleView(asset: string): boolean {
    const row = this.db.prepare('SELECT * FROM views WHERE asset = ?').get(asset);
    if (!row) return false;
    if (row.undone !== null) this.db.prepare('UPDATE views SET previous = last, last = undone, undone = NULL WHERE asset = ?').run(asset);
    else if (row.last !== null) this.db.prepare('UPDATE views SET undone = last, last = previous, previous = NULL WHERE asset = ?').run(asset);
    else return false;
    return true;
  }

  /** The user changed a drawing of this ticker */
  drawingChanged(symbol: string, now = Date.now()) {
    this.db.prepare('INSERT OR REPLACE INTO drawing_changes (symbol, time) VALUES (?, ?)').run(symbol, now);
  }
  drawingChanges(): Record<string, number> {
    return Object.fromEntries(this.db.prepare('SELECT symbol, time FROM drawing_changes').all().map((r) => [String(r.symbol), Number(r.time)]));
  }
  drawingSymbol(id: string): string | null {
    const row = this.db.prepare('SELECT symbol FROM drawings WHERE id = ?').get(id);
    return row ? String(row.symbol) : null;
  }
  /** Prices of the targets (dotted cyan rays) by ticker */
  targets(): Record<string, number[]> {
    const out: Record<string, number[]> = {};
    for (const r of this.db.prepare("SELECT symbol, points FROM drawings WHERE type = 'target'").all()) {
      const price = (JSON.parse(String(r.points)) as { price: number }[])[0]?.price;
      if (typeof price === 'number') (out[String(r.symbol)] ??= []).push(price);
    }
    return out;
  }
  /** When each ticker's last order was asked for in this app, in milliseconds */
  lastOrders(): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.db.prepare("SELECT created, request FROM order_log WHERE state <> 'rejected'").all()) {
      const symbol = (JSON.parse(String(r.request)) as OrderRequest).symbol;
      const time = Date.parse(String(r.created));
      if (symbol && time > (out[symbol] ?? 0)) out[symbol] = time;
    }
    return out;
  }

  barStarts(): Map<string, Starts> {
    return new Map(this.db.prepare('SELECT symbol, data FROM bar_starts').all().map((r) => [String(r.symbol), JSON.parse(String(r.data))]));
  }
  saveBarStarts(symbol: string, starts: Starts | null) {
    if (starts) this.db.prepare('INSERT OR REPLACE INTO bar_starts (symbol, data) VALUES (?, ?)').run(symbol, JSON.stringify(starts));
    else this.db.prepare('DELETE FROM bar_starts WHERE symbol = ?').run(symbol);
  }
  renameList(id: string, name: string) { this.db.prepare('UPDATE lists SET name = ? WHERE id = ?').run(name, id); }
  /** A new favourite comes last */
  setFavorite(id: string, on: boolean) {
    this.db.prepare(on ? 'UPDATE lists SET favorite = COALESCE(favorite, (SELECT COALESCE(MAX(favorite), 0) + 1 FROM lists)) WHERE id = ?' : 'UPDATE lists SET favorite = NULL WHERE id = ?').run(id);
  }
  /** The favourites in this order (the user's wish, 2026-12-19: their buttons can be dragged); lists not named keep their place after them */
  orderFavorites(ids: string[]) {
    const rest = this.lists().filter((l) => l.favorite !== null && !ids.includes(l.id)).sort((a, b) => a.favorite! - b.favorite!).map((l) => l.id);
    const set = this.db.prepare('UPDATE lists SET favorite = ? WHERE id = ? AND favorite IS NOT NULL');
    [...ids, ...rest].forEach((id, i) => set.run(i + 1, id));
  }
  deleteList(id: string) {
    this.db.prepare('DELETE FROM lists WHERE id = ?').run(id);
    this.db.prepare('DELETE FROM list_sections WHERE list_id = ?').run(id);
  }

  flags(): Record<string, Flag> {
    return Object.fromEntries(this.db.prepare('SELECT key, color FROM flags').all().map((r) => [String(r.key), r.color as Flag]));
  }
  zacksHistory(symbol: string): ZacksChange[] {
    return this.db.prepare('SELECT day, rank FROM zacks_ranks WHERE symbol = ? ORDER BY day').all(symbol)
      .map((r) => ({ day: String(r.day), rank: r.rank === null ? null : Number(r.rank) }));
  }
  /** Keeps only the days on which the rank changed */
  noteZacks(symbol: string, day: string, rank: number | null) {
    const last = this.zacksHistory(symbol).at(-1);
    if (!last || last.rank !== rank) this.db.prepare('INSERT OR REPLACE INTO zacks_ranks (symbol, day, rank) VALUES (?, ?, ?)').run(symbol, day, rank);
  }
  /** When the flags were set; `since` is from when that is kept, for those without a day */
  flagDates(): { since: number; at: Record<string, number> } {
    const rows = this.db.prepare('SELECT key, set_at FROM flags WHERE set_at IS NOT NULL').all();
    return { since: Number(this.setting(FLAGS_SINCE) ?? Date.now()), at: Object.fromEntries(rows.map((r) => [String(r.key), Number(r.set_at)])) };
  }
  /** at: when it was set; null = before that was kept */
  setFlag(key: string, color: Flag | null, fromTv = false, at: number | null = Date.now()) {
    if (color) this.db.prepare('INSERT OR REPLACE INTO flags (key, color, tv, set_at) VALUES (?, ?, ?, ?)').run(key, color, fromTv ? 1 : 0, at);
    else this.db.prepare('DELETE FROM flags WHERE key = ?').run(key);
  }
  /** For a ticker that was replaced by another one. If that has a flag already, it keeps its own. */
  moveFlag(from: string, to: string) {
    this.db.prepare('UPDATE OR IGNORE flags SET key = ? WHERE key = ?').run(to, from);
    this.db.prepare('DELETE FROM flags WHERE key = ?').run(from);
  }
  /** The flags of an import replace those of the last one; one that stays the same keeps its day */
  replaceTvFlags(flags: Map<string, Flag>) {
    const before = new Map(this.db.prepare('SELECT key, color, set_at FROM flags').all().map((r) => [String(r.key), r]));
    this.db.exec('DELETE FROM flags WHERE tv = 1');
    for (const [key, color] of flags) {
      const old = before.get(key);
      this.setFlag(key, color, true, old?.color === color ? (old.set_at === null ? null : Number(old.set_at)) : Date.now());
    }
  }

  /** A value the service keeps between restarts */
  setting(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
    return row ? String(row.value) : undefined;
  }
  saveSetting(key: string, value: string) {
    this.db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
  }

  /** Deposits and withdrawals entered by hand, the newest first */
  transfers(): Transfer[] {
    return this.db.prepare('SELECT data FROM transfers ORDER BY time DESC').all().map((r) => JSON.parse(String(r.data)));
  }
  saveTransfer(t: Transfer) {
    this.db.prepare('INSERT OR REPLACE INTO transfers (id, time, data) VALUES (?, ?, ?)').run(t.id, t.time, JSON.stringify(t));
  }
  deleteTransfer(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM transfers WHERE id = ?').run(id).changes) > 0;
  }

  /** Closed positions as the broker gave them, kept so they needn't be downloaded again; the newest first */
  closedPositions(): ClosedPosition[] {
    return this.db.prepare('SELECT data FROM closed_positions ORDER BY closed DESC').all().map((r) => JSON.parse(String(r.data)));
  }
  saveClosedPositions(list: ClosedPosition[]) {
    if (!list.length) return;
    const put = this.db.prepare('INSERT OR REPLACE INTO closed_positions (position_id, closed, data) VALUES (?, ?, ?)');
    this.db.exec('BEGIN');
    try {
      for (const p of list) put.run(p.positionId, p.closed, JSON.stringify(p));
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  openingFees(): [string, number | null][] {
    return this.db.prepare('SELECT * FROM opening_fees').all().map((r) => [String(r.position_id), r.per_unit === null ? null : Number(r.per_unit)]);
  }
  saveOpeningFee(positionId: string, perUnit: number | null) {
    this.db.prepare('INSERT OR REPLACE INTO opening_fees (position_id, per_unit) VALUES (?, ?)').run(positionId, perUnit);
  }

  /** Opening prices of the New York session, by date */
  dayOpens(id: number): Map<string, number> {
    return new Map(this.db.prepare('SELECT day, open FROM day_opens WHERE id = ?').all(id).map((r) => [String(r.day), Number(r.open)]));
  }
  /** Prices from before the broker's (server/older.ts) */
  olderCandles(id: number, interval: string): Candle[] {
    return this.db.prepare('SELECT time, open, high, low, close, volume FROM older_candles WHERE id = ? AND interval = ? ORDER BY time').all(id, interval)
      .map((r) => ({ time: Number(r.time), open: Number(r.open), high: Number(r.high), low: Number(r.low), close: Number(r.close), ...(r.volume === null ? {} : { volume: Number(r.volume) }) }));
  }
  /** all = these are all there are */
  saveOlderCandles(id: number, interval: string, bars: Candle[], all: boolean) {
    const save = this.db.prepare('INSERT OR REPLACE INTO older_candles (id, interval, time, open, high, low, close, volume) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    this.transaction(() => {
      if (all) this.db.prepare('DELETE FROM older_candles WHERE id = ? AND interval = ?').run(id, interval);
      for (const c of bars) save.run(id, interval, c.time, c.open, c.high, c.low, c.close, c.volume ?? null);
    });
  }
  newestDayOpens(): Map<number, string> {
    return new Map(this.db.prepare('SELECT id, MAX(day) AS day FROM day_opens GROUP BY id').all().map((r) => [Number(r.id), String(r.day)]));
  }
  /** Returns how many were new. keep = leave those that are known as they are. */
  saveDayOpens(id: number, opens: [string, number][], keep = false): number {
    if (!opens.length) return 0;
    const before = this.dayOpens(id).size;
    const save = this.db.prepare(`INSERT OR ${keep ? 'IGNORE' : 'REPLACE'} INTO day_opens (id, day, open) VALUES (?, ?, ?)`);
    this.transaction(() => { for (const [day, open] of opens) save.run(id, day, open); });
    return this.dayOpens(id).size - before;
  }

  closings(): KnownClosing[] {
    return this.db.prepare('SELECT * FROM closings').all().map((r) => ({
      id: Number(r.id), official: Number(r.official), price: Number(r.price), date: String(r.date), before: r.before === null ? null : Number(r.before),
    }));
  }
  saveClosings(all: KnownClosing[]) {
    const save = this.db.prepare('INSERT OR REPLACE INTO closings (id, official, price, date, before) VALUES (?, ?, ?, ?, ?)');
    this.transaction(() => all.forEach((c) => save.run(c.id, c.official, c.price, c.date, c.before)));
  }

  /** What Index Coop's tokens held, the oldest first */
  holdings(symbol: string): Holding[] {
    return this.db.prepare('SELECT time, coins, debt FROM token_holdings WHERE symbol = ? ORDER BY time').all(symbol).map((r) => ({ time: Number(r.time), coins: Number(r.coins), debt: Number(r.debt) }));
  }
  holdingsBlock(symbol: string): number | null { return Number(this.setting(`holdings-${symbol}`)) || null; }
  saveHoldings(symbol: string, list: Holding[], block: number) {
    const save = this.db.prepare('INSERT OR REPLACE INTO token_holdings (symbol, time, coins, debt) VALUES (?, ?, ?, ?)');
    this.transaction(() => {
      for (const h of list) save.run(symbol, h.time, h.coins, h.debt);
      this.saveSetting(`holdings-${symbol}`, String(block));
    });
  }

  tvSymbols(): Record<string, string> {
    return Object.fromEntries(this.db.prepare('SELECT * FROM tv_symbols').all().map((r) => [String(r.symbol), String(r.tv_symbol)]));
  }
  /** Which ticker of this app stands for one on TradingView. Several can stand for the same one, such as ES1! and SPX for SPX500. */
  tvAliases(): Map<string, string> {
    return new Map(this.db.prepare('SELECT tv, symbol FROM tv_aliases').all().map((r) => [String(r.tv), String(r.symbol)]));
  }
  setTvAlias(tv: string, symbol: string) {
    this.db.prepare('INSERT OR REPLACE INTO tv_aliases (tv, symbol) VALUES (?, ?)').run(tv.toUpperCase(), symbol);
  }
  /** An empty value goes back to the automatic guess */
  setTvSymbol(symbol: string, tvSymbol: string) {
    if (tvSymbol) this.db.prepare('INSERT OR REPLACE INTO tv_symbols (symbol, tv_symbol) VALUES (?, ?)').run(symbol, tvSymbol);
    else this.db.prepare('DELETE FROM tv_symbols WHERE symbol = ?').run(symbol);
  }

  groups(): Group[] {
    const rows = this.db.prepare('SELECT id, name, visible, place, symbol FROM groups ORDER BY rowid').all();
    const place = new Map(rows.map((r, i) => [String(r.id), r.place === null ? 10_000 + i : Number(r.place)]));
    return rows.map((r) => ({ id: String(r.id), name: String(r.name), visible: r.visible === 1, ...(r.symbol ? { symbol: String(r.symbol) } : {}) }))
      .sort((a, b) => groupRank(a.id) - groupRank(b.id) || place.get(a.id)! - place.get(b.id)!);
  }
  /** The drawings' groups in this order in the list; others keep their places after them */
  orderGroups(ids: string[]) {
    const set = this.db.prepare('UPDATE groups SET place = ? WHERE id = ?');
    ids.forEach((id, i) => set.run(i, id));
  }
  addGroup(id: string, name: string, symbol?: string) { this.db.prepare('INSERT INTO groups (id, name, symbol) VALUES (?, ?, ?)').run(id, name, symbol ?? null); }
  /** The user's groups that are of no ticker yet, as all were before 2026-12-21 */
  unsplitGroups(): Group[] {
    const shared = [...LINE_GROUPS, DEFAULT_GROUP, TRADINGVIEW_GROUP];
    return this.groups().filter((g) => !g.symbol && !shared.includes(g.id));
  }
  /** Each becomes one group for every ticker that has drawings in it; without any it goes */
  splitGroups() {
    for (const g of this.unsplitGroups()) {
      const tickers = this.db.prepare('SELECT DISTINCT symbol FROM drawings WHERE group_id = ?').all(g.id).map((r) => String(r.symbol));
      if (!tickers.length) { this.deleteGroup(g.id); continue; }
      const [first, ...others] = tickers;
      this.db.prepare('UPDATE groups SET symbol = ? WHERE id = ?').run(first, g.id);
      for (const ticker of others) {
        const id = randomUUID();
        this.db.prepare('INSERT INTO groups (id, name, visible, place, symbol) SELECT ?, name, visible, place, ? FROM groups WHERE id = ?').run(id, ticker, g.id);
        this.db.prepare('UPDATE drawings SET group_id = ? WHERE group_id = ? AND symbol = ?').run(id, g.id, ticker);
      }
    }
  }
  setGroupVisible(id: string, visible: boolean) {
    this.db.prepare('UPDATE groups SET visible = ? WHERE id = ?').run(visible ? 1 : 0, id);
  }
  /** Whether any ticker has drawings in the group */
  groupUsed(id: string) { return !!this.db.prepare('SELECT 1 FROM drawings WHERE group_id = ?').get(id); }
  deleteGroup(id: string) { this.db.prepare('DELETE FROM groups WHERE id = ?').run(id); }

  drawings(symbol: string): Drawing[] {
    return this.db.prepare('SELECT * FROM drawings WHERE symbol = ? ORDER BY rowid').all(symbol).map((r) => {
      const type = r.type as DrawingType;
      const { style, from, ...props } = JSON.parse(String(r.props ?? '{}')) as Partial<Drawing> & { from?: Interval };
      // Before `upTo`, drawings had `from`: the interval they were drawn on. For imported ones it says nothing about the longest interval.
      const upTo = (r.group_id === 'tradingview' ? undefined : from) ?? LONGEST;
      const color = String(r.color);
      return {
        id: String(r.id), symbol: String(r.symbol), groupId: String(r.group_id), type, points: JSON.parse(String(r.points)),
        upTo, ...props, style: { ...defaultStyle(type), color, fill: color, ...style },
      };
    });
  }
  saveDrawing(d: Drawing) {
    this.db.prepare(`INSERT INTO drawings (id, symbol, group_id, type, points, color, props) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET group_id = excluded.group_id, points = excluded.points, color = excluded.color, props = excluded.props`)
      .run(d.id, d.symbol, d.groupId, d.type, JSON.stringify(d.points), d.style.color, JSON.stringify({ style: d.style, upTo: d.upTo, text: d.text, bars: d.bars, source: d.source }));
  }
  deleteDrawing(id: string) { this.db.prepare('DELETE FROM drawings WHERE id = ?').run(id); }
  /** One drawing, by its id */
  drawing(id: string): Drawing | undefined {
    const of = this.drawingSymbol(id);
    return of ? this.drawings(of).find((d) => d.id === id) : undefined;
  }

  templates(): Template[] {
    return this.db.prepare('SELECT * FROM templates ORDER BY name').all().map((r) => {
      const type = r.type as DrawingType;
      return { id: String(r.id), name: String(r.name), type, style: { ...defaultStyle(type), ...JSON.parse(String(r.style)) }, ...(r.text ? { text: String(r.text) } : {}) };
    });
  }
  /** A template with the same name for the same kind of shape is replaced */
  saveTemplate(t: Template) {
    this.db.prepare('DELETE FROM templates WHERE type = ? AND name = ?').run(t.type, t.name);
    this.db.prepare('INSERT INTO templates (id, name, type, style, text) VALUES (?, ?, ?, ?, ?)').run(t.id, t.name, t.type, JSON.stringify(t.style), t.text ?? null);
  }
  deleteTemplate(id: string) { this.db.prepare('DELETE FROM templates WHERE id = ?').run(id); }

  alarms(): Alarm[] {
    return this.db.prepare('SELECT * FROM alarms ORDER BY rowid').all().map((r) => ({
      id: String(r.id), symbol: String(r.symbol), price: Number(r.price), above: r.above === 1, created: Number(r.created),
      ...(r.line ? { line: JSON.parse(String(r.line)) } : {}),
      ...(r.triggered === null ? {} : { triggered: Number(r.triggered), seen: r.seen === 1, ...(r.missed === null ? {} : { missed: Number(r.missed) }) }),
    }));
  }
  saveAlarm(a: Alarm) {
    this.db.prepare(`INSERT INTO alarms (id, symbol, price, above, created, triggered, seen, missed, line) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET price = excluded.price, above = excluded.above, triggered = excluded.triggered, seen = excluded.seen, missed = excluded.missed, line = excluded.line`)
      .run(a.id, a.symbol, a.price, a.above ? 1 : 0, a.created, a.triggered ?? null, a.seen ? 1 : 0, a.triggered ? a.missed ?? null : null, a.line ? JSON.stringify(a.line) : null);
  }
  deleteAlarm(id: string) { this.db.prepare('DELETE FROM alarms WHERE id = ?').run(id); }

  /** Does nothing if it is already known */
  addEtoroAlert(a: EtoroAlert, seen: boolean) {
    this.db.prepare('INSERT OR IGNORE INTO etoro_alerts (id, symbol, price, reached, seen) VALUES (?, ?, ?, ?, ?)').run(a.id, a.symbol, a.price ?? null, a.reached, seen ? 1 : 0);
  }
  unseenEtoroAlerts(): EtoroAlert[] {
    return this.db.prepare('SELECT * FROM etoro_alerts WHERE seen = 0 ORDER BY reached').all().map((r) => ({
      id: String(r.id), symbol: String(r.symbol), ...(r.price === null ? {} : { price: Number(r.price) }), reached: Number(r.reached),
    }));
  }
  seenEtoroAlert(id: string) { this.db.prepare('UPDATE etoro_alerts SET seen = 1 WHERE id = ?').run(id); }

  /** The first reading of each day is kept */
  saveFeeSnapshot(positionId: string, day: string, fees: number, at: number) {
    this.db.prepare('INSERT OR IGNORE INTO fee_snapshots (position_id, day, fees, at) VALUES (?, ?, ?, ?)').run(positionId, day, fees, at);
  }
  /** The newest reading taken at `before` or earlier; otherwise the oldest there is */
  feeSnapshot(positionId: string, before: number): { fees: number; at: number } | null {
    const row = this.db.prepare('SELECT fees, at FROM fee_snapshots WHERE position_id = ? AND at <= ? ORDER BY at DESC LIMIT 1').get(positionId, before)
      ?? this.db.prepare('SELECT fees, at FROM fee_snapshots WHERE position_id = ? ORDER BY at LIMIT 1').get(positionId);
    return row ? { fees: Number(row.fees), at: Number(row.at) } : null;
  }
  deleteFeeSnapshots(before: number) { this.db.prepare('DELETE FROM fee_snapshots WHERE at < ?').run(before); }

  /** read = false marks them as unread, which also outweighs eToro's own mark */
  markRead(ids: string[], read = true, at = Date.now()) {
    const add = this.db.prepare('INSERT INTO notification_reads (id, at, read) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET at = excluded.at, read = excluded.read');
    this.transaction(() => ids.forEach((id) => add.run(id, at, read ? 1 : 0)));
  }
  /** Marked as read (or as unread), the newest first */
  readIds(read = true, limit = 5000): string[] {
    return this.db.prepare('SELECT id FROM notification_reads WHERE read = ? ORDER BY at DESC LIMIT ?').all(read ? 1 : 0, limit).map((r) => String(r.id));
  }

  hasFill(positionId: string) { return this.db.prepare('SELECT 1 FROM fills WHERE position_id = ?').get(positionId) !== undefined; }
  addFill(f: Fill) {
    this.db.prepare('INSERT OR IGNORE INTO fills (position_id, symbol, side, amount, rate, time, limit_order) VALUES (?, ?, ?, ?, ?, ?, ?)').run(f.positionId, f.symbol, f.side, f.amount, f.rate, f.time, f.limit === undefined ? null : f.limit ? 1 : 0);
  }
  /** The newest first */
  fills(limit = 50): Fill[] {
    return this.db.prepare('SELECT * FROM fills ORDER BY time DESC LIMIT ?').all(limit).map((r) => ({
      positionId: String(r.position_id), symbol: String(r.symbol), side: r.side as Fill['side'], amount: Number(r.amount), rate: Number(r.rate), time: Number(r.time),
      ...(r.limit_order === null || r.limit_order === undefined ? {} : { limit: r.limit_order === 1 }),
    }));
  }

  /** null = never looked for */
  splits(symbol: string): { checked: number; list: Split[] } | null {
    const row = this.db.prepare('SELECT checked, list FROM splits WHERE symbol = ?').get(symbol);
    return row ? { checked: Number(row.checked), list: JSON.parse(String(row.list)) } : null;
  }
  saveSplits(symbol: string, list: Split[], checked: number) {
    this.db.prepare('INSERT OR REPLACE INTO splits (symbol, checked, list) VALUES (?, ?, ?)').run(symbol, checked, JSON.stringify(list));
  }
  /** The newest first */
  corporateEvents(limit = 500): CorporateEvent[] {
    // Near levels come daily: they mustn't push the rare events out
    return this.db.prepare(`SELECT * FROM (SELECT data, time FROM corporate_events WHERE json_extract(data, '$.kind') IS NOT 'near' ORDER BY time DESC LIMIT ?)
      UNION ALL SELECT * FROM (SELECT data, time FROM corporate_events WHERE json_extract(data, '$.kind') = 'near' ORDER BY time DESC LIMIT 100)
      ORDER BY time DESC`).all(limit).map((r) => JSON.parse(String(r.data)));
  }
  pruneNear(before: number) { this.db.prepare("DELETE FROM corporate_events WHERE time < ? AND json_extract(data, '$.kind') = 'near'").run(before); }
  /** Does nothing if it is already known */
  addCorporateEvent(e: CorporateEvent) {
    this.db.prepare('INSERT OR IGNORE INTO corporate_events (id, symbol, time, data) VALUES (?, ?, ?, ?)').run(e.id, e.symbol, e.time, JSON.stringify(e));
  }
  saveCorporateEvent(e: CorporateEvent) { this.db.prepare('UPDATE corporate_events SET data = ? WHERE id = ?').run(JSON.stringify(e), e.id); }

  /** Tickers with drawings, alarms or waiting orders */
  drawnSymbols(): string[] {
    return [...new Set([...this.db.prepare('SELECT symbol FROM drawings UNION SELECT symbol FROM alarms').all().map((r) => String(r.symbol)), ...this.waiting().map((w) => w.symbol)])];
  }
  /**
   * Multiplies the prices of a ticker's drawings, alarms and waiting orders, after a split. before = only those made earlier
   * (milliseconds; drawings don't know when they were made). An alarm that only the split set off is ready again. only = just these.
   */
  scale(symbol: string, factor: number, before: number, only?: Scaled): Scaled {
    const to = (n: number) => Number((n * factor).toPrecision(10));
    const done: Scaled = { drawings: [], alarms: [], waiting: [] };
    this.transaction(() => {
      for (const d of this.drawings(symbol)) {
        if (only && !only.drawings.includes(d.id)) continue;
        this.saveDrawing({ ...d, points: d.points.map((p) => ({ ...p, price: to(p.price) })) });
        done.drawings.push(d.id);
      }
      for (const a of this.alarms()) {
        if (a.symbol !== symbol || (only ? !only.alarms.includes(a.id) : a.created >= before || (a.triggered && a.triggered < before))) continue;
        this.saveAlarm({ ...a, price: to(a.price), ...(only ? {} : { triggered: undefined, seen: undefined }) });
        done.alarms.push(a.id);
      }
      for (const w of this.waiting()) {
        if (w.symbol !== symbol || (only ? !only.waiting.includes(w.id) : Date.parse(w.created ?? '') >= before)) continue;
        this.saveWaiting({ ...w, triggerRate: to(w.triggerRate), ...(w.stopLoss ? { stopLoss: to(w.stopLoss) } : {}), ...(w.takeProfit ? { takeProfit: to(w.takeProfit) } : {}), ...(w.alarm ? { alarm: to(w.alarm) } : {}) });
        done.waiting.push(w.id);
      }
    });
    return done;
  }
  /** A ticker has another name now. oldTv = what it was called on TradingView, so that notes from there are still found. */
  rename(from: string, to: Instrument, oldTv: string) {
    const named = (s: string) => {
      if (s === from) return to.symbol;
      const formula = /[+*/()]/.test(s) ? parseFormula(s) : null;
      return formula?.symbols.includes(from.toUpperCase()) ? replaceTickers(formula, (x) => (x === from.toUpperCase() ? to.symbol : x)) : s;
    };
    this.transaction(() => {
      const tv = this.tvSymbols()[from] ?? oldTv;
      const known = [...this.instruments().map((i) => i.symbol), ...this.drawnSymbols(), ...Object.keys(this.flags()), from];
      for (const symbol of new Set(known)) {
        const next = named(symbol);
        if (next === symbol) continue;
        this.db.prepare('UPDATE OR IGNORE watchlist SET symbol = ?, name = ? WHERE symbol = ?').run(next, symbol === from ? to.name : next, symbol);
        this.db.prepare('DELETE FROM watchlist WHERE symbol = ?').run(symbol);
        this.moveFlag(symbol, next);
        for (const t of ['drawings', 'alarms', 'notes', 'fills', 'tv_aliases']) this.db.prepare(`UPDATE ${t} SET symbol = ? WHERE symbol = ?`).run(next, symbol);
        for (const t of ['splits', 'tv_symbols']) this.db.prepare(`DELETE FROM ${t} WHERE symbol = ?`).run(symbol);
        if (symbol === from) this.db.prepare('INSERT OR IGNORE INTO tv_aliases (tv, symbol) VALUES (?, ?)').run(tv.toUpperCase(), next);
      }
      for (const l of this.lists()) this.saveListItems(l.id, this.listItems(l.id)!.map((i) => (i.symbol ? { ...i, symbol: named(i.symbol) } : i)));
      for (const w of this.waiting()) if (w.symbol === from) this.saveWaiting({ ...w, symbol: to.symbol });
      const put = this.db.prepare('UPDATE closed_positions SET data = ? WHERE position_id = ?');
      for (const p of this.closedPositions()) if (p.symbol === from) put.run(JSON.stringify({ ...p, symbol: to.symbol }), p.positionId);
    });
  }

  waiting(): WaitingOrder[] {
    return this.db.prepare('SELECT id, created, request FROM waiting ORDER BY rowid').all()
      .map((r) => ({ ...JSON.parse(String(r.request)), id: String(r.id), created: String(r.created) }));
  }
  saveWaiting({ id, sent: _, created: __, ...request }: WaitingOrder) {
    this.db.prepare('INSERT INTO waiting (id, created, request) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET request = excluded.request')
      .run(id, new Date().toISOString(), JSON.stringify(request));
  }
  renewWaiting(id: string, newId: string) { this.db.prepare('UPDATE waiting SET id = ? WHERE id = ?').run(newId, id); }
  deleteWaiting(id: string) { this.db.prepare('DELETE FROM waiting WHERE id = ?').run(id); }

  private toLogged(r: Record<string, unknown>): LoggedOrder {
    return {
      created: String(r.created), request: JSON.parse(String(r.request)), orderId: r.order_id === null ? null : String(r.order_id),
      state: r.state as LogState, message: r.message === null ? null : String(r.message),
    };
  }
  findOrder(requestId: string): LoggedOrder | null {
    const row = this.db.prepare('SELECT * FROM order_log WHERE request_id = ?').get(requestId);
    return row ? this.toLogged(row) : null;
  }
  openOrders(): LoggedOrder[] {
    return this.db.prepare("SELECT * FROM order_log WHERE state IN ('sending', 'unknown', 'pending') ORDER BY rowid").all()
      .map((r) => this.toLogged(r));
  }
  hasOrderId(orderId: string) { return this.db.prepare('SELECT 1 FROM order_log WHERE order_id = ?').get(orderId) !== undefined; }
  logOrder(request: OrderRequest) {
    this.db.prepare("INSERT INTO order_log (request_id, created, request, state) VALUES (?, ?, ?, 'sending')")
      .run(request.requestId, new Date().toISOString(), JSON.stringify(request));
  }
  /** Only what the broker doesn't know may be changed, such as the alarm */
  updateRequest(request: OrderRequest) { this.db.prepare('UPDATE order_log SET request = ? WHERE request_id = ?').run(JSON.stringify(request), request.requestId); }
  updateOrder(requestId: string, state: LogState, orderId: string | null, message: string | null = null) {
    this.db.prepare('UPDATE order_log SET state = ?, order_id = COALESCE(?, order_id), message = ? WHERE request_id = ?')
      .run(state, orderId, message, requestId);
  }
}
