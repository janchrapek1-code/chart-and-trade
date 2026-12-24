// Dropbox marks folders inside .next in a way that makes Next.js fail with EPERM when it clears its old output.
// So clear it here first, and tell Dropbox (via an NTFS stream) not to sync it or node_modules.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

rmSync('.next', { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
mkdirSync('.next');
if (process.platform === 'win32') {
  for (const dir of ['.next', 'node_modules']) writeFileSync(`${dir}:com.dropbox.ignored`, '1');
}
