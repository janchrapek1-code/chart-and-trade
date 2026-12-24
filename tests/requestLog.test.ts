import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { EtoroBroker } from '../server/etoro';
import { asFeature, newestLog, setLogFolder } from '../server/requestLog';

it('writes which feature asked when eToro refuses a request as one too many', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'log-'));
  setLogFolder(folder);
  const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'ratelimit-limit': '120', 'ratelimit-remaining': status === 429 ? '0' : '5', 'ratelimit-reset': '30' } });
  let status = 200;
  const broker = new EtoroBroker('secret-api', 'secret-user', (async () => answer(status, status === 200 ? { results: [] } : { detail: 'Slow down' })) as typeof fetch);
  await asFeature('watchlist columns', () => broker.findMany(['AAPL']));
  expect(newestLog()).toBeNull();
  status = 429;
  await expect(asFeature('alarms', () => broker.findMany(['TSLA']))).rejects.toThrow('eToro: Too many requests: Slow down');
  const log = newestLog()!;
  expect(log).toContain('[alarms]');
  expect(log).toContain('market data | watchlist columns');
  expect(log).toContain('limit 120, remaining 0, reset in 30 s');
  expect(log).toContain('server/etoro.ts');
  expect(log).not.toContain('secret');
  rmSync(folder, { recursive: true, force: true });
});
