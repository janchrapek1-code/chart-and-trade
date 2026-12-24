import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildApp } from './app';
import type { Broker } from './broker';
import { loadConfig } from './config';
import { showFolder } from './folder';
import { EtoroBroker } from './etoro';
import { External } from './external';
import { SimBroker } from './sim';
import { Store } from './store';
import { WatchlistImporter } from './watchlists';

const config = loadConfig();
// One database per mode, so simulated and demo data never mix
const store = new Store(join(config.dataDir, `${config.mode}.db`));

let broker: Broker;
/** The simulator's prices are invented, so real ones from elsewhere wouldn't fit */
let external: External | undefined;
let real: { broker: Broker; store: Store } | undefined;
if (config.mode === 'sim') {
  const file = join(config.dataDir, 'sim-account.json');
  const saved = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null;
  const sim = new SimBroker(undefined, saved, (s) => {
    // Written beside the old file first, so a crash can't leave half a file
    writeFileSync(`${file}.tmp`, JSON.stringify(s));
    renameSync(`${file}.tmp`, file);
  });
  setInterval(() => sim.tick(), 1000);
  // If sim-account.json was deleted to start afresh, the orders in the log are gone too
  for (const o of store.openOrders()) {
    if (!(await sim.findOrder(o.request))) store.updateOrder(o.request.requestId, 'cancelled', null, 'Simulator reset');
  }
  if (!store.instruments().length) {
    const first = await sim.findMany(['AAPL', 'BTC', 'EURUSD']);
    first.forEach((i) => store.addInstrument(i));
    store.saveListItems(store.lists()[0].id, first.map(({ symbol }) => ({ symbol })));
  }
  broker = sim;
} else {
  broker = new EtoroBroker(config.apiKey, config.userKey);
  external = new External(fetch, () => Date.now(), store, config.fredKey, broker);
  // Once, for lists imported before the app knew these replacements. Raise the number when shared/tvWatchlist.ts gets more.
  // Once again when the user has entered a FRED key.
  const REPLACEMENTS = config.fredKey ? '16 with FRED' : '16';
  if (store.setting('replacements') !== REPLACEMENTS) {
    void new WatchlistImporter(broker, store, external).replaceMissing().then((r) => {
      if (r.complete) store.saveSetting('replacements', REPLACEMENTS);
      console.log(`Watchlists: ${Object.keys(r.replaced).length} tickers replaced, ${r.merged} duplicates merged.`);
    }, (e) => console.error(`Watchlists: replacements not looked up (${e.message}). Tried again at the next start.`));
  }
  // Its own database, so its orders never mix with the demo account's. It can trade once the key has the permission.
  if (config.realUserKey) real = { broker: new EtoroBroker(config.apiKey, config.realUserKey, fetch, 1000, 'real'), store: new Store(join(config.dataDir, 'real.db')) };
  // The app stopped while these were being sent, so find out whether they arrived
  for (const s of [store, ...(real ? [real.store] : [])]) for (const o of s.openOrders()) if (o.state === 'sending') s.updateOrder(o.request.requestId, 'unknown', null);
}

await buildApp(broker, store, { ...config, real, external, showFolder, alarmCheckMs: 3000, etoroAlertCheckMs: 15_000, collectOpensMs: 15_000, backupCheckMs: 300_000, corporateCheckMs: 6 * 3_600_000, assetCheckMs: 60_000, waitingCheckMs: 10_000, nearCheckMs: 60_000, putCallMs: 20_000, periods: true }).listen({ host: '127.0.0.1', port: 4100 });
console.log(`Service ready in ${config.mode} mode. Settings and data: ${config.dataDir}`);
