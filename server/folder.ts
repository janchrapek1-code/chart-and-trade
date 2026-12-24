import { spawn } from 'node:child_process';

/** Opens a folder in Explorer, Finder or the Linux file manager */
export function showFolder(path: string) {
  const program = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const started = spawn(program, [path], { detached: true, stdio: 'ignore' });
  started.on('error', (e) => console.error(`The folder could not be opened: ${e.message}`));
  started.unref();
}
