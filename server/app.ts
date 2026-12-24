import { futuresOf, nearestExpiry, type Expiry } from '../shared/futures';
import type { Forecast } from '../shared/estimates';
import { Estimates } from './estimates';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import Fastify, { type FastifyRequest } from 'fastify';
import { z, ZodError } from 'zod';
import { HAS_TEXT, MAX_PATTERN_BARS, validPointCount } from '../shared/drawings';
import { syncSubitems, type Known } from '../shared/watchlist';
import { BACKUP_EVERY, DEFAULT_GROUP, DRAWING_TYPES, FLAGS, INTERVALS, LINE_GROUPS, type AccountView, type AppState, type BaseInterval, type Drawing, type EtoroAlertsView, type ImportResult, type ListItem, type NotificationsView, type CorporateEvent, type Instrument, type Interval, type Leverages, type Mode, type Side, type Note, type About } from '../shared/types';
import { asAssets, sessionLabel } from '../shared/assets';
import { balanceTrends, rateCycles, recessionsOf, type EconomyPeriods } from '../shared/economy';
import { sourceOf } from '../shared/external';
import { parseFormula } from '../shared/formula';
import { shownTicker } from '../shared/names';
import { closeCause, netProfit, summary } from '../shared/positions';
import { guessTvSymbol, sameTicker } from '../shared/tradingview';
import { WATCHLISTS_FORMAT } from '../shared/tvWatchlist';
import { convertDrawings, DRAWINGS_FORMAT, NOTES_FORMAT, type TvDrawings } from '../shared/tvImport';
import { ALARM_INDICATORS } from '../shared/lineAlarms';
import { SOURCES } from '../shared/studies';
import { Alarms } from './alarms';
import { AutoFill } from './autofill';
import { Backups } from './backup';
import { BrokerError, type Broker } from './broker';
import { Closings } from './closings';
import { Corporate } from './corporate';
import { EtoroAlerts } from './etoroAlerts';
import type { External } from './external';
import { exportFileName, exportWorkbook, inDollars, XLSX_TYPE, type Transfer } from './export';
import { NbpRates, warsawDay } from './nbp';
import { taxFileName, taxWorkbook } from './tax';
import { mergeTransfers, type Statement } from '../shared/statement';
import { byTime, inUsd, type Transfer as BookTransfer, type TransfersView } from '../shared/transfers';
import { Logos } from './logos';
import { FORMULA_ID, Market } from './market';
import { Dividends, OlderPrices } from './older';
import { DayOpens } from './opens';
import { NearLevelWatch } from './near';
import { notedEntries } from './noted';
import { Periods } from './periods';
import { Columns } from './columns';
import { asFeature, newestLog, setLogFolder } from './requestLog';
import { EarningsWatch } from './earnings';
import { Valuations } from './valuation';
import { FearGreeds } from './feargreed';
import { PutCalls } from './putCall';
import type { FearGreed } from '../shared/fearGreed';
import type { Valuation } from '../shared/belowCharts';
import { assetOf } from '../shared/assets';
import { COLUMN_KEYS, RISK_CATEGORIES, SWING_LIMITS, setSwingParams, swingParams, withCategory, type ColumnsView, type SetCategory } from '../shared/columns';
import { QuoteBoard } from './quoteBoard';
import type { Store } from './store';
import { Trading } from './trading';
import { Clashes } from './clashes';
import { Variants } from './variants';
import { History } from './history';
import { availableParts, WatchlistImporter } from './watchlists';
import { zacksRank } from './zacks';
import { priceText } from '../shared/decimals';

const ORIGINS = new Set(['http://127.0.0.1:3000', 'http://localhost:3000']);
const HOSTS = new Set(['127.0.0.1:4100', 'localhost:4100']);

/** Or a formula */
const symbol = z.string().trim().min(1).max(2000);
const price = z.number().positive();
const orderBody = z.object({
  requestId: z.uuid(), symbol, side: z.enum(['buy', 'sellShort']), triggerRate: price, amount: price,
  leverage: z.number().int().min(1).max(100).optional(),
  stopLoss: price.optional(), takeProfit: price.optional(), alarm: price.optional(),
});
const waitingBody = orderBody.extend({ auto: z.boolean().optional() });
const levelsBody = z.object({ stopLoss: price.optional(), takeProfit: price.optional() });
const interval = z.enum(Object.keys(INTERVALS) as [Interval, ...Interval[]]);
/** What an alarm on a line follows (shared/lineAlarms.ts) */
const alarmLine = z.object({
  interval, log: z.boolean(), drawing: z.uuid().optional(),
  indicator: z.object({
    key: z.enum(ALARM_INDICATORS), n: z.number().int().min(-500).max(500).optional(), edge: z.enum(['upper', 'middle', 'lower']).optional(),
    gaussian: z.object({
      source: z.enum(Object.keys(SOURCES) as [keyof typeof SOURCES, ...(keyof typeof SOURCES)[]]), poles: z.number().int().min(1).max(9), period: z.number().int().min(2).max(1000),
      multiplier: z.number().min(0.1).max(20), reducedLag: z.boolean(), fast: z.boolean(),
    }).optional(),
  }).optional(),
}).refine((l) => !!l.drawing !== !!l.indicator, 'A line alarm follows a drawing or an indicator.');
const color = z.string().regex(/^#[0-9a-f]{6}$/i);
const shapeColor = z.union([color, z.literal('auto')]);
const style = z.object({
  color: shapeColor, opacity: z.number().int().min(10).max(100), width: z.number().int().min(1).max(4), line: z.enum(['solid', 'dashed', 'dotted']),
  fill: shapeColor, fillOpacity: z.number().int().min(0).max(100),
  textSize: z.number().int().min(8).max(40), textH: z.enum(['left', 'center', 'right']), textV: z.enum(['top', 'middle', 'bottom']),
  extendRight: z.boolean(), levels: z.array(z.number().min(-20).max(20)).min(1).max(24), oneColor: z.boolean(),
  hiddenLevels: z.array(z.number()).max(24).default([]), levelLabels: z.boolean().default(true), trendLine: z.boolean().default(true),
  extendLeft: z.boolean().optional(), reverse: z.boolean().optional(), prices: z.boolean().optional(), percents: z.boolean().optional(),
  fibLevels: z.array(z.object({ value: z.number().min(-20).max(20), color, opacity: z.number().int().min(0).max(100), on: z.boolean() })).min(1).max(24).optional(),
  trendColor: color.optional(), trendStyle: z.enum(['solid', 'dashed', 'dotted']).optional(),
  trendWidth: z.number().min(1).max(4).optional(), trendOpacity: z.number().min(0).max(100).optional(),
  deviations: z.number().min(0.1).max(10), mirror: z.boolean(), flip: z.boolean(),
});
const type = z.enum(DRAWING_TYPES);
const drawingBody = z.object({
  id: z.uuid(), symbol, groupId: z.string(), type, style, upTo: interval, text: z.string().max(200).optional(),
  points: z.array(z.object({ time: z.number(), price: z.number() })),
  bars: z.array(z.array(z.number().positive()).length(4)).min(1).max(MAX_PATTERN_BARS).optional(),
  source: z.object({ symbol, interval, from: z.number(), to: z.number() }).optional(),
}).refine((d) => validPointCount(d.type, d.points.length), 'Wrong number of points.')
  .refine((d) => (d.type === 'bars') === (d.bars !== undefined), 'Only a bars pattern has bars.')
  .refine((d) => d.type === 'bars' || !d.source, 'Only a bars pattern has a source.')
  .refine((d) => !d.text || HAS_TEXT.has(d.type), 'This shape cannot have text.');
const templateBody = z.object({ id: z.uuid(), name: z.string().trim().min(1).max(40), type, style, text: z.string().max(200).optional() })
  .refine((t) => !t.text || HAS_TEXT.has(t.type), 'This shape cannot have text.');
const noteBody = z.object({
  id: z.string().min(1).max(60), symbol: symbol.optional(), tvSymbol: z.string().max(1000).optional(), title: z.string().max(200), text: z.string().max(20_000),
});

/** Copied on TradingView, so nothing in it is taken for granted */
const tvDrawings = z.object({
  format: z.literal(DRAWINGS_FORMAT), symbol: z.string().max(200), type: z.string().nullish(),
  skipped: z.array(z.object({ name: z.string(), reason: z.string() })).max(5000),
  drawings: z.array(z.object({
    key: z.string().min(1).max(100), name: z.string().max(60), props: z.record(z.string(), z.any()),
    points: z.array(z.object({ time: z.number(), offset: z.number().optional(), interval: z.string().nullish(), price: z.number(), shown: z.number().optional() })),
    visibility: z.record(z.string(), z.union([z.boolean(), z.number()]).nullable()).optional(),
    bars: z.array(z.array(z.number()).length(4)).optional(),
  })).max(5000),
});
const tvNotes = z.object({
  format: z.literal(NOTES_FORMAT),
  notes: z.array(z.object({
    id: z.number().int(), symbol: z.string().max(200).nullish(), title: z.string().nullish(), text: z.string().nullish(), created: z.number(), modified: z.number(),
  })).max(50_000),
});
const tvWatchlists = z.object({
  format: z.literal(WATCHLISTS_FORMAT),
  lists: z.array(z.object({
    key: z.string().min(1).max(100), type: z.string().max(40), name: z.string().max(200).nullish(), color: z.string().max(40).nullish(),
    symbols: z.array(z.string().min(1).max(1000)).max(5000),
  })).max(500),
});
const listItem = z.object({ section: z.string().max(200).optional(), folded: z.boolean().optional(), symbol: symbol.optional(), tv: z.string().max(1000).optional() })
  .refine((i) => [i.section, i.symbol, i.tv].filter((x) => x !== undefined).length === 1, 'An entry is either a section or a ticker.');
const listName = z.object({ name: z.string().trim().min(1, 'Enter a name.').max(80) });
const importBody = z.object({ symbol: symbol.optional(), preview: z.boolean().optional(), data: z.discriminatedUnion('format', [tvDrawings, tvNotes]) });
const TV_GROUP = 'tradingview';

/** The same TradingView drawing always gets the same id, so importing it again updates it */
function drawingId(symbolName: string, key: string) {
  const h = createHash('sha256').update(`tradingview|${symbolName}|${key}`).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const REAL_LABEL = 'Real account: ';

/**
 * TradingView's notes had a title until mid-2022 (its export still carries it): it becomes the text's first line, so that all
 * notes look alike (the user's wish, 2026-12-16)
 */
export const withoutTitle = (title: string, text: string): string => [title.trim(), text.trim()].filter(Boolean).join('\n');
/** Set once the saved notes' titles were moved into their text */
const TITLES_MERGED = 'note-titles-merged';

const candleQuery = z.object({ symbol, interval, count: z.coerce.number().int().min(1).max(1000) });

/** real = the real eToro account. It is only read until its key may trade. Its own store keeps its order log and waiting list. */
export function buildApp(broker: Broker, store: Store, opts: {
  mode: Exclude<Mode, 'real'>; maxOrderUsd: number; alarmCheckMs?: number; etoroAlertCheckMs?: number; collectOpensMs?: number; backupCheckMs?: number; corporateCheckMs?: number; assetCheckMs?: number; waitingCheckMs?: number; nearCheckMs?: number; dataDir?: string;
  /** Alpha Vantage: analysts' revenue forecasts and, every putCallMs while days are missing, the put/call ratio */
  alphaKey?: string;
  putCallMs?: number;
  /** Reads daily bars in the background for the watchlist's changes */
  periods?: boolean;
  /** Shows a folder in the computer's file manager */
  showFolder?: (path: string) => void;
  real?: { broker: Broker; store: Store };
  /** Prices of what the broker doesn't have */
  external?: External;
}) {
  const app = Fastify();
  const main = { broker, store, trading: new Trading(broker, store, opts.maxOrderUsd), history: new History(broker, store) };
  const realAccount = opts.real && opts.mode === 'demo'
    ? { broker: opts.real.broker, store: opts.real.store, trading: new Trading(opts.real.broker, opts.real.store, opts.maxOrderUsd, undefined, store, REAL_LABEL), history: new History(opts.real.broker, opts.real.store) }
    : null;
  /** Whether the real account is shown. Kept between restarts, so a restart doesn't switch back to the demo account. */
  let showReal = !!realAccount && store.setting('shown') === 'real';
  const shown = () => (showReal && realAccount) || main;
  /** Whether the key may trade with the real account: asked once after the start, and again whenever the account is switched */
  const permission = { allowed: false, known: false };
  let asking: Promise<boolean> | null = null;
  const realAllowed = async (): Promise<boolean> => {
    if (!realAccount || permission.known) return permission.allowed;
    asking ??= (async () => {
      // Without an answer it stays as it was, and is asked again the next time it matters
      try {
        permission.allowed = await realAccount.broker.canTrade?.() ?? true;
        permission.known = true;
      } catch { /* no connection */ }
      asking = null;
      return permission.allowed;
    })();
    return asking;
  };
  /**
   * The account for which the page made this request. A page that still shows the other one (another tab, or before it noticed a
   * switch) must not trade with this one. Checked before anything is changed, even the waiting list.
   */
  const trading = async (req: FastifyRequest) => {
    const [account, wanted] = [shown(), req.headers['x-account']];
    if (account === main) {
      if (wanted === 'real') throw new BrokerError('The demo account is shown now, so nothing was done. Switch to Real and try again.', 409);
      return main.trading;
    }
    if (wanted !== 'real') throw new BrokerError('The real account is shown now, so nothing was done. Check which account this page shows and try again.', 409);
    if (!await realAllowed()) throw new BrokerError("The real account is read only: your eToro key has no write permission for real trading. Once it has, switch to Demo and back.", 403);
    return account.trading;
  };

  // Only this app's own page may talk to the service: other websites open in the browser must not reach it.
  app.addHook('onRequest', async (req, reply) => {
    const origin = req.headers.origin;
    const allowed = origin !== undefined && ORIGINS.has(origin);
    if (!HOSTS.has(req.headers.host ?? '') || (!allowed && (origin !== undefined || req.method !== 'GET'))) {
      return reply.code(403).send({ error: 'Not allowed.' });
    }
    if (allowed) reply.header('access-control-allow-origin', origin).header('vary', 'origin');
  });
  // What a page's request asks of eToro is noted as its own
  app.addHook('onRequest', (req, _reply, done) => asFeature(`page: ${req.method} ${req.routeOptions.url ?? req.url.split('?')[0]}`, done));
  if (opts.dataDir) setLogFolder(join(opts.dataDir, 'logs'));
  app.get('/api/logs/rate-limit', async (_req, reply) => reply.type('text/plain; charset=utf-8').send(newestLog() ?? 'No log: eToro has not refused a request for being one too many.'));
  app.options('*', async (_req, reply) => reply.code(204)
    .header('access-control-allow-methods', 'GET,POST,PUT,PATCH,DELETE')
    .header('access-control-allow-headers', 'content-type, x-account').send());

  app.setErrorHandler((err: Error & { statusCode?: number }, _req, reply) => {
    if (err instanceof ZodError) return reply.code(400).send({ error: err.issues[0]?.message ?? 'Invalid request.' });
    if (err instanceof BrokerError) return reply.code(err.status).send({ error: err.message, outcomeUnknown: err.outcomeUnknown });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
    console.error(err);
    return reply.code(500).send({ error: 'Unexpected error in the local service.' });
  });

  const opens = new DayOpens(broker, store);
  if (opts.collectOpensMs) {
    opens.collect(() => store.instruments(), opts.collectOpensMs);
    app.addHook('onClose', async () => opens.stop());
  }
  const closings = new Closings(broker, store);
  const older = new OlderPrices(store, opens);
  const variants = new Variants(broker, older, undefined, store);
  // Before anything asks for an asset: it teaches shared/assets.ts what was found earlier
  const clashes = new Clashes(store, broker, { changed: () => variants.forget() });
  if (opts.assetCheckMs) {
    clashes.start(opts.assetCheckMs);
    app.addHook('onClose', async () => clashes.stop());
  }
  const market = new Market(broker, () => store.instruments(), closings, variants, opts.external);
  const spare = () => broker.spare?.() ?? Infinity;
  const outside = (s: string) => !!opts.external && sourceOf(s) !== null;
  const columns = opts.periods ? new Columns(store, { bars: (i, interval, count) => market.candles(i, interval, count), outside, spare, find: (s) => market.find(s) }) : null;
  const earnings = opts.periods ? new EarningsWatch(store) : null;
  if (columns) app.addHook('onClose', async () => { columns.stop(); earnings?.stop(); });
  if (opts.periods) {
    const periods = new Periods(store, {
      bars: (i, count) => market.candles(i, 'OneDay', count), closing: (i) => closings.latest(i), outside, spare,
      days: (i, bars) => columns?.takeDays(i, bars),
    });
    market.periods = periods;
    app.addHook('onClose', async () => periods.stop());
  }
  const instrument = (s: string) => market.find(s);
  const tradable = async (s: string): Promise<Instrument> => {
    const found = await instrument(s);
    if (found.id === FORMULA_ID) throw new BrokerError('A formula cannot be bought or sold.', 400);
    if (opts.external && sourceOf(found.symbol)) throw new BrokerError(`${found.symbol} is not available on eToro, so it cannot be bought or sold.`, 400);
    return found;
  };
  const olderPrices = () => {
    const ids = older.ids();
    return store.instruments().flatMap((i) => (ids.has(i.id) ? [i.symbol] : []));
  };
  /** How swings are found, set in the W column's header (the user's wish, 2026-12-19); in the main database, so in backups */
  const SWING_PARAMS_KEY = 'swing-params';
  try { setSwingParams(JSON.parse(store.setting(SWING_PARAMS_KEY) ?? 'null')); } catch { setSwingParams(null); }
  const state = (): AppState => ({
    mode: showReal ? 'real' : opts.mode, realAvailable: !!realAccount, maxOrderUsd: opts.maxOrderUsd, instruments: store.instruments(), lists: store.lists().map(({ id, name, favorite }) => ({ id, name, favorite })), flags: store.flags(), flagDates: store.flagDates(), groups: store.groups(), templates: store.templates(), tvSymbols: store.tvSymbols(), olderPrices: olderPrices(), availableParts: availableParts(store), assets: clashes.assets, swingParams: swingParams(),
  });

  app.get('/api/state', async () => state());
  app.post('/api/mode', async (req) => {
    const { mode } = z.object({ mode: z.enum(['demo', 'real']) }).parse(req.body);
    if (opts.mode !== 'demo') throw new BrokerError('The simulator has no other account.', 400);
    if (mode === 'real' && !realAccount) throw new BrokerError('The real account can only be shown with the eToro demo account set up (MODE=demo).', 400);
    showReal = mode === 'real';
    store.saveSetting('shown', mode);
    permission.known = false;
    await realAllowed();
    if (opts.nearCheckMs) void asFeature('levels close to being reached', () => near.check());
    return state();
  });

  const board = new QuoteBoard((list) => market.quotes(list));
  /** Instruments saved by an older version don't say what kind of market they belong to */
  const completeInstruments = async () => {
    const open = store.instruments().filter((i) => !i.market && i.id !== FORMULA_ID);
    if (!open.length) return;
    const found = new Map((await broker.describe(open.map((i) => i.id))).map((i) => [i.id, i.market]));
    for (const i of open) store.addInstrument({ ...i, market: found.get(i.id) ?? 'always' });
  };
  let completed: Promise<void> | null = null;
  /** The prices of a watchlist, and of some more symbols */
  app.get('/api/quotes', async (req) => {
    const q = z.object({ list: z.string().max(60).optional(), symbols: z.string().max(20_000).optional(), period: z.enum(['D', 'W', 'M', 'Y']).optional() }).parse(req.query);
    completed ??= completeInstruments().catch(() => { completed = null; });
    await completed;
    const known = new Map(store.instruments().map((i) => [i.symbol, i]));
    const items = (q.list ? store.listItems(q.list) : null) ?? [];
    const wanted = new Set([...items.flatMap((i) => i.symbol ?? []), ...(q.symbols?.split(',').filter(Boolean) ?? [])]);
    // A position can be in something that was never opened in this app
    const all = await Promise.all([...wanted].map((s) => known.get(s) ?? instrument(s).catch(() => null)));
    const quotes = await board.get(all.filter((i) => i !== null));
    if (market.periods) {
      // What can be seen, in its order: folded sections wait until they are unfolded
      let folded = false;
      const seen = items.flatMap((i) => {
        if (i.section !== undefined) folded = !!i.folded;
        return !folded && i.symbol && known.has(i.symbol) ? known.get(i.symbol)! : [];
      });
      market.periods.want(market.barsWanted(seen), q.period);
    }
    return quotes;
  });

  // The bars of the ticker whose bid the alarms compare: not the chart's, which can be of the regular hours or 24/7
  const alarmBars = (i: Instrument, interval: BaseInterval, count: number) => (i.id === FORMULA_ID || (opts.external && sourceOf(i.symbol))
    ? market.candles(i, interval, count) : broker.candles(i, interval, count));
  // Line alarms are measured on the chart's bars, like the line that was drawn
  const alarms = new Alarms(store, instrument, board.get, alarmBars, undefined, (i, interval, count) => market.candles(i, interval, count));
  if (opts.alarmCheckMs) {
    const timer = setInterval(() => asFeature('alarms', () => alarms.check()), opts.alarmCheckMs);
    app.addHook('onClose', async () => clearInterval(timer));
  }
  // Each account fills its own waiting list, whichever is shown
  const prices = { find: instrument, quotes: (list: Instrument[]) => broker.quotes(list), candles: (i: Instrument, interval: BaseInterval, count: number) => broker.candles(i, interval, count) };
  const autoFills = [
    { trading: main.trading, fill: new AutoFill(main.trading, store, prices) },
    ...(realAccount ? [{ trading: realAccount.trading, fill: new AutoFill(realAccount.trading, opts.real!.store, prices, undefined, { messages: store, label: REAL_LABEL, allowed: realAllowed }) }] : []),
  ];
  /** Positions in expiring futures that are gone: whether they expired shows in the history, looked at every 10 minutes at most */
  const lookedForExpiries = new Map<Trading, number>();
  const expiries = async (its: Trading) => {
    const gone = its.goneFutures();
    if (!gone.length || Date.now() - (lookedForExpiries.get(its) ?? 0) < 10 * 60_000) return;
    lookedForExpiries.set(its, Date.now());
    const account = its === main.trading ? main : realAccount;
    const closed = await account?.history.list().catch(() => null);
    if (!closed) return;
    const done: string[] = [];
    for (const g of gone) {
      const p = closed.find((c) => c.positionId === g.positionId);
      if (!p) continue;
      done.push(g.positionId);
      if (closeCause(p) !== 'expiry') continue;
      const net = netProfit(p);
      store.addCorporateEvent({
        id: `expiry:${its.key}:${p.positionId}`, symbol: assetOf(p.symbol), kind: 'expiry', time: Date.parse(p.closed) || Date.now(), account: its.key,
        text: `${its.key === 'real' ? REAL_LABEL : ''}${shownTicker(assetOf(p.symbol))}: the contract expired, so the position closed at ${priceText(p.closeRate)}. P/L ${net < 0 ? '−' : '+'}$${Math.abs(net).toFixed(2)}.`,
      });
    }
    its.settleFutures(done);
  };
  if (opts.waitingCheckMs) {
    const timer = setInterval(async () => {
      await asFeature('waiting list', () => Promise.all(autoFills.map(async (a) => {
        await a.fill.check();
        // Sets the alarms of filled orders, also while the page is closed
        if (a.trading.needsWatching()) await a.trading.account().catch(() => {});
        await expiries(a.trading);
      })));
    }, opts.waitingCheckMs);
    app.addHook('onClose', async () => clearInterval(timer));
  }
  // The real account's always, as its stop losses matter whichever is shown; the demo's while that is shown
  const levelsOf = (key: string, label: string, { broker: own, trading: its }: Pick<typeof main, 'broker' | 'trading'>) => {
    let loaded: ReturnType<typeof own.account> | null = null;
    const account = () => (loaded ??= own.account());
    return { key, label, positions: async () => (await account()).positions, orders: async () => (await account()).orders, waiting: () => its.waiting() };
  };
  const near = new NearLevelWatch(store, {
    accounts: () => [
      ...(shown() === main ? [levelsOf('main', '', main)] : []),
      ...(realAccount ? [levelsOf('real', REAL_LABEL, realAccount)] : []),
      // The app's, whichever account is shown
      { key: 'alarms', label: '', alarms: () => store.alarms() },
    ],
    // Alarms can also be on formulas and outside tickers
    find: instrument, quotes: board.get, candles: (i, count) => alarmBars(i, 'OneDay', count), spare,
  });
  if (opts.nearCheckMs) {
    void asFeature('levels close to being reached', () => near.check());
    const timer = setInterval(() => asFeature('levels close to being reached', () => near.check()), opts.nearCheckMs);
    app.addHook('onClose', async () => clearInterval(timer));
  }
  app.get('/api/alarms', async () => store.alarms());
  /** The watchlist's own columns of a list: what can be seen of it, in its order. cols = the columns that are shown. */
  app.get('/api/columns', async (req): Promise<ColumnsView> => {
    // symbol: one ticker instead of a list, for the top bar's hint (the user's wish, 2026-12-18)
    const q = z.object({ list: z.string().max(60).default(''), symbol: symbol.optional(), cols: z.string().max(200).default('') }).parse(req.query);
    const cols = new Set(q.cols.split(',').filter((c) => (COLUMN_KEYS as readonly string[]).includes(c)));
    const known = new Map(store.instruments().map((i) => [i.symbol, i]));
    const items: ListItem[] = q.symbol ? [{ symbol: q.symbol }] : list(q.list);
    let folded = false;
    const seen = items.flatMap((i) => {
      if (i.section !== undefined) folded = !!i.folded;
      return !folded && i.symbol && known.has(i.symbol) ? known.get(i.symbol)! : [];
    });
    const needsBars = ['ma', 'trend', 'osc', 'streak', 'drawdown', 'target', 'risk'].some((c) => cols.has(c));
    if (columns && needsBars) columns.want(seen);
    if (earnings && (cols.has('viewed') || cols.has('risk'))) earnings.want(seen);
    const top = columns?.spxTop() ?? null;
    const all = [...new Set(items.flatMap((i) => (i.symbol && known.has(i.symbol) ? [known.get(i.symbol)!] : [])))];
    const data: ColumnsView['data'] = {};
    const found: ColumnsView['earnings'] = {};
    const profits: NonNullable<ColumnsView['profits']> = {};
    const shares: NonNullable<ColumnsView['shares']> = {};
    const figures: NonNullable<ColumnsView['figures']> = {};
    const pending: NonNullable<ColumnsView['pending']> = { bars: [], earnings: [] };
    for (const i of all) {
      if (needsBars && columns?.pending(i)) pending.bars.push(i.symbol);
      if ((cols.has('viewed') || cols.has('risk')) && earnings?.pending(i)) pending.earnings.push(i.symbol);
      const d = needsBars ? columns?.data(i, top) : null;
      if (d) data[i.symbol] = d;
      const e = cols.has('viewed') ? earnings?.get(i) : null;
      if (e) found[i.symbol] = e;
      const p = cols.has('risk') ? earnings?.profit(i) : undefined;
      if (p !== undefined) profits[i.symbol] = p;
      const n = cols.has('risk') ? earnings?.shares(i) : null;
      if (n) shares[i.symbol] = n;
      const f = cols.has('risk') ? earnings?.figures(i) : undefined;
      if (f) figures[i.symbol] = f;
    }
    const view: ColumnsView = { spxTop: top, data, earnings: found, profits, shares, figures, pending, targets: cols.has('target') ? store.targets() : {} };
    if (cols.has('risk')) view.categories = riskCategories();
    if (cols.has('viewed')) {
      const opened: Record<string, number> = {};
      for (const p of await shown().history.list().catch(() => [])) {
        const t = Date.parse(p.opened);
        if (t > (opened[p.symbol] ?? 0)) opened[p.symbol] = t;
      }
      const alarmsSet: Record<string, number> = {};
      for (const a of store.alarms()) if (a.created > (alarmsSet[a.symbol] ?? 0)) alarmsSet[a.symbol] = a.created;
      Object.assign(view, {
        views: store.views(), added: q.symbol ? undefined : store.added(q.list), drawings: store.drawingChanges(), alarms: alarmsSet, opened,
        orders: (shown() === main ? store : opts.real!.store).lastOrders(),
      });
    }
    return view;
  });
  /** DEGIRO's categories set by hand in the R column, by asset, in the main database (so in backups) */
  const RISK_CATEGORIES_KEY = 'risk-categories';
  const riskCategories = (): Record<string, SetCategory> => { try { return JSON.parse(store.setting(RISK_CATEGORIES_KEY) ?? '{}'); } catch { return {}; } };
  app.put('/api/risk-category', async (req) => {
    const { symbol: s, category } = z.object({ symbol, category: z.enum(RISK_CATEGORIES).nullable() }).parse(req.body);
    store.saveSetting(RISK_CATEGORIES_KEY, JSON.stringify(withCategory(riskCategories(), assetOf(s), category, Date.now())));
    return { ok: true };
  });
  app.put('/api/swing-params', async (req) => {
    const int = (k: 'left' | 'right') => z.number().int().min(SWING_LIMITS[k].min).max(SWING_LIMITS[k].max);
    const p = z.object({ left: int('left'), right: int('right'), tentative: z.boolean() }).parse(req.body);
    setSwingParams(p);
    store.saveSetting(SWING_PARAMS_KEY, JSON.stringify(swingParams()));
    return swingParams();
  });
  app.post('/api/views', async (req) => {
    const { symbol: s, undo } = z.object({ symbol, undo: z.boolean().optional() }).parse(req.body);
    if (undo) return { changed: store.toggleView(assetOf(s)) };
    store.view(assetOf(s));
    return { changed: true };
  });
  /** Earnings of a US share, for the chart's markers */
  /** Swing highs and lows of the weekly trend (W column), for the chart; null while they are being read */
  // Shading below economic charts, from FRED; the figures change once a day at most
  let economy: { until: number; value: Promise<EconomyPeriods> } | null = null;
  app.get('/api/economy', async () => {
    const external = opts.external;
    if (!external) return { recessions: [], rates: [], balance: [] };
    if (!economy || economy.until < Date.now()) {
      const read = (s: string) => external.figures(s).catch(() => []);
      const value = Promise.all(['USREC', 'DFEDTAR', 'DFEDTARU', 'WALCL'].map((s) => read(`${s}.FRED`))).then(([rec, old, upper, walcl]) => ({
        recessions: recessionsOf(rec),
        rates: rateCycles([...old.filter((p) => !upper.length || p.time < upper[0].time), ...upper]),
        balance: balanceTrends(walcl),
      }));
      economy = { until: Date.now() + 6 * 3_600_000, value };
      // Tried again soon if FRED didn't answer
      void value.then((v) => { if (!v.recessions.length && economy) economy.until = Date.now() + 5 * 60_000; });
    }
    return economy.value;
  });
  app.get('/api/swings', async (req) => {
    const i = await instrument(asAssets(z.object({ symbol }).parse(req.query).symbol));
    if (!columns) return [];
    const found = columns.swings(i);
    if (found === null) columns.want([i]);
    return found;
  });
  /** Only for a ticker whose hint is open: the free key allows few requests. null = no company's share in the US. */
  const estimates = earnings ? new Estimates(store, opts.alphaKey ?? '') : null;
  app.get('/api/estimates', async (req): Promise<Forecast | null> => {
    const i = await instrument(asAssets(z.object({ symbol }).parse(req.query).symbol));
    const name = EarningsWatch.covered(i);
    // Funds have no estimates, and asking would use up the day's requests
    if (!estimates || !name || earnings!.profit(i) === null) return null;
    const last = earnings!.figures(i)?.lastYear;
    return estimates.of(i.symbol, name, last);
  });
  app.get('/api/earnings', async (req) => {
    const i = await instrument(asAssets(z.object({ symbol }).parse(req.query).symbol));
    earnings?.want([i]);
    return earnings?.get(i) ?? null;
  });
  app.put('/api/alarms', async (req) => {
    const a = z.object({ id: z.uuid(), symbol, price, line: alarmLine.optional() }).parse(req.body);
    return alarms.save(a.id, a.symbol, a.price, a.line);
  });
  app.post<{ Params: { id: string } }>('/api/alarms/:id/seen', async (req) => {
    const found = store.alarms().find((a) => a.id === req.params.id && a.triggered);
    if (found) store.saveAlarm({ ...found, seen: true });
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>('/api/alarms/:id', async (req) => {
    store.deleteAlarm(req.params.id);
    return { ok: true };
  });

  const etoroAlerts = new EtoroAlerts(broker, store);
  if (opts.etoroAlertCheckMs) {
    void asFeature("eToro's notifications", () => etoroAlerts.check());
    const timer = setInterval(() => asFeature("eToro's notifications", () => etoroAlerts.check()), opts.etoroAlertCheckMs);
    app.addHook('onClose', async () => clearInterval(timer));
  }
  app.get('/api/etoro-alerts', async (): Promise<EtoroAlertsView> => ({ alerts: etoroAlerts.unseen(), problem: etoroAlerts.problem }));
  app.post<{ Params: { id: string } }>('/api/etoro-alerts/:id/seen', async (req) => {
    store.seenEtoroAlert(req.params.id);
    return { ok: true };
  });
  /** Notifications belong to the account shown (the user's wish, 2026-12-19): eToro's own are the real account's: all 64 stop-loss and take-profit hits in them matched its closed positions, none the demo's, though the key reaches both */
  const shownKey = () => (shown() === main ? 'main' : 'real');
  const accountOf = (e: CorporateEvent) => e.account ?? (e.id.startsWith('near:real:') || e.text.startsWith(REAL_LABEL) ? 'real'
    : e.id.startsWith('near:main:') || e.kind === 'waiting' ? 'main' : undefined);
  app.get('/api/notifications', async (): Promise<NotificationsView> => {
    const key = shownKey();
    return {
      etoro: key === 'real' ? etoroAlerts.latest : [], fills: shown().trading.fills(), problem: key === 'real' ? etoroAlerts.problem : null,
      corporate: store.corporateEvents().filter((e) => { const of = accountOf(e); return !of || of === key; })
        .map((e) => (e.text.startsWith(REAL_LABEL) ? { ...e, text: e.text.slice(REAL_LABEL.length) } : e)),
      read: store.readIds(), unread: store.readIds(false), seen: Number(store.setting(`notifications-seen-${key}`) ?? 0),
    };
  });
  /** When the list was last opened: the badge counts only what came after (like eToro's), read or not */
  app.post('/api/notifications/seen', async (req) => {
    const { time } = z.object({ time: z.number().int().nonnegative() }).parse(req.body);
    const key = `notifications-seen-${shownKey()}`;
    if (time > Number(store.setting(key) ?? 0)) store.saveSetting(key, String(time));
    return { ok: true };
  });
  /** Only remembered in this app: eToro's own read marks are not changed */
  app.post('/api/notifications/read', async (req) => {
    const { ids, read } = z.object({ ids: z.array(z.string().min(1).max(300)).max(5000), read: z.boolean().default(true) }).parse(req.body);
    store.markRead(ids, read);
    return { ok: true };
  });

  app.get('/api/zacks', async (req) => zacksRank(z.object({ symbol: z.string().regex(/^[A-Z]{1,6}(\.[A-Z])?$/) }).parse(req.query).symbol, store));

  // The nearest of eToro's dated futures of a ticker to expire: asked for once in 6 hours
  const expiring = new Map<string, { at: number; list: Expiry[] }>();
  app.get('/api/future', async (req) => {
    const wanted = z.object({ symbol }).parse(req.query).symbol;
    const names = futuresOf(wanted, Date.now());
    if (!names.length || !broker.expiries) return { future: null };
    let known = expiring.get(wanted);
    if (!known || Date.now() - known.at > 6 * 3_600_000) {
      known = { at: Date.now(), list: await broker.expiries(names) };
      expiring.set(wanted, known);
    }
    return { future: nearestExpiry(known.list, Date.now()) };
  });

  app.get('/api/etoro/watchlists', async () => (await broker.watchlists?.()) ?? []);
  // What eToro says about a company or coin, kept a week
  app.get('/api/about', async (req) => {
    const wanted = asAssets(z.object({ symbol }).parse(req.query).symbol).toUpperCase();
    const saved = store.setting(`about-${wanted}`);
    const old = saved ? (JSON.parse(saved) as { at: number; about: About | null }) : null;
    if (old && Date.now() - old.at < 7 * 86_400_000) return { about: old.about };
    const about = (await broker.about?.(wanted)) ?? null;
    if (broker.about) store.saveSetting(`about-${wanted}`, JSON.stringify({ at: Date.now(), about }));
    return { about };
  });

  const logos = opts.dataDir ? new Logos(broker, join(opts.dataDir, 'logos')) : null;
  app.get('/api/logo', async (req, reply) => {
    const logo = await logos?.get(z.object({ symbol: z.string().regex(/^[\w-][\w.-]{0,39}$/) }).parse(req.query).symbol);
    if (!logo) return reply.code(404).header('cache-control', 'no-store').send({ error: 'No logo.' });
    return reply.type(logo.type).header('cache-control', 'private, max-age=604800').header('x-content-type-options', 'nosniff')
      .header('cross-origin-resource-policy', 'same-site').header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'").send(logo.data);
  });

  /** Prices that the broker doesn't have, and the real opening prices of US shares */
  app.post('/api/older', async (req) => {
    if (opts.mode === 'sim') throw new BrokerError("The simulator's prices are invented, so real ones don't fit.", 400);
    const found = await instrument(z.object({ symbol: z.string().min(1).max(100) }).parse(req.body).symbol);
    const result = await older.add(found);
    const { added } = found.market === 'us' ? await opens.addOlder(found).catch(() => ({ added: 0 })) : { added: 0 };
    return { ...result, opens: added };
  });

  const dividends = new Dividends();
  app.get('/api/dividends', async (req) => (opts.mode === 'sim' ? [] : dividends.get(await instrument(z.object({ symbol }).parse(req.query).symbol))));

  /** They can differ between the accounts */
  const leverages = new Map<string, { until: number; value: Promise<Record<Side, Leverages['options']>> }>();
  app.get('/api/leverages', async (req): Promise<Leverages> => {
    const q = z.object({ symbol, side: z.enum(['buy', 'sellShort']) }).parse(req.query);
    const i = await tradable(q.symbol);
    const account = shown();
    const key = `${account === main ? 'main' : 'real'}:${i.id}`;
    let known = leverages.get(key);
    if (!known || known.until < Date.now()) {
      known = { until: Date.now() + 6 * 3_600_000, value: account.broker.leverages?.(i) ?? Promise.resolve({ buy: [], sellShort: [] }) };
      leverages.set(key, known);
      known.value.catch(() => leverages.delete(key));
    }
    return { options: (await known.value)[q.side] };
  });

  app.get('/api/search', async (req) => market.search(z.object({ q: z.string().trim().max(100) }).parse(req.query).q));

  app.get('/api/candles', async (req) => {
    const q = candleQuery.parse(req.query);
    // A chart is always of the asset. Which of its listings the bars are from depends on the interval.
    return market.candles(await instrument(asAssets(q.symbol)), q.interval, q.count);
  });
  /** The other listings of an asset, so that an order can be for one of them */
  app.get('/api/variants', async (req): Promise<{ symbol: string; label: string }[]> => {
    const found = await variants.of(await instrument(asAssets(z.object({ symbol }).parse(req.query).symbol)));
    return found.map((i) => ({ symbol: i.symbol, label: sessionLabel(i.symbol)! }));
  });

  /** Makes an instrument known, so that it can be opened and put into watchlists */
  app.post('/api/instruments', async (req) => {
    const body = z.object({ symbol }).parse(req.body);
    const wanted = asAssets(body.symbol);
    const known = store.instruments().find((i) => i.symbol === wanted);
    if (!known) store.addInstrument(await instrument(wanted.toUpperCase()));
    return state();
  });

  const list = (id: string) => {
    const items = store.listItems(id);
    if (!items) throw new BrokerError('That watchlist no longer exists.', 404);
    return items;
  };
  app.get<{ Params: { id: string } }>('/api/lists/:id', async (req) => list(req.params.id));
  /**
   * A list's change with its tickers' subitems kept the same at their other places (syncSubitems(), the user's wish of 2026-12-19):
   * what is to be saved, by list. `apart` = lists that change in the same request, which sync only themselves.
   */
  const withSubitems = (id: string, items: ListItem[], apart: string[] = []) => {
    const ids = new Map(store.instruments().map((i) => [i.symbol, i.id]));
    const known: Known = { isFormula: (s) => ids.get(s) === 0, tvSymbols: store.tvSymbols() };
    const others = () => new Map(store.lists().filter((l) => l.id !== id && !apart.includes(l.id)).map((l) => [l.id, store.listItems(l.id)!]));
    const r = syncSubitems(list(id), items, others, known);
    return new Map([[id, r.items], ...r.others]);
  };
  app.get<{ Params: { id: string } }>('/api/lists/:id/sections', async (req) => {
    list(req.params.id);
    return store.sectionUses(req.params.id);
  });
  app.post<{ Params: { id: string } }>('/api/lists/:id/used', async (req) => {
    const { section } = z.object({ section: z.string().max(200) }).parse(req.body);
    if (!list(req.params.id).some((i) => i.section === section)) throw new BrokerError('That section no longer exists.', 404);
    store.useSection(req.params.id, section);
    return { ok: true };
  });
  app.get<{ Params: { id: string } }>('/api/lists/:id/noted', async (req) => notedEntries(list(req.params.id), store.notes(), store.tvSymbols(), store.tvAliases()));
  /** Tickers that go from one list to another: both are saved or neither, and only if neither was changed meanwhile */
  app.put('/api/lists', async (req) => {
    const changes = z.array(z.object({ id: z.string().max(60), before: z.array(listItem).max(5000), items: z.array(listItem).max(5000) })).min(1).max(2)
      .refine((all) => new Set(all.map((c) => c.id)).size === all.length, 'Each list once.').parse(req.body);
    const known = new Set(store.instruments().map((i) => i.symbol));
    const content = (items: ListItem[]) => JSON.stringify(items.map((i) => [i.section ?? null, i.symbol ?? null, i.tv ?? null]));
    const now = changes.map((c) => list(c.id));
    if (changes.some((c, n) => content(c.before) !== content(now[n]))) throw new BrokerError('The watchlist was changed meanwhile, so nothing was moved or copied. Try again.', 409);
    if (changes.some((c) => c.items.some((i) => i.symbol && !known.has(i.symbol)))) throw new BrokerError('Unknown ticker.', 400);
    const saved = changes.map((c, n) => {
      // What is folded now stays so
      const folds = new Map(now[n].flatMap((i) => (i.section !== undefined ? [[i.section, i.folded] as const] : [])));
      return { id: c.id, items: c.items.map((i) => (i.section !== undefined && folds.has(i.section) ? { ...i, folded: folds.get(i.section) } : i)) };
    });
    const ids = saved.map((c) => c.id);
    const all = new Map(saved.flatMap((c) => [...withSubitems(c.id, c.items, ids)]));
    store.transaction(() => all.forEach((items, id) => store.saveListItems(id, items)));
    return saved.map((c) => ({ id: c.id, items: all.get(c.id)! }));
  });
  app.post('/api/lists', async (req) => {
    store.addList(listName.parse(req.body).name);
    return state();
  });
  app.patch<{ Params: { id: string } }>('/api/lists/:id', async (req) => {
    list(req.params.id);
    const { name, favorite } = listName.partial().extend({ favorite: z.boolean().optional() }).parse(req.body);
    if (name !== undefined) store.renameList(req.params.id, name);
    if (favorite !== undefined) store.setFavorite(req.params.id, favorite);
    return state();
  });
  app.put('/api/favorite-lists', async (req) => {
    store.orderFavorites(z.array(z.string()).max(500).parse(req.body));
    return state();
  });
  app.put<{ Params: { id: string } }>('/api/lists/:id', async (req) => {
    list(req.params.id);
    const items = z.array(listItem).max(5000).parse(req.body);
    const known = new Set(store.instruments().map((i) => i.symbol));
    if (items.some((i) => i.symbol && !known.has(i.symbol))) throw new BrokerError('Unknown ticker.', 400);
    const all = withSubitems(req.params.id, items);
    store.transaction(() => all.forEach((next, id) => store.saveListItems(id, next)));
    return all.get(req.params.id)!;
  });
  app.delete<{ Params: { id: string } }>('/api/lists/:id', async (req) => {
    if (store.lists().length < 2) throw new BrokerError('The last watchlist cannot be deleted.', 400);
    store.deleteList(req.params.id);
    return state();
  });
  app.put('/api/flags', async (req) => {
    // at: given when a change is undone, so that the flag gets its old day back
    const { key, color, at } = z.object({ key: z.string().min(1).max(1100), color: z.enum(FLAGS).nullable(), at: z.number().nullable().optional() }).parse(req.body);
    store.setFlag(key, color, false, at);
    return state();
  });

  const importer = new WatchlistImporter(broker, store, opts.external);
  app.post('/api/import/watchlists', { bodyLimit: 20 * 1024 * 1024 }, async (req) => {
    const { data, keys } = z.object({ data: tvWatchlists, keys: z.array(z.string()).optional() }).parse(req.body);
    return importer.run(data.lists, keys);
  });

  app.put('/api/tv-symbols', async (req) => {
    const body = z.object({
      symbol, tvSymbol: z.string().trim().toUpperCase().max(200)
        .refine((s) => /^([A-Z0-9_]+:)?[A-Z0-9._!&\-]{1,40}$|^$/.test(s) || parseFormula(s), 'Use a TradingView symbol such as NASDAQ:AAPL.'),
    }).parse(req.body);
    store.setTvSymbol(body.symbol, body.tvSymbol);
    return state();
  });

  app.post('/api/groups', async (req) => {
    // id: given when the deletion of a group is undone
    const body = z.object({ name: z.string().trim().min(1).max(40), id: z.string().min(1).max(64).optional(), symbol: symbol.optional() }).parse(req.body);
    const { name, id } = body;
    // Every group of the user's own is of one ticker (the user's wish, 2026-12-21)
    if (!body.symbol && id !== TV_GROUP) throw new BrokerError('Choose a ticker.', 400);
    if (!store.groups().some((g) => g.id === id)) store.addGroup(id ?? randomUUID(), name, id === TV_GROUP ? undefined : body.symbol);
    return state();
  });
  app.put('/api/group-order', async (req) => {
    const ids = z.array(z.string()).max(1000).parse(req.body);
    if (ids.some((id) => LINE_GROUPS.includes(id))) throw new BrokerError('The groups of lines keep their places.', 400);
    store.orderGroups(ids);
    return state();
  });
  app.patch<{ Params: { id: string } }>('/api/groups/:id', async (req) => {
    store.setGroupVisible(req.params.id, z.object({ visible: z.boolean() }).parse(req.body).visible);
    return state();
  });
  app.delete<{ Params: { id: string } }>('/api/groups/:id', async (req) => {
    if (LINE_GROUPS.includes(req.params.id) || req.params.id === DEFAULT_GROUP) throw new BrokerError('Built-in groups cannot be deleted.', 400);
    // The page deletes a ticker's drawings first: the group itself goes only once no ticker has any in it
    if (!store.groupUsed(req.params.id)) store.deleteGroup(req.params.id);
    return state();
  });

  app.get('/api/drawings', async (req) => store.drawings(z.object({ symbol }).parse(req.query).symbol));
  app.put('/api/drawings', async (req) => {
    const d = drawingBody.parse(req.body);
    const group = store.groups().find((g) => g.id === d.groupId);
    if (LINE_GROUPS.includes(d.groupId) || !group || (group.symbol && group.symbol !== d.symbol)) throw new BrokerError('Unknown drawing group.', 400);
    store.saveDrawing(d);
    store.drawingChanged(d.symbol);
    return d;
  });
  app.delete<{ Params: { id: string } }>('/api/drawings/:id', async (req) => {
    const of = store.drawingSymbol(req.params.id);
    store.deleteDrawing(req.params.id);
    // Its alarms go with it
    for (const a of store.alarms()) if (a.line?.drawing === req.params.id) store.deleteAlarm(a.id);
    if (of) store.drawingChanged(of);
    return { ok: true };
  });

  app.get('/api/notes', async (req) => {
    const query = z.object({ symbol: symbol.optional(), tv: z.string().min(1).max(1000).optional() })
      .refine((q) => (q.symbol === undefined) !== (q.tv === undefined), 'Either a ticker or a TradingView ticker.').parse(req.query);
    // tv = of a ticker without prices, which the app only knows by that name
    const { tv } = query;
    if (tv !== undefined) return store.notes().filter((n) => !n.symbol && !!n.tvSymbol && sameTicker(tv, n.tvSymbol));
    const s = query.symbol!;
    const own = store.tvSymbols()[s] ?? guessTvSymbol(s);
    const aliases = store.tvAliases();
    return store.notes().filter((n) => (n.symbol ? n.symbol === s : !!n.tvSymbol && (aliases.get(n.tvSymbol.toUpperCase()) === s || sameTicker(own, n.tvSymbol))));
  });
  /** With the ticker that stands for TradingView's, so that it can be opened */
  const withTickers = (notes: Note[]) => {
    const aliases = store.tvAliases();
    return notes.map((n) => {
      const known = n.symbol ?? aliases.get(n.tvSymbol?.toUpperCase() ?? '');
      return known ? { ...n, symbol: known } : n;
    });
  };
  app.get('/api/notes/search', async (req) => {
    const words = z.object({ q: z.string().max(100) }).parse(req.query).q.toLowerCase().split(/\s+/).filter(Boolean);
    const found = store.notes().filter((n) => {
      const all = `${n.symbol ?? ''} ${shownTicker(n.symbol)} ${n.tvSymbol ?? ''} ${n.title} ${n.text}`.toLowerCase();
      return words.every((w) => all.includes(w));
    });
    return { total: found.length, notes: withTickers(found.slice(0, 50)) };
  });
  app.get('/api/notes/favorites', async () => withTickers(store.notes().filter((n) => n.favorite)));
  app.put<{ Params: { id: string } }>('/api/notes/:id/favorite', async (req) => {
    store.favoriteNote(req.params.id, z.object({ favorite: z.boolean() }).parse(req.body).favorite);
    return { ok: true };
  });
  app.put<{ Params: { id: string } }>('/api/notes/:id/ticker', async (req) => {
    store.moveNote(req.params.id, asAssets(z.object({ symbol }).parse(req.body).symbol));
    return { ok: true };
  });
  app.put('/api/notes', async (req) => {
    const note: Note = { ...noteBody.parse(req.body), created: Date.now(), modified: Date.now() };
    store.saveNote(note);
    return note;
  });
  app.delete<{ Params: { id: string } }>('/api/notes/:id', async (req) => {
    store.deleteNote(req.params.id);
    return { ok: true };
  });

  app.post('/api/import', { bodyLimit: 20 * 1024 * 1024 }, async (req): Promise<ImportResult> => {
    const { data, preview, symbol: target } = importBody.parse(req.body);

    if (data.format === NOTES_FORMAT) {
      const result: ImportResult = { kind: 'note', added: 0, updated: 0, unchanged: 0, skipped: [], remarks: [] };
      const existing = new Map(store.notes().map((n) => [n.id, n]));
      const save: Note[] = [];
      for (const n of data.notes) {
        const [title, text] = [(n.title ?? '').trim(), (n.text ?? '').replaceAll('\r\n', '\n').trim()];
        if (!title && !text) { result.skipped.push({ name: 'note', reason: 'empty' }); continue; }
        const note: Note = { id: `tv-${n.id}`, title: '', text: withoutTitle(title, text), created: Math.round(n.created * 1000), modified: Math.round(n.modified * 1000), ...(n.symbol ? { tvSymbol: n.symbol } : {}) };
        const old = existing.get(note.id);
        // A note changed here later than on TradingView keeps the version of this app
        if (old && old.modified >= note.modified) { result.unchanged++; continue; }
        if (old) result.updated++; else result.added++;
        save.push(note);
      }
      if (!preview) store.transaction(() => save.forEach((n) => store.saveNote(n)));
      return result;
    }

    if (!target || !store.instruments().some((i) => i.symbol === target)) throw new BrokerError('Choose a ticker.', 400);
    const { drawings, skipped, changed } = convertDrawings(data as TvDrawings);
    const existing = new Map(store.drawings(target).map((d) => [d.id, d]));
    const result: ImportResult = { kind: 'drawing', added: 0, updated: 0, unchanged: 0, skipped, remarks: [] };
    if (changed.intervals) result.remarks.push(`${changed.intervals} of them ${changed.intervals === 1 ? 'is' : 'are'} hidden on some lower intervals on TradingView, but will show there in this app.`);
    if (changed.extended) result.remarks.push(`${changed.extended} extended in a way this app doesn't have, and will be shorter.`);
    const save: Drawing[] = [];
    for (const { key, ...shape } of drawings) {
      const id = drawingId(target, key);
      const old = existing.get(id);
      const checked = drawingBody.safeParse({ ...shape, id, symbol: target, groupId: old?.groupId ?? TV_GROUP });
      if (!checked.success) { skipped.push({ name: shape.type, reason: 'has unusual values' }); continue; }
      if (old) result.updated++; else result.added++;
      save.push(checked.data);
    }
    if (!preview && save.length) {
      store.transaction(() => {
        if (store.groups().some((g) => g.id === TV_GROUP)) store.setGroupVisible(TV_GROUP, true);
        else store.addGroup(TV_GROUP, 'TradingView');
        save.forEach((d) => store.saveDrawing(d));
      });
    }
    return result;
  });

  app.put('/api/templates', async (req) => {
    store.saveTemplate(templateBody.parse(req.body));
    return state();
  });
  app.delete<{ Params: { id: string } }>('/api/templates/:id', async (req) => {
    store.deleteTemplate(req.params.id);
    return state();
  });

  /** The service runs on the user's own computer, so it can open the folder there. Which one isn't up to the page. */
  app.post('/api/settings-folder', async () => {
    if (!opts.dataDir || !opts.showFolder) throw new BrokerError('The folder cannot be opened.', 400);
    opts.showFolder(opts.dataDir);
    return { path: opts.dataDir };
  });

  const backups = opts.dataDir ? new Backups({ [opts.mode]: store, ...(opts.real && opts.mode === 'demo' ? { real: opts.real.store } : {}) }, join(opts.dataDir, 'backups')) : null;
  // Once: groups of drawings are of one ticker each, after a backup
  if (store.unsplitGroups().length) {
    backups?.save('before-change');
    store.transaction(() => store.splitGroups());
  }
  // Once: titles of notes imported before the importer moved them into the text, after a backup; times stay, so that a later
  // import still finds them unchanged
  if (!store.setting(TITLES_MERGED)) {
    const titled = store.notes().filter((n) => n.title.trim());
    if (titled.length) {
      backups?.save('before-change');
      store.transaction(() => titled.forEach((n) => store.saveNote({ ...n, title: '', text: withoutTitle(n.title, n.text) })));
      console.log(`Notes: ${titled.length} titles moved into the text.`);
    }
    store.saveSetting(TITLES_MERGED, '1');
  }
  if (backups && opts.backupCheckMs) {
    backups.start(opts.backupCheckMs);
    app.addHook('onClose', async () => backups.stop());
  }
  const saved = () => {
    if (!backups) throw new BrokerError('This service has no folder for backups.', 400);
    return backups;
  };
  const corporate = new Corporate(store, {
    held: async () => {
      const accounts = await Promise.all([main, ...(realAccount ? [realAccount] : [])].map((a) => a.broker.account()));
      return [...accounts.flatMap((a) => [...a.positions, ...a.orders]), ...(opts.real?.store.waiting() ?? [])].map((x) => x.symbol);
    },
    find: instrument, candles: (i) => broker.candles(i, 'OneDay', 1000), quotes: (list) => broker.quotes(list), describe: (ids) => broker.describe(ids),
    stores: [store, ...(opts.real ? [opts.real.store] : [])], backup: () => { backups?.save('before-change'); },
    forget: (id) => {
      closings.forget(id);
      for (const i of store.instruments()) if (i.id === id) { market.periods?.forget(i.symbol); columns?.forget(i.symbol); }
    },
  });
  if (opts.corporateCheckMs) {
    corporate.start(opts.corporateCheckMs);
    app.addHook('onClose', async () => corporate.stop());
  }
  /** The simulator's prices are invented */
  app.get('/api/splits', async (req) => (opts.mode === 'sim' ? [] : corporate.splits(z.object({ symbol }).parse(req.query).symbol)));
  // Below the price chart: P/E of US shares, CBBI of Bitcoin (the user's wish, 2026-12-19)
  const valuations = new Valuations({
    store, earnings, splits: (s) => corporate.splits(s), alphaKey: opts.alphaKey ?? '',
    estimates: estimates ? async (i) => { const name = EarningsWatch.covered(i); return name ? estimates.years(i.symbol, name) : null; } : null,
    forwardPe: async (name) => (await zacksRank(name, store)).forwardPe ?? null,
  });
  app.get('/api/valuation', async (req): Promise<Valuation> => {
    if (opts.mode === 'sim') return { kind: 'none', reason: 'No valuation in the simulator' };
    return valuations.of(await instrument(asAssets(z.object({ symbol }).parse(req.query).symbol)));
  });
  // Fear & Greed below the chart (the user's wish, 2026-12-19)
  const putCalls = new PutCalls(store, opts.alphaKey ?? '');
  if (opts.putCallMs && opts.external && opts.alphaKey) {
    const timer = setInterval(() => void putCalls.step(), opts.putCallMs);
    app.addHook('onClose', async () => clearInterval(timer));
  }
  const fearGreeds = new FearGreeds({ store, breadth: opts.external?.sources.breadth ?? null, fred: opts.external?.sources.fred ?? null, putCall: () => putCalls.series() });
  app.get('/api/fear-greed', async (req): Promise<FearGreed> => {
    if (opts.mode === 'sim') return { kind: 'none', reason: 'No Fear & Greed in the simulator' };
    try {
      return await fearGreeds.of(await instrument(asAssets(z.object({ symbol }).parse(req.query).symbol)));
    } catch (e) { return { kind: 'none', reason: (e as Error).message }; }
  });
  app.post('/api/corporate/undo', async (req) => {
    corporate.undo(z.object({ id: z.string().max(300) }).parse(req.body).id);
    return { ok: true };
  });

  app.get('/api/backup', async () => saved().view());
  app.put('/api/backup', async (req) => {
    saved().setEvery(z.object({ every: z.enum(BACKUP_EVERY) }).parse(req.body).every);
    return saved().view();
  });
  app.get('/api/backup/file', async (_req, reply) => reply.type('application/json; charset=utf-8').header('content-disposition', `attachment; filename="${saved().fileName()}"`)
    .header('access-control-expose-headers', 'content-disposition').send(saved().text()));
  app.post('/api/backup/import', { bodyLimit: 200 * 1024 * 1024 }, async (req) => saved().import(req.body));
  app.post('/api/backup/folder', async () => {
    if (!opts.showFolder) throw new BrokerError('The folder cannot be opened.', 400);
    mkdirSync(saved().folder, { recursive: true });
    opts.showFolder(saved().folder);
    return { path: saved().folder };
  });
  /** What the page keeps in the browser (view, styles, hidden markers), so that backups have it too */
  app.put('/api/browser-settings', async (req) => {
    backups?.saveBrowser(z.record(z.string().regex(/^etoro-trading-/).max(100), z.string().max(500_000)).parse(req.body));
    return { ok: true };
  });

  app.get('/api/history', async () => shown().history.list());

  /** eToro's type of each of these tickers, for the lower panel's filters. Asked for once, 150 at a time, and kept. */
  const TYPES = 'asset-types';
  app.get('/api/types', async (req): Promise<Record<string, string>> => {
    const wanted = [...new Set(z.object({ symbols: z.string().max(20_000) }).parse(req.query).symbols.split(',').filter(Boolean))];
    const known = JSON.parse(store.setting(TYPES) ?? '{}') as Record<string, string>;
    const missing = wanted.filter((s) => !Object.hasOwn(known, s) && /^[\w.-]{1,40}$/.test(s) && !outside(s));
    try {
      for (let i = 0; i < missing.length; i += 150) {
        const chunk = missing.slice(i, i + 150);
        const found = await (broker.listed?.(chunk) ?? broker.findMany(chunk));
        const types = new Map(found.map((x) => [x.symbol.toUpperCase(), x.type]));
        // '' = eToro has no such ticker, so it isn't asked again
        for (const s of chunk) known[s] = types.get(s.toUpperCase()) ?? '';
        store.saveSetting(TYPES, JSON.stringify(known));
      }
    } catch (e) {
      // Those found so far; the rest are asked for the next time
      console.error((e as Error).message);
    }
    return Object.fromEntries(wanted.flatMap((s) => (Object.hasOwn(known, s) ? [[s, known[s]]] : [])));
  });

  /*
   * Deposits and withdrawals (the Transfers tab): those entered by hand, in the shown account's database, and those eToro
   * reports, which are only eToro Money's (the real account's; read at most every 10 minutes)
   */
  const etoroMoney = new Map<object, { at: number; list: BookTransfer[] }>();
  /** eToro Money transfers' exact dollars per unit from imported statements, by id (setting of the account's database) */
  const MONEY_RATES = 'etoro-money-rates';
  const moneyTransfers = async (account: ReturnType<typeof shown>): Promise<BookTransfer[]> => {
    const kept = etoroMoney.get(account);
    if (kept && Date.now() - kept.at < 10 * 60_000) return kept.list;
    const list = (await account.broker.cashTransfers?.() ?? []).map((t): BookTransfer => ({
      id: `etoro-money:${t.time}:${t.kind}:${t.amount}`, time: t.time, kind: t.kind, amount: t.amount, currency: t.currency, source: 'etoro-money',
    }));
    etoroMoney.set(account, { at: Date.now(), list });
    return list;
  };
  /** Dollars per unit by currency and day, from eToro's daily closes: past days' don't change */
  const rates = new Map<string, number | null>();
  const allTransfers = async (account: ReturnType<typeof shown>): Promise<TransfersView> => {
    let problem: string | undefined;
    const money = await moneyTransfers(account).catch((e) => { problem = (e as Error).message; return []; });
    const exact = JSON.parse(account.store.setting(MONEY_RATES) ?? '{}') as Record<string, number>;
    const list = [...account.store.transfers(), ...money.map((t) => (exact[t.id] ? { ...t, rate: exact[t.id] } : t))].sort(byTime);
    const key = (t: BookTransfer) => `${t.currency}|${t.time.slice(0, 10)}`;
    const missing = list.filter((t) => t.currency !== 'USD' && !t.rate && !rates.has(key(t)));
    if (missing.length) {
      const found = await inDollars(account.broker, missing.map((t) => ({ time: t.time, kind: t.kind, amount: t.amount, currency: t.currency, source: t.source })));
      const today = new Date().toISOString().slice(0, 10);
      found.forEach((f, i) => { if (f.rate || key(missing[i]).slice(4) < today) rates.set(key(missing[i]), f.rate ?? null); });
    }
    return { list: list.map((t) => inUsd(t, rates.get(key(t)) ?? null)), problem };
  };
  /** The shown account's database, if the page shows the same account (as for trading, but a read-only key may edit these) */
  const book = (req: FastifyRequest) => {
    const account = shown();
    if ((account !== main) !== (req.headers['x-account'] === 'real')) throw new BrokerError('The other account is shown now, so nothing was changed. Check which account this page shows and try again.', 409);
    return account.store;
  };
  app.get('/api/transfers', async () => allTransfers(shown()));
  /** Deposits and withdrawals of an account statement's Account Activity (More → Export → Import statement) */
  app.put('/api/transfers/import', async (req) => {
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/).refine((d) => !Number.isNaN(Date.parse(d)), 'Not a time');
    const money = z.number().finite().positive().max(1e10);
    const { transfers } = z.object({ transfers: z.array(z.object({
      time: day, kind: z.enum(['deposit', 'withdrawal']), usd: money, amount: money, currency: z.string().regex(/^[A-Z]{3}$/),
      method: z.string().max(200), fee: z.number().finite().min(0).max(1e8).optional(), money: z.boolean().optional(),
    })).max(10_000) }).parse(req.body);
    const store = book(req);
    const account = shown();
    const fromMoney = await moneyTransfers(account).catch(() => []);
    const merged = mergeTransfers(store.transfers(), fromMoney, transfers);
    for (const t of [...merged.add, ...merged.corrected]) store.saveTransfer(t);
    if (Object.keys(merged.moneyRates).length) {
      store.saveSetting(MONEY_RATES, JSON.stringify({ ...JSON.parse(store.setting(MONEY_RATES) ?? '{}'), ...merged.moneyRates }));
    }
    return { added: merged.add.length, corrected: merged.corrected.length, already: merged.already, exact: Object.keys(merged.moneyRates).length, unmatched: merged.unmatched, view: await allTransfers(account) };
  });
  app.put('/api/transfers', async (req) => {
    const t = z.object({
      id: z.string().max(100).optional(),
      time: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => !Number.isNaN(Date.parse(d)), 'Not a date'),
      kind: z.enum(['deposit', 'withdrawal']),
      amount: z.number().positive().max(1e10),
      currency: z.string().regex(/^[A-Z]{3}$/),
      rate: z.number().positive().max(1e6).nullable().optional(),
      note: z.string().max(500).optional(),
    }).parse(req.body);
    const store = book(req);
    if (t.id && !store.transfers().some((x) => x.id === t.id)) throw new BrokerError('That transfer is gone.', 404);
    const saved: BookTransfer = { ...t, id: t.id ?? randomUUID(), rate: t.currency === 'USD' ? null : t.rate ?? null, note: t.note?.trim() || undefined, source: 'manual' };
    store.saveTransfer(saved);
    return allTransfers(shown());
  });
  app.delete('/api/transfers/:id', async (req) => {
    book(req).deleteTransfer(z.object({ id: z.string().max(100) }).parse(req.params).id);
    return allTransfers(shown());
  });
  /** The shown account's closed positions, deposits and withdrawals, with summaries, as an Excel workbook */
  app.get('/api/export', async (_req, reply) => {
    const account = shown();
    const mode: Mode = showReal ? 'real' : opts.mode;
    const positions = await account.history.list();
    const value = await account.trading.account().then((a) => summary(a, {}).total, () => null);
    const all = await allTransfers(account);
    const transfers: Transfer[] = [...all.list].reverse().map((t) => ({
      time: t.time, kind: t.kind, amount: t.amount, currency: t.currency, rate: t.usedRate ?? undefined,
      source: t.source === 'etoro-money' ? 'eToro Money' : t.note ? `Entered: ${t.note}` : 'Entered in the app',
    }));
    const transfersProblem = all.problem;
    const at = new Date();
    return reply.header('content-type', XLSX_TYPE).header('content-disposition', `attachment; filename="${exportFileName(mode, at)}"`)
      .header('access-control-expose-headers', 'content-disposition')
      .send(exportWorkbook({ mode, positions, transfers, transfersProblem, value, at }));
  });
  /** Tax information of a year for the shown account (More → Tax information), with NBP rates of złoty */
  const nbp = new NbpRates(store);
  app.get('/api/tax', async (req, reply) => {
    const { year } = z.object({ year: z.coerce.number().int().min(2000).max(new Date().getFullYear()) }).parse(req.query);
    const account = shown();
    const mode: Mode = showReal ? 'real' : opts.mode;
    const positions = await account.history.list();
    const closing = positions.filter((p) => warsawDay(p.closed).startsWith(`${year}-`));
    const oldest = closing.reduce((min, p) => (p.opened < min ? p.opened : min), `${year}-01-01`);
    const from = new Date(Date.parse(warsawDay(oldest)) - 14 * 86_400_000).toISOString().slice(0, 10);
    const rates = await nbp.between(from, `${year}-12-31`).catch((e) => { throw new BrokerError(`The NBP rates couldn't be read: ${(e as Error).message}`, 502); });
    const transfers = (await allTransfers(account)).list.map((t) => ({ ...t, rate: t.usedRate }));
    const kept = account.store.setting(`tax-statement-${year}`);
    const statement = kept ? JSON.parse(kept) as Statement : undefined;
    return reply.header('content-type', XLSX_TYPE).header('content-disposition', `attachment; filename="${taxFileName(mode, year)}"`)
      .header('access-control-expose-headers', 'content-disposition')
      .send(taxWorkbook({ year, mode, positions, transfers, rates, statement, at: new Date() }));
  });
  /** eToro's account statement of a year, read by the page (More → Export → Import statement), kept in the shown account's database */
  app.put('/api/tax/statement', async (req) => {
    const number = z.number().finite().min(-1e10).max(1e10);
    const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
    const statement: Statement = { transfers: [], ...z.object({
      from: day, to: day, year: z.number().int().min(2000).max(new Date().getFullYear()),
      lines: z.array(z.tuple([z.string().min(1).max(200), number])).min(2).max(100),
      dividends: z.array(z.object({ day, instrument: z.string().max(300), net: number, withheld: number })).max(100_000),
      imported: z.string().max(40),
    }).refine((s) => s.from.startsWith(`${s.year}-`) && s.to.startsWith(`${s.year}-`), 'The statement must be of one calendar year').parse(req.body) };
    book(req).saveSetting(`tax-statement-${statement.year}`, JSON.stringify(statement));
    return { year: statement.year, lines: statement.lines.length, dividends: statement.dividends.length };
  });
  // With the mode, so a page left open while the service restarted (back to Demo) notices
  app.get('/api/account', async (): Promise<AccountView> => {
    // Both of the same account, even if it is switched in the meantime
    const account = shown();
    const [view, canTrade] = await Promise.all([account.trading.account(), account === main || realAllowed()]);
    clashes.seen([...view.positions, ...view.orders, ...view.waiting].map((x) => x.symbol));
    return {
      ...view, mode: account === main ? opts.mode : 'real', canTrade, assets: clashes.assets,
      ...(opts.nearCheckMs ? {
        near: { ...near.view('alarms'), ...near.view(account === main ? 'main' : 'real') },
        chances: { ...near.chancesOf('alarms'), ...near.chancesOf(account === main ? 'main' : 'real') },
      } : {}),
    };
  });
  app.put<{ Params: { id: string } }>('/api/orders/:id', async (req) => {
    const order = orderBody.parse(req.body);
    return (await trading(req)).modify(req.params.id, order, await tradable(order.symbol));
  });
  app.put<{ Params: { id: string } }>('/api/orders/:id/alarm', async (req) => {
    (await trading(req)).setAlarm(req.params.id, z.object({ alarm: price.optional() }).parse(req.body).alarm);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/orders/:id/wait', async (req) => {
    await (await trading(req)).park(req.params.id);
    return { ok: true };
  });
  app.post('/api/waiting', async (req) => {
    const order = waitingBody.parse(req.body);
    await tradable(order.symbol);
    (await trading(req)).addWaiting(order);
    return { ok: true };
  });
  app.put<{ Params: { id: string } }>('/api/waiting/:id', async (req) => {
    (await trading(req)).editWaiting(req.params.id, waitingBody.parse(req.body));
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>('/api/waiting/:id', async (req) => {
    (await trading(req)).deleteWaiting(req.params.id);
    return { ok: true };
  });
  app.post<{ Params: { id: string } }>('/api/waiting/:id/place', async (req) => {
    const account = await trading(req);
    const order = account.waiting().find((w) => w.id === req.params.id);
    if (!order) throw new BrokerError('That order is no longer in the waiting list.', 404);
    return account.placeWaiting(order.id, await tradable(order.symbol));
  });
  app.put<{ Params: { id: string } }>('/api/positions/:id', async (req) => {
    await (await trading(req)).editPosition(req.params.id, levelsBody.parse(req.body));
    return { ok: true };
  });
  app.post('/api/orders', async (req) => {
    const order = orderBody.parse(req.body);
    return (await trading(req)).place(order, await tradable(order.symbol));
  });
  app.delete<{ Params: { id: string } }>('/api/orders/:id', async (req) => {
    await (await trading(req)).cancel(req.params.id);
    return { ok: true };
  });
  app.delete<{ Params: { id: string } }>('/api/positions/:id', async (req) => (await trading(req)).close(req.params.id));

  return app;
}
