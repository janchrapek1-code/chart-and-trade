import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Mode } from '../shared/types';

const TEMPLATE = `# Settings for Chart and Trade. This file is deliberately outside the project (and Dropbox).
# Restart the app after changing it.

# sim  = built-in simulator with invented prices, no eToro connection
# demo = your eToro demo (virtual money) account
MODE=sim

# Create these at eToro: Settings > Trading > API Key Management.
# Choose the Demo environment and Write permission.
ETORO_API_KEY=
ETORO_USER_KEY=

# Optional: a user key for the real account, if ETORO_USER_KEY isn't for it. Empty = ETORO_USER_KEY.
# With read permission the app only shows the real account. With write permission for real trading it also trades with it.
ETORO_REAL_USER_KEY=

# Optional: a free key for economic data such as M2SL.FRED (https://fred.stlouisfed.org/docs/api/api_key.html)
FRED_API_KEY=

# Optional: a free key for analysts' revenue forecasts in hints (https://www.alphavantage.co/support/#api-key)
ALPHAVANTAGE_API_KEY=

# The app refuses any single order above this amount
MAX_ORDER_USD=1000
`;

export interface Config { mode: Exclude<Mode, 'real'>; apiKey: string; userKey: string; realUserKey: string; fredKey: string; alphaKey: string; maxOrderUsd: number; dataDir: string }

export function loadConfig(): Config {
  const dataDir = process.env.ETORO_TRADING_HOME ?? join(homedir(), '.etoro-trading');
  mkdirSync(dataDir, { recursive: true });
  const file = join(dataDir, 'config.env');
  if (!existsSync(file)) writeFileSync(file, TEMPLATE, { mode: 0o600 });
  process.loadEnvFile(file);

  const mode = process.env.MODE || 'sim';
  if (mode !== 'sim' && mode !== 'demo') throw new Error(`MODE in ${file} must be sim or demo, not "${mode}".`);
  const maxOrderUsd = Number(process.env.MAX_ORDER_USD || 1000);
  if (!(maxOrderUsd > 0)) throw new Error(`MAX_ORDER_USD in ${file} must be a number above zero.`);
  const apiKey = process.env.ETORO_API_KEY ?? '';
  const userKey = process.env.ETORO_USER_KEY ?? '';
  if (mode === 'demo' && (!apiKey || !userKey)) throw new Error(`MODE=demo needs ETORO_API_KEY and ETORO_USER_KEY in ${file}.`);
  // A demo key can be allowed to use the real account too
  const realUserKey = process.env.ETORO_REAL_USER_KEY || userKey;
  return { mode, apiKey, userKey, realUserKey, fredKey: (process.env.FRED_API_KEY ?? '').trim(), alphaKey: (process.env.ALPHAVANTAGE_API_KEY ?? '').trim(), maxOrderUsd, dataDir };
}
